package app.grisard.led;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONObject;

/**
 * Главный нативный Capacitor-плагин Grisard LED v1.6.0 (`NativeLed`):
 * связывает веб-интерфейс с единым нативным NativeBleController, автономными Java-движками
 * Музыки / 7-алгоритмовой Динамики / Циркадных сценариев и системным AlarmManager.
 */
@CapacitorPlugin(
    name = "NativeLed",
    permissions = {
        @Permission(
            alias = "ble31",
            strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }
        ),
        @Permission(alias = "bleLegacy", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
        @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    }
)
public class NativeLedPlugin extends Plugin {

    private PluginCall pendingProjectionCall;

    private final NativeBleController.Listener bleListener = new NativeBleController.Listener() {
        @Override
        public void onStateChanged(NativeBleController.StateSnapshot snap) {
            notifyListeners("bleState", snapshotToJs(snap));
        }

        @Override
        public void onScanDevice(NativeBleController.ScannedDevice dev) {
            JSObject ev = new JSObject();
            ev.put("deviceId", dev.deviceId);
            ev.put("name", dev.name);
            ev.put("rssi", dev.rssi);
            if (dev.detectedProtocol != null) {
                ev.put("detectedProtocol", dev.detectedProtocol);
            }
            ev.put("isKnownLed", dev.isKnownLed);
            notifyListeners("scanDevice", ev);
        }

        @Override
        public void onReconnected() {
            // Основное восстановление питания, Динамики (400 мс PWM fade-in) и Музыки работает
            // напрямую внутри LedBackgroundService.bindServiceBleReconnectHook() даже без WebView!
            // В подрежиме «Без BT (чип)» НЕ перезаписываем ленту статическим RGB!
            String engine = LedBackgroundService.getActiveEngineName();
            Context ctx = getContext();
            if (ctx != null && "none".equals(engine)) {
                NativeBleController ble = LedBackgroundService.getBleController(ctx);
                if (!ble.isChipModeActive() && LedNativePrefs.getPower(ctx)) {
                    ble.sendPower(true);
                    int[] rgb = LedNativePrefs.getLastColor(ctx);
                    int br = LedNativePrefs.getLastBrightness(ctx);
                    ble.morphColor(rgb[0], rgb[1], rgb[2], br, 450, true);
                }
            }
        }
    };

    private final LedBackgroundService.NativeCallbacks serviceCallbacks =
        new LedBackgroundService.NativeCallbacks() {
            @Override
            public void onAudioTelemetry(
                double level,
                double bass,
                double threshold,
                double envelope,
                double vibeEnergy,
                double vibeFactor,
                boolean isBeat,
                int r,
                int g,
                int b,
                int brightness,
                String musicMode,
                String tier,
                boolean silent
            ) {
                JSObject ev = new JSObject();
                ev.put("level", level);
                ev.put("bass", bass);
                ev.put("threshold", threshold);
                ev.put("envelope", envelope);
                ev.put("vibeEnergy", vibeEnergy);
                ev.put("vibeFactor", vibeFactor);
                ev.put("isBeat", isBeat);
                ev.put("r", r);
                ev.put("g", g);
                ev.put("b", b);
                ev.put("brightness", brightness);
                ev.put("musicMode", musicMode);
                ev.put("tier", tier);
                ev.put("silent", silent);
                notifyListeners("audioTelemetry", ev);
            }

            @Override
            public void onAudioHealth(String status, int restarts) {
                JSObject ev = new JSObject();
                ev.put("status", status);
                ev.put("restarts", restarts);
                notifyListeners("audioHealth", ev);
            }

            @Override
            public void onAudioStopped(@Nullable String reason) {
                JSObject ev = new JSObject();
                ev.put("running", false);
                ev.put("reason", reason != null ? reason : "stopped");
                notifyListeners("audioState", ev);
            }

            @Override
            public void onDynamicFrame(int r, int g, int b, int brightness, int activeIndex) {
                JSObject ev = new JSObject();
                ev.put("r", r);
                ev.put("g", g);
                ev.put("b", b);
                ev.put("brightness", brightness);
                ev.put("activeIndex", activeIndex);
                notifyListeners("dynamicFrame", ev);
            }

            @Override
            public void onCircadianFrame(
                String kind,
                double progress,
                int remainingMinutes,
                int r,
                int g,
                int b,
                int brightness,
                boolean completed
            ) {
                JSObject ev = new JSObject();
                ev.put("kind", kind);
                ev.put("progress", progress);
                ev.put("remainingMinutes", remainingMinutes);
                ev.put("r", r);
                ev.put("g", g);
                ev.put("b", b);
                ev.put("brightness", brightness);
                ev.put("completed", completed);
                notifyListeners("circadianFrame", ev);
            }

            @Override
            public void onPowerChanged(boolean on, String source) {
                JSObject ev = new JSObject();
                ev.put("on", on);
                ev.put("source", source);
                notifyListeners("nativePowerChanged", ev);
            }

            @Override
            public void onAlarmCompleted(String kind, boolean power) {
                JSObject ev = new JSObject();
                ev.put("kind", kind);
                ev.put("power", power);
                notifyListeners("alarmCompleted", ev);
            }

            @Override
            public void onStoppedByUser() {
                JSObject ev = new JSObject();
                ev.put("reason", "notification_stop");
                notifyListeners("backgroundStopped", ev);
            }
        };

