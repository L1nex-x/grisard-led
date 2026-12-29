package app.grisard.led;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.audiofx.Visualizer;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Нативный Capacitor-плагин Grisard LED v1.5.0:
 * — Управляет самовосстанавливающимся LedBackgroundService (суб-бас 35–140 Гц, голос 180–2600 Гц,
 *   верха 2600–8000 Гц и RMS);
 * — Поддерживает мягкий перезапуск аудиопотока по запросу JS-watchdog (`restartAudioCapture`);
 * — Прокидывает диагностический статус потока `audioHealth` (`active | silent | restarting`).
 */
@CapacitorPlugin(
    name = "SystemAudio",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    }
)
public class SystemAudioPlugin extends Plugin {

    private static final long SILENCE_THRESHOLD_MS = 3200L;
    private static final double SILENCE_EPS = 0.012;

    private Visualizer inlineVisualizer;
    private String activeTier = LedBackgroundService.AUDIO_NONE;
    private long silentSinceMs = 0L;
    private boolean silenceNotified = false;
    private PluginCall pendingProjectionCall;

    private final LedBackgroundService.ServiceCallbacks serviceCallbacks =
        new LedBackgroundService.ServiceCallbacks() {
            @Override
            public void onAudioFrame(
                double bassEnergy,
                double voiceEnergy,
                double highEnergy,
                double broadband,
                String tier
            ) {
                emitAudioFrame(bassEnergy, voiceEnergy, highEnergy, broadband, tier);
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
                activeTier = LedBackgroundService.AUDIO_NONE;
                JSObject ev = new JSObject();
                ev.put("running", false);
                ev.put("reason", reason != null ? reason : "stopped");
                notifyListeners("audioState", ev);
            }

            @Override
            public void onBackgroundTick(String mode, long timestampMs) {
                JSObject ev = new JSObject();
                ev.put("mode", mode);
                ev.put("timestamp", timestampMs);
                notifyListeners("backgroundTick", ev);
            }

            @Override
            public void onStoppedByUser() {
                activeTier = LedBackgroundService.AUDIO_NONE;
                JSObject ev = new JSObject();
                ev.put("reason", "notification_stop");
                notifyListeners("backgroundStopped", ev);
            }
        };