    @Override
    public void load() {
        super.load();
        Context ctx = getContext();
        if (ctx != null) {
            NativeBleController ble = LedBackgroundService.getBleController(ctx);
            ble.setListener(bleListener);
        }
        LedBackgroundService.setNativeCallbacks(serviceCallbacks);
        LedBackgroundService.setUiVisible(true);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        LedBackgroundService.setUiVisible(true);
        Context ctx = getContext();
        if (ctx != null) {
            NativeBleController ble = LedBackgroundService.getBleController(ctx);
            ble.setListener(bleListener);
            notifyListeners("bleState", snapshotToJs(ble.getSnapshot()));
        }
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        LedBackgroundService.setUiVisible(false);
    }

    @Override
    protected void handleOnDestroy() {
        // ВАЖНО: НЕ останавливаем LedBackgroundService при уничтожении UI/WebView —
        // музыка, динамика и ночной таймер продолжают автономно работать в фоне!
        LedBackgroundService.setUiVisible(false);
        LedBackgroundService.setNativeCallbacks(null);
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).setListener(null);
        }
        super.handleOnDestroy();
    }

    private static JSObject snapshotToJs(NativeBleController.StateSnapshot snap) {
        JSObject obj = new JSObject();
        obj.put("status", snap.status);
        if (snap.deviceId != null) obj.put("deviceId", snap.deviceId);
        if (snap.deviceName != null) obj.put("deviceName", snap.deviceName);
        obj.put("protocol", snap.protocol);
        if (snap.rssi != null) obj.put("rssi", snap.rssi.intValue());
        obj.put("isScanning", snap.isScanning);
        obj.put("reconnectAttempt", snap.reconnectAttempt);
        obj.put("recoveriesCount", snap.recoveriesCount);
        obj.put("writeTimeouts", snap.writeTimeouts);
        obj.put("adaptiveIntervalMs", snap.adaptiveIntervalMs);
        if (snap.lastError != null) obj.put("lastError", snap.lastError);
        return obj;
    }

    private boolean hasBlePermissions() {
        Context ctx = getContext();
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return (
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_SCAN)
                    == PackageManager.PERMISSION_GRANTED &&
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT)
                    == PackageManager.PERMISSION_GRANTED
            );
        }
        return (
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
        );
    }

    // ==================== ДИАГНОСТИКА И РАЗРЕШЕНИЯ ====================

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }
        NativeBleController ble = LedBackgroundService.getBleController(ctx);
        JSObject res = snapshotToJs(ble.getSnapshot());
        res.put("activeEngine", LedBackgroundService.getActiveEngineName());
        res.put("backgroundRunning", LedBackgroundService.isRunning());
        res.put("audioTier", LedBackgroundService.getSharedAudioTier());
        res.put("audioHealth", LedBackgroundService.getSharedAudioHealth());
        res.put("audioRestarts", LedBackgroundService.getSharedAudioRestarts());
        res.put("ignoringBatteryOptimizations", isBatteryOptimizationIgnored());
        res.put("notificationsGranted", areNotificationsGranted());
        res.put("canScheduleExactAlarms", LedAlarmScheduler.canScheduleExactAlarms(ctx));
        res.put("playbackCaptureSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        res.put("apiLevel", Build.VERSION.SDK_INT);
        res.put("power", LedNativePrefs.getPower(ctx));
        res.put("liveDynamic", LedBackgroundService.getLiveDynamicSnapshotJson());
        call.resolve(res);
    }

    @PluginMethod
    public void setUiVisibility(PluginCall call) {
        boolean visible = call.getBoolean("visible", true);
        LedBackgroundService.setUiVisible(visible);
        call.resolve();
    }

    @PluginMethod
    public void requestBlePermissions(PluginCall call) {
        if (hasBlePermissions()) {
            JSObject out = new JSObject();
            out.put("granted", true);
            call.resolve(out);
            return;
        }
        String alias = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "ble31" : "bleLegacy";
        requestPermissionForAlias(alias, call, "onBlePermissionsResult");
    }

    @PermissionCallback
    private void onBlePermissionsResult(PluginCall call) {
        JSObject out = new JSObject();
        out.put("granted", hasBlePermissions());
        call.resolve(out);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || areNotificationsGranted()) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("notifications", call, "onNotifPermResult");
    }

    @PermissionCallback
    private void onNotifPermResult(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", areNotificationsGranted());
        call.resolve(res);
    }

    @PluginMethod
    public void canScheduleExactAlarms(PluginCall call) {
        Context ctx = getContext();
        JSObject out = new JSObject();
        out.put("granted", ctx != null && LedAlarmScheduler.canScheduleExactAlarms(ctx));
        call.resolve(out);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        Activity activity = getActivity();
        Context ctx = getContext();
        if (activity == null || ctx == null) {
            call.reject("Activity недоступна.");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || LedAlarmScheduler.canScheduleExactAlarms(ctx)) {
            JSObject out = new JSObject();
            out.put("granted", true);
            out.put("opened", false);
            call.resolve(out);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            activity.startActivity(intent);
            JSObject out = new JSObject();
            out.put("granted", false);
            out.put("opened", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Не удалось открыть настройки будильников: " + e.getMessage());
        }
    }

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        JSObject res = new JSObject();
        res.put("ignoring", isBatteryOptimizationIgnored());
        call.resolve(res);
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        Activity activity = getActivity();
        Context ctx = getContext();
        if (activity == null || ctx == null) {
            call.reject("Activity недоступна.");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isBatteryOptimizationIgnored()) {
            JSObject res = new JSObject();
            res.put("ignoring", true);
            res.put("opened", false);
            call.resolve(res);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            activity.startActivity(intent);
            JSObject res = new JSObject();
            res.put("ignoring", false);
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception e) {
            try {
                activity.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                JSObject res = new JSObject();
                res.put("ignoring", false);
                res.put("opened", true);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Не удалось открыть настройки батареи: " + ex.getMessage());
            }
        }
    }

    // ==================== НАТИВНЫЙ BLE ====================

    @PluginMethod
    public void updateConfig(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve();
            return;
        }
        LedBackgroundService.getBleController(ctx).updateConfig(
            call.getString("protocolOverride", "auto"),
            call.getString("channelOrder", "RGB"),
            call.getString("calProfile", "grisard-rgb"),
            call.getInt("balR", 100),
            call.getInt("balG", 100),
            call.getInt("balB", 100),
            call.getString("streamSmoothness", "ultra"),
            call.getString("staticDimming", "software"),
            call.getInt("turnOnFloorG", LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_G),
            call.getInt("turnOnFloorB", LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_B)
        );
        String customName = call.getString("customStripName");
        if (customName != null) {
            LedNativePrefs.saveCustomStripName(ctx, customName);
        }
        call.resolve();
    }

    @PluginMethod
    public void startScan(PluginCall call) {
        if (!hasBlePermissions()) {
            String alias = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "ble31" : "bleLegacy";
            requestPermissionForAlias(alias, call, "onBlePermForScan");
            return;
        }
        startScanInternal(call);
    }

    @PermissionCallback
    private void onBlePermForScan(PluginCall call) {
        if (hasBlePermissions()) {
            startScanInternal(call);
        } else {
            call.reject("Нет разрешения на поиск Bluetooth-устройств.", "PERMISSION_DENIED");
        }
    }

    private void startScanInternal(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }
        int dur = call.getInt("durationMs", 9000);
        LedBackgroundService.getBleController(ctx).startScan(dur);
        call.resolve();
    }

    @PluginMethod
    public void stopScan(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) LedBackgroundService.getBleController(ctx).stopScan();
        call.resolve();
    }

    @PluginMethod
    public void connect(PluginCall call) {
        if (!hasBlePermissions()) {
            boolean silent = call.getBoolean("silent", false);
            if (silent) {
                call.resolve(new JSObject().put("started", false));
                return;
            }
            String alias = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "ble31" : "bleLegacy";
            requestPermissionForAlias(alias, call, "onBlePermForConnect");
            return;
        }
        connectInternal(call);
    }

    @PermissionCallback
    private void onBlePermForConnect(PluginCall call) {
        if (hasBlePermissions()) {
            connectInternal(call);
        } else {
            call.reject("Нет разрешения на подключение Bluetooth.", "PERMISSION_DENIED");
        }
    }

    private void connectInternal(PluginCall call) {
        Context ctx = getContext();
        String deviceId = call.getString("deviceId");
        if (ctx == null || deviceId == null || deviceId.isEmpty()) {
            call.reject("Не указан адрес устройства.");
            return;
        }
        String name = call.getString("deviceName", "ELK-BLEDOM");
        String proto = call.getString("preferredProtocol");
        boolean silent = call.getBoolean("silent", false);
        LedBackgroundService.getBleController(ctx).connectAsync(deviceId, name, proto, silent);
        LedQuickTileService.requestTileRefresh(ctx);
        call.resolve(new JSObject().put("started", true));
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).disconnect();
        }
        call.resolve();
    }

    @PluginMethod
    public void sendPower(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            boolean on = call.getBoolean("on", true);
            LedBackgroundService.getBleController(ctx).sendPower(on);
            LedQuickTileService.requestTileRefresh(ctx);
        }
        call.resolve();
    }

    @PluginMethod
    public void morphPower(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            boolean on = call.getBoolean("on", true);
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            int dur = call.getInt("durationMs", on ? 800 : 1000);
            LedBackgroundService.getBleController(ctx).morphPower(on, r, g, b, br, dur);
            LedQuickTileService.requestTileRefresh(ctx);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendColor(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            LedBackgroundService.getBleController(ctx).sendColorPriority(r, g, b, br);
        }
        call.resolve();
    }

    @PluginMethod
    public void morphColor(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            int dur = call.getInt("durationMs", 950);
            boolean alsoBr = call.getBoolean("alsoUpdateBrightness", false);
            LedBackgroundService.getBleController(ctx).morphColor(r, g, b, br, dur, alsoBr);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendDragFrame(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            LedBackgroundService.getBleController(ctx).sendDragFrame(r, g, b, br);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendAtomicRgb(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            boolean isFinal = call.getBoolean("isFinal", false);
            LedBackgroundService.getBleController(ctx).sendAtomicStreamFrame(r, g, b, br, 1, isFinal);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendBrightness(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            int r = call.getInt("r", 245);
            int g = call.getInt("g", 146);
            int b = call.getInt("b", 64);
            int br = call.getInt("brightness", 82);
            LedBackgroundService.getBleController(ctx).sendBrightnessPriority(r, g, b, br);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendHardwareMode(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).sendHardwareMode(
                call.getString("mode", "fade"),
                call.getInt("speed", 55),
                call.getInt("r", 245),
                call.getInt("g", 146),
                call.getInt("b", 64),
                call.getInt("brightness", 82)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void sendHardwareSpeed(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).sendHardwareSpeed(
                call.getString("mode", "fade"),
                call.getInt("speed", 55)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void sendChipSpectrum(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).sendChipSpectrumSequence(
                call.getString("chipStyle", "smooth-rgb"),
                call.getInt("speed", 54),
                call.getInt("brightness", 82)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void updateChipSpeed(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).updateChipSpectrumSpeed(
                call.getString("chipStyle", "smooth-rgb"),
                call.getInt("speed", 54)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void updateChipBrightness(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.getBleController(ctx).updateChipSpectrumBrightness(
                call.getInt("brightness", 82)
            );
        }
        call.resolve();
    }

    // ==================== АВТОНОМНАЯ МУЗЫКА В JAVA ====================

    @PluginMethod
    public void startNativeMusic(PluginCall call) {
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "onAudioPermForNativeMusic");
            return;
        }
        startNativeMusicInternal(call);
    }

    @PermissionCallback
    private void onAudioPermForNativeMusic(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            startNativeMusicInternal(call);
        } else {
            call.reject("Доступ к аудио (RECORD_AUDIO) отклонён.", "PERMISSION_DENIED");
        }
    }

    private void startNativeMusicInternal(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }

        applyMusicConfigFromCall(call);
        String source = call.getString("source", "visualizer");

        if ("playbackCapture".equals(source)) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                call.reject("AudioPlaybackCapture требует Android 10+.", "UNSUPPORTED");
                return;
            }
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("Activity недоступна.");
                return;
            }
            MediaProjectionManager mpm = (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                call.reject("MediaProjectionManager недоступен.");
                return;
            }
            pendingProjectionCall = call;
            startActivityForResult(call, mpm.createScreenCaptureIntent(), "onMusicProjectionResult");
            return;
        }

        String audioMode = "microphone".equals(source)
            ? LedBackgroundService.AUDIO_MICROPHONE
            : LedBackgroundService.AUDIO_VISUALIZER;

        LedBackgroundService.setNativeCallbacks(serviceCallbacks);
        Intent svc = new Intent(ctx, LedBackgroundService.class);
        svc.setAction(LedBackgroundService.ACTION_START_NATIVE_MUSIC);
        svc.putExtra(LedBackgroundService.EXTRA_AUDIO_MODE, audioMode);

        try {
            ContextCompat.startForegroundService(ctx, svc);
            JSObject out = new JSObject();
            out.put("started", true);
            out.put("tier", audioMode);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Не удалось запустить фоновую музыку: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onMusicProjectionResult(PluginCall call, ActivityResult result) {
        PluginCall target = call != null ? call : pendingProjectionCall;
        pendingProjectionCall = null;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            if (target != null) target.reject("Захват звука устройства отменён пользователем.", "CANCELLED");
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            if (target != null) target.reject("Context недоступен.");
            return;
        }
        LedBackgroundService.setNativeCallbacks(serviceCallbacks);
        Intent svc = new Intent(ctx, LedBackgroundService.class);
        svc.setAction(LedBackgroundService.ACTION_START_NATIVE_MUSIC);
        svc.putExtra(LedBackgroundService.EXTRA_AUDIO_MODE, LedBackgroundService.AUDIO_PLAYBACK_CAPTURE);
        svc.putExtra(LedBackgroundService.EXTRA_RESULT_CODE, result.getResultCode());
        svc.putExtra(LedBackgroundService.EXTRA_RESULT_DATA, result.getData());
        try {
            ContextCompat.startForegroundService(ctx, svc);
            if (target != null) {
                JSObject out = new JSObject();
                out.put("started", true);
                out.put("tier", LedBackgroundService.AUDIO_PLAYBACK_CAPTURE);
                target.resolve(out);
            }
        } catch (Exception e) {
            if (target != null) target.reject("Не удалось запустить захват звука: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateNativeMusicParams(PluginCall call) {
        LedBackgroundService.updateNativeMusicTuning(
            call.getString("musicMode"),
            call.getInt("sensitivity"),
            call.getString("focus"),
            call.getInt("punch"),
            call.getInt("floor"),
            call.getInt("cooldownMs"),
            call.getInt("vibeDepth"),
            call.getInt("baseBrightness"),
            parseRgbList(call.getArray("palette")),
            call.getString("baseKind"),
            parseRgbList(call.getArray("dynamicColors")),
            call.getString("dynamicStyle"),
            call.getDouble("dynamicStepSeconds"),
            call.getInt("dynamicDepth"),
            call.getString("spectrumMode"),
            call.getString("backdropLabel")
        );
        call.resolve();
    }

    @PluginMethod
    public void setNativeMusicColorImmediate(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedBackgroundService.setNativeMusicColorImmediate(
                ctx,
                call.getInt("r", 245),
                call.getInt("g", 146),
                call.getInt("b", 64),
                call.getBoolean("forcePulse", true)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void stopNativeMusic(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent i = new Intent(ctx, LedBackgroundService.class);
                i.setAction(LedBackgroundService.ACTION_STOP_NATIVE_MUSIC);
                ctx.startService(i);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void restartNativeAudio(PluginCall call) {
        Context ctx = getContext();
        boolean ok = false;
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent i = new Intent(ctx, LedBackgroundService.class);
                i.setAction(LedBackgroundService.ACTION_RESTART_AUDIO);
                ctx.startService(i);
                ok = true;
            } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("restarted", ok));
    }

    private void applyMusicConfigFromCall(PluginCall call) {
        JSObject baseColor = call.getObject("baseColor");
        int r = baseColor != null ? baseColor.optInt("r", 245) : 245;
        int g = baseColor != null ? baseColor.optInt("g", 146) : 146;
        int b = baseColor != null ? baseColor.optInt("b", 64) : 64;

        LedBackgroundService.configureNativeMusic(
            call.getString("musicMode", "pulse"),
            call.getInt("sensitivity", 62),
            call.getString("focus", "balance"),
            call.getInt("punch", 60),
            call.getInt("floor", 18),
            call.getInt("cooldownMs", 145),
            call.getInt("vibeDepth", 70),
            r,
            g,
            b,
            call.getInt("baseBrightness", 82),
            parseRgbList(call.getArray("palette")),
            call.getString("baseKind", "color"),
            parseRgbList(call.getArray("dynamicColors")),
            call.getString("dynamicStyle", "crossfade"),
            call.getDouble("dynamicStepSeconds", 4.0),
            call.getInt("dynamicDepth", 74),
            call.getString("spectrumMode", "gamut"),
            call.getString("backdropLabel", "")
        );
    }

    // ==================== АВТОНОМНАЯ ДИНАМИКА И ЦИРКАДНЫЙ ДВИЖОК ====================

    @PluginMethod
    public void startNativeDynamic(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }
        int[][] colors = parseRgbList(call.getArray("colors"));
        LedBackgroundService.configureNativeDynamic(
            ctx,
            colors != null ? colors : new int[][] { { 245, 146, 64 }, { 92, 168, 255 } },
            call.getString("style", "crossfade"),
            call.getDouble("stepSeconds", 4.0),
            call.getInt("depth", 70),
            call.getInt("brightness", 82),
            call.getString("spectrumMode", "gamut"),
            call.getString("chipStyle", "smooth-rgb"),
            call.getString("label", "Динамика"),
            false
        );

        LedBackgroundService.setNativeCallbacks(serviceCallbacks);
        Intent svc = new Intent(ctx, LedBackgroundService.class);
        svc.setAction(LedBackgroundService.ACTION_START_NATIVE_DYNAMIC);
        try {
            if (LedBackgroundService.canStartForegroundFor(ctx, LedBackgroundService.AUDIO_NONE, LedBackgroundService.KEEP_DYNAMIC)) {
                ContextCompat.startForegroundService(ctx, svc);
            } else {
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("started", true));
        } catch (Exception e) {
            call.reject("Не удалось запустить фоновую динамику: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateNativeDynamicParams(PluginCall call) {
        LedBackgroundService.configureNativeDynamic(
            getContext(),
            parseRgbList(call.getArray("colors")),
            call.getString("style", "crossfade"),
            call.getDouble("stepSeconds", 4.0),
            call.getInt("depth", 70),
            call.getInt("brightness", 82),
            call.getString("spectrumMode", "gamut"),
            call.getString("chipStyle", "smooth-rgb"),
            call.getString("label"),
            true
        );
        call.resolve();
    }

    @PluginMethod
    public void stopNativeDynamic(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent i = new Intent(ctx, LedBackgroundService.class);
                i.setAction(LedBackgroundService.ACTION_STOP_NATIVE_DYNAMIC);
                ctx.startService(i);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void startNativeCircadian(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }
        LedBackgroundService.configureNativeCircadian(
            call.getString("kind", "sleep"),
            call.getInt("durationMinutes", 20),
            call.getInt("startBrightness", 70)
        );
        LedBackgroundService.setNativeCallbacks(serviceCallbacks);
        Intent svc = new Intent(ctx, LedBackgroundService.class);
        svc.setAction(LedBackgroundService.ACTION_START_NATIVE_CIRCADIAN);
        try {
            if (LedBackgroundService.canStartForegroundFor(ctx, LedBackgroundService.AUDIO_NONE, LedBackgroundService.KEEP_SLEEP)) {
                ContextCompat.startForegroundService(ctx, svc);
            } else {
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("started", true));
        } catch (Exception e) {
            call.reject("Не удалось запустить сценарий: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopNativeCircadian(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent i = new Intent(ctx, LedBackgroundService.class);
                i.setAction(LedBackgroundService.ACTION_STOP_NATIVE_CIRCADIAN);
                ctx.startService(i);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    // ==================== НОЧНОЙ ТАЙМЕР И РАСПИСАНИЯ (ALARM MANAGER) ====================

    @PluginMethod
    public void setSleepTimer(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve();
            return;
        }
        long endAtMs = call.getLong("endAtMs", 0L);
        boolean softFade = call.getBoolean("softFade", true);
        String mode = call.getString("mode", "duration");
        String clockLabel = call.getString("clockLabel");

        if (endAtMs > System.currentTimeMillis() + 2000L) {
            LedNativePrefs.saveSleepTimer(ctx, endAtMs, softFade, mode, clockLabel);
        } else {
            LedNativePrefs.clearSleepTimer(ctx);
        }
        LedAlarmScheduler.rescheduleNext(ctx);
        JSObject out = new JSObject();
        out.put("scheduled", endAtMs > System.currentTimeMillis() + 2000L);
        out.put("exact", LedAlarmScheduler.canScheduleExactAlarms(ctx));
        call.resolve(out);
    }

    @PluginMethod
    public void cancelSleepTimer(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            LedNativePrefs.clearSleepTimer(ctx);
            LedAlarmScheduler.rescheduleNext(ctx);
        }
        call.resolve();
    }

    @PluginMethod
    public void setSchedules(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            String json = call.getString("schedulesJson", "[]");
            LedNativePrefs.saveSchedulesJson(ctx, json);
            LedAlarmScheduler.rescheduleNext(ctx);
        }
        JSObject out = new JSObject();
        out.put("exact", ctx != null && LedAlarmScheduler.canScheduleExactAlarms(ctx));
        call.resolve(out);
    }

    // ==================== ВСПОМОГАТЕЛЬНЫЕ ====================

    @Nullable
    private static int[][] parseRgbList(@Nullable JSArray arr) {
        if (arr == null || arr.length() == 0) return null;
        int len = arr.length();
        int[][] out = new int[len][3];
        int valid = 0;
        for (int i = 0; i < len; i++) {
            Object item = arr.opt(i);
            if (item instanceof String) {
                out[valid++] = LedProtocolCodec.parseHexRgb((String) item);
            } else if (item instanceof JSONObject) {
                JSONObject o = (JSONObject) item;
                out[valid++] = new int[] {
                    LedProtocolCodec.clampByte(o.optInt("r", 245)),
                    LedProtocolCodec.clampByte(o.optInt("g", 146)),
                    LedProtocolCodec.clampByte(o.optInt("b", 64)),
                };
            }
        }
        if (valid == 0) return null;
        if (valid == len) return out;
        int[][] trimmed = new int[valid][3];
        System.arraycopy(out, 0, trimmed, 0, valid);
        return trimmed;
    }

    private boolean isBatteryOptimizationIgnored() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    private boolean areNotificationsGranted() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }
}