    @Override
    public void load() {
        super.load();
        LedBackgroundService.setCallbacks(serviceCallbacks);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject res = new JSObject();
        res.put("visualizerSupported", true);
        res.put("nativeMicrophoneSupported", true);
        res.put("playbackCaptureSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        res.put("backgroundServiceSupported", true);
        res.put("apiLevel", Build.VERSION.SDK_INT);
        res.put("ignoringBatteryOptimizations", isBatteryOptimizationIgnored());
        res.put("notificationsGranted", areNotificationsGranted());
        res.put("backgroundRunning", LedBackgroundService.isRunning());
        call.resolve(res);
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
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                activity.startActivity(fallback);
                JSObject res = new JSObject();
                res.put("ignoring", false);
                res.put("opened", true);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Не удалось открыть настройки батареи: " + ex.getMessage());
            }
        }
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || areNotificationsGranted()) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("notifications", call, "onNotificationPermResult");
    }

    @PermissionCallback
    private void onNotificationPermResult(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", areNotificationsGranted());
        call.resolve(res);
    }

    /** Мягкий перезапуск текущего нативного аудиопотока по запросу JS-watchdog */
    @PluginMethod
    public void restartAudioCapture(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent restartIntent = new Intent(ctx, LedBackgroundService.class);
                restartIntent.setAction(LedBackgroundService.ACTION_RESTART_AUDIO);
                ctx.startService(restartIntent);
                JSObject out = new JSObject();
                out.put("restarted", true);
                call.resolve(out);
                return;
            } catch (Exception ignored) {
                // fallback
            }
        }
        JSObject out = new JSObject();
        out.put("restarted", false);
        call.resolve(out);
    }

    @PluginMethod
    public void startVisualizer(PluginCall call) {
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "onAudioPermForVisualizer");
            return;
        }
        startVisualizerInternal(call);
    }

    @PermissionCallback
    private void onAudioPermForVisualizer(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            startVisualizerInternal(call);
        } else {
            call.reject("Доступ к аудио (RECORD_AUDIO) отклонён.", "PERMISSION_DENIED");
        }
    }

    private void startVisualizerInternal(PluginCall call) {
        boolean backgroundEnabled = call.getBoolean("backgroundEnabled", true);
        stopInlineVisualizer();

        Context ctx = getContext();
        if (
            backgroundEnabled &&
            ctx != null &&
            LedBackgroundService.canStartForegroundFor(
                ctx,
                LedBackgroundService.AUDIO_VISUALIZER,
                LedBackgroundService.KEEP_NONE
            )
        ) {
            LedBackgroundService.setCallbacks(serviceCallbacks);
            Intent svcIntent = new Intent(ctx, LedBackgroundService.class);
            svcIntent.setAction(LedBackgroundService.ACTION_START_AUDIO);
            svcIntent.putExtra(
                LedBackgroundService.EXTRA_AUDIO_MODE,
                LedBackgroundService.AUDIO_VISUALIZER
            );
            try {
                ContextCompat.startForegroundService(ctx, svcIntent);
                this.activeTier = LedBackgroundService.AUDIO_VISUALIZER;
                this.silentSinceMs = System.currentTimeMillis();
                this.silenceNotified = false;

                JSObject out = new JSObject();
                out.put("started", true);
                out.put("tier", LedBackgroundService.AUDIO_VISUALIZER);
                out.put("background", true);
                call.resolve(out);
                return;
            } catch (Exception ignored) {
                // Фоллбэк на локальный Visualizer
            }
        }

        stopServiceAudioOnly();
        try {
            Visualizer vis = new Visualizer(0);
            int[] range = Visualizer.getCaptureSizeRange();
            int captureSize = range.length >= 2 ? Math.min(1024, range[1]) : 512;
            vis.setCaptureSize(captureSize);
            vis.setScalingMode(Visualizer.SCALING_MODE_NORMALIZED);

            int rateMilliHz = Math.min(Visualizer.getMaxCaptureRate(), 28000);
            vis.setDataCaptureListener(
                new Visualizer.OnDataCaptureListener() {
                    @Override
                    public void onWaveFormDataCapture(Visualizer v, byte[] waveform, int samplingRate) {}

                    @Override
                    public void onFftDataCapture(Visualizer v, byte[] fft, int samplingRateMilliHz) {
                        if (fft == null || fft.length < 8) return;
                        double sampleRateHz = Math.max(8000.0, samplingRateMilliHz / 1000.0);
                        int binsCount = fft.length / 2;
                        double binHz = sampleRateHz / fft.length;

                        int bassStart = Math.max(1, (int) Math.floor(35.0 / binHz));
                        int bassEnd = Math.min(
                            binsCount - 1,
                            Math.max(bassStart + 1, (int) Math.ceil(140.0 / binHz))
                        );
                        int voiceStart = Math.min(
                            binsCount - 1,
                            Math.max(bassEnd + 1, (int) Math.floor(180.0 / binHz))
                        );
                        int voiceEnd = Math.min(
                            binsCount - 1,
                            Math.max(voiceStart + 1, (int) Math.ceil(2600.0 / binHz))
                        );
                        int highStart = Math.min(
                            binsCount - 1,
                            Math.max(voiceEnd + 1, (int) Math.floor(2600.0 / binHz))
                        );
                        int highEnd = Math.min(
                            binsCount - 1,
                            Math.max(highStart + 1, (int) Math.ceil(8000.0 / binHz))
                        );

                        double bassSum = 0.0;
                        double bassWeights = 0.0;
                        for (int k = bassStart; k <= bassEnd; k++) {
                            double mag = Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            double w = (k == bassStart) ? 1.4 : 1.0;
                            bassSum += mag * w;
                            bassWeights += w;
                        }
                        double bassNorm = bassWeights > 0 ? bassSum / bassWeights : 0.0;

                        double voiceSum = 0.0;
                        int voiceCount = 0;
                        for (int k = voiceStart; k <= voiceEnd; k++) {
                            voiceSum += Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            voiceCount++;
                        }
                        double voiceNorm = voiceCount > 0 ? voiceSum / voiceCount : 0.0;

                        double highSum = 0.0;
                        int highCount = 0;
                        for (int k = highStart; k <= highEnd; k++) {
                            highSum += Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            highCount++;
                        }
                        double highNorm = highCount > 0 ? highSum / highCount : 0.0;

                        double fullSum = 0.0;
                        int fullCount = 0;
                        for (int k = bassStart; k <= highEnd; k++) {
                            fullSum += Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            fullCount++;
                        }
                        double fullNorm = fullCount > 0 ? fullSum / fullCount : bassNorm;

                        double bassEnergy = Math.min(1.0, Math.log1p(bassNorm * 3.5) / Math.log(4.5));
                        double voiceEnergy = Math.min(1.0, Math.log1p(voiceNorm * 3.6) / Math.log(4.6));
                        double highEnergy = Math.min(1.0, Math.log1p(highNorm * 4.2) / Math.log(5.2));
                        double broadband = Math.min(1.0, Math.log1p(fullNorm * 3.8) / Math.log(4.8));

                        emitAudioFrame(
                            bassEnergy,
                            voiceEnergy,
                            highEnergy,
                            broadband,
                            LedBackgroundService.AUDIO_VISUALIZER
                        );
                    }
                },
                rateMilliHz,
                false,
                true
            );

            vis.setEnabled(true);
            this.inlineVisualizer = vis;
            this.activeTier = LedBackgroundService.AUDIO_VISUALIZER;
            this.silentSinceMs = System.currentTimeMillis();
            this.silenceNotified = false;

            JSObject out = new JSObject();
            out.put("started", true);
            out.put("tier", LedBackgroundService.AUDIO_VISUALIZER);
            out.put("captureSize", captureSize);
            out.put("background", false);
            call.resolve(out);
        } catch (Exception e) {
            stopInlineVisualizer();
            call.reject(
                "Не удалось запустить Visualizer(0): " + e.getMessage(),
                "VISUALIZER_FAILED"
            );
        }
    }

    @PluginMethod
    public void startMicrophone(PluginCall call) {
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "onAudioPermForMicrophone");
            return;
        }
        startMicrophoneInternal(call);
    }

    @PermissionCallback
    private void onAudioPermForMicrophone(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            startMicrophoneInternal(call);
        } else {
            call.reject("Доступ к микрофону (RECORD_AUDIO) отклонён.", "PERMISSION_DENIED");
        }
    }

    private void startMicrophoneInternal(PluginCall call) {
        stopInlineVisualizer();
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context недоступен.");
            return;
        }
        if (
            !LedBackgroundService.canStartForegroundFor(
                ctx,
                LedBackgroundService.AUDIO_MICROPHONE,
                LedBackgroundService.KEEP_NONE
            )
        ) {
            call.reject("Нет разрешения RECORD_AUDIO для фонового микрофона.", "PERMISSION_DENIED");
            return;
        }

        LedBackgroundService.setCallbacks(serviceCallbacks);
        Intent svcIntent = new Intent(ctx, LedBackgroundService.class);
        svcIntent.setAction(LedBackgroundService.ACTION_START_AUDIO);
        svcIntent.putExtra(
            LedBackgroundService.EXTRA_AUDIO_MODE,
            LedBackgroundService.AUDIO_MICROPHONE
        );

        try {
            ContextCompat.startForegroundService(ctx, svcIntent);
            this.activeTier = LedBackgroundService.AUDIO_MICROPHONE;
            this.silentSinceMs = System.currentTimeMillis();
            this.silenceNotified = false;

            JSObject out = new JSObject();
            out.put("started", true);
            out.put("tier", LedBackgroundService.AUDIO_MICROPHONE);
            out.put("background", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Не удалось запустить фоновый микрофон: " + e.getMessage(), "MIC_FGS_FAILED");
        }
    }

    @PluginMethod
    public void startPlaybackCapture(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("AudioPlaybackCapture поддерживается только на Android 10+.", "UNSUPPORTED");
            return;
        }
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "onAudioPermForProjection");
            return;
        }
        launchProjectionPrompt(call);
    }

    @PermissionCallback
    private void onAudioPermForProjection(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            launchProjectionPrompt(call);
        } else {
            call.reject("Доступ к аудио (RECORD_AUDIO) отклонён.", "PERMISSION_DENIED");
        }
    }

    private void launchProjectionPrompt(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity недоступна.");
            return;
        }
        MediaProjectionManager mpm = (MediaProjectionManager) activity.getSystemService(
            Context.MEDIA_PROJECTION_SERVICE
        );
        if (mpm == null) {
            call.reject("MediaProjectionManager недоступен.");
            return;
        }
        stopInlineVisualizer();
        pendingProjectionCall = call;
        Intent captureIntent = mpm.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "onProjectionResult");
    }

    @ActivityCallback
    private void onProjectionResult(PluginCall call, ActivityResult result) {
        PluginCall targetCall = call != null ? call : pendingProjectionCall;
        pendingProjectionCall = null;

        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            if (targetCall != null) {
                targetCall.reject("Пользователь отменил системный захват аудио.", "CANCELLED");
            }
            return;
        }

        Context ctx = getContext();
        if (ctx == null) {
            if (targetCall != null) targetCall.reject("Context недоступен.");
            return;
        }

        LedBackgroundService.setCallbacks(serviceCallbacks);
        Intent svcIntent = new Intent(ctx, LedBackgroundService.class);
        svcIntent.setAction(LedBackgroundService.ACTION_START_AUDIO);
        svcIntent.putExtra(
            LedBackgroundService.EXTRA_AUDIO_MODE,
            LedBackgroundService.AUDIO_PLAYBACK_CAPTURE
        );
        svcIntent.putExtra(LedBackgroundService.EXTRA_RESULT_CODE, result.getResultCode());
        svcIntent.putExtra(LedBackgroundService.EXTRA_RESULT_DATA, result.getData());

        try {
            ContextCompat.startForegroundService(ctx, svcIntent);
            this.activeTier = LedBackgroundService.AUDIO_PLAYBACK_CAPTURE;
            this.silentSinceMs = System.currentTimeMillis();
            this.silenceNotified = false;

            if (targetCall != null) {
                JSObject out = new JSObject();
                out.put("started", true);
                out.put("tier", LedBackgroundService.AUDIO_PLAYBACK_CAPTURE);
                out.put("background", true);
                targetCall.resolve(out);
            }
        } catch (Exception e) {
            if (targetCall != null) {
                targetCall.reject("Не удалось запустить захват аудио: " + e.getMessage());
            }
        }
    }

    @PluginMethod
    public void startBackgroundKeepAlive(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject out = new JSObject();
            out.put("started", false);
            call.resolve(out);
            return;
        }

        String mode = call.getString("mode", LedBackgroundService.KEEP_DYNAMIC);
        String label = call.getString("label");
        int tickIntervalMs = call.getInt("tickIntervalMs", 75);

        if (!LedBackgroundService.canStartForegroundFor(ctx, activeTier, mode)) {
            JSObject out = new JSObject();
            out.put("started", false);
            out.put("reason", "NO_FGS_PERMISSION");
            call.resolve(out);
            return;
        }

        LedBackgroundService.setCallbacks(serviceCallbacks);
        Intent svcIntent = new Intent(ctx, LedBackgroundService.class);
        svcIntent.setAction(LedBackgroundService.ACTION_START_KEEP_ALIVE);
        svcIntent.putExtra(LedBackgroundService.EXTRA_KEEP_ALIVE_MODE, mode);
        if (label != null) {
            svcIntent.putExtra(LedBackgroundService.EXTRA_KEEP_ALIVE_LABEL, label);
        }
        svcIntent.putExtra(LedBackgroundService.EXTRA_TICK_INTERVAL_MS, (long) tickIntervalMs);

        try {
            ContextCompat.startForegroundService(ctx, svcIntent);
            JSObject out = new JSObject();
            out.put("started", true);
            out.put("mode", mode);
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("started", false);
            out.put("reason", e.getMessage());
            call.resolve(out);
        }
    }

    @PluginMethod
    public void stopBackgroundKeepAlive(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent stopIntent = new Intent(ctx, LedBackgroundService.class);
                stopIntent.setAction(LedBackgroundService.ACTION_STOP_KEEP_ALIVE);
                ctx.startService(stopIntent);
            } catch (Exception ignored) {
                // ignore
            }
        }
        JSObject out = new JSObject();
        out.put("stopped", true);
        call.resolve(out);
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        stopInlineVisualizer();
        stopServiceAudioOnly();
        JSObject out = new JSObject();
        out.put("stopped", true);
        call.resolve(out);
    }

    private void stopServiceAudioOnly() {
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent stopIntent = new Intent(ctx, LedBackgroundService.class);
                stopIntent.setAction(LedBackgroundService.ACTION_STOP_AUDIO);
                ctx.startService(stopIntent);
            } catch (Exception ignored) {
                // ignore
            }
        }
        activeTier = LedBackgroundService.AUDIO_NONE;
        silentSinceMs = 0L;
        silenceNotified = false;
    }

    private void stopInlineVisualizer() {
        if (inlineVisualizer != null) {
            try {
                inlineVisualizer.setEnabled(false);
            } catch (Exception ignored) {
                // ignore
            }
            try {
                inlineVisualizer.release();
            } catch (Exception ignored) {
                // ignore
            }
            inlineVisualizer = null;
        }
    }

    private void emitAudioFrame(
        double bassEnergy,
        double voiceEnergy,
        double highEnergy,
        double broadband,
        String tier
    ) {
        long now = System.currentTimeMillis();
        boolean isQuiet =
            bassEnergy < SILENCE_EPS &&
            voiceEnergy < SILENCE_EPS &&
            highEnergy < SILENCE_EPS &&
            broadband < SILENCE_EPS;
        if (!isQuiet) {
            silentSinceMs = now;
            silenceNotified = false;
        }
        boolean silentWarning = isQuiet && (now - silentSinceMs >= SILENCE_THRESHOLD_MS);
        if (silentWarning) {
            silenceNotified = true;
        }

        JSObject payload = new JSObject();
        payload.put("bassEnergy", Math.max(0.0, Math.min(1.0, bassEnergy)));
        payload.put("voiceEnergy", Math.max(0.0, Math.min(1.0, voiceEnergy)));
        payload.put("highEnergy", Math.max(0.0, Math.min(1.0, highEnergy)));
        payload.put("broadband", Math.max(0.0, Math.min(1.0, broadband)));
        payload.put("tier", tier);
        payload.put("silent", silentWarning || (isQuiet && silenceNotified));
        payload.put("timestamp", now);
        notifyListeners("audioFrame", payload);
    }

    private boolean isBatteryOptimizationIgnored() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        if (pm == null) return false;
        return pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    private boolean areNotificationsGranted() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void handleOnDestroy() {
        stopInlineVisualizer();
        LedBackgroundService.setCallbacks(null);
        Context ctx = getContext();
        if (ctx != null && LedBackgroundService.isRunning()) {
            try {
                Intent stopIntent = new Intent(ctx, LedBackgroundService.class);
                stopIntent.setAction(LedBackgroundService.ACTION_STOP_ALL);
                ctx.stopService(stopIntent);
            } catch (Exception ignored) {
                // ignore
            }
        }
        super.handleOnDestroy();
    }
}
