package app.grisard.led;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Единый нативный BLE-контроллер внутри LedBackgroundService (Android v1.6.0):
 * — Единственный владелец BluetoothGatt на всё приложение (0 конфликтов двух подключений);
 * — Поддержка ELK-BLEDOM, Triones, Zengge + перестановка каналов + калибровка Grisard/2835/RAW;
 * — 50 мс очередь записи с 500 мс анти-дедлок таймаутом и ПРИОРИТЕТНЫМ слотом цвета
 *   (пакеты яркости от музыки никогда не могут перетереть ожидающий пакет цвета!);
 * — Автореконнект (1→2→4→8 с) + readRssi keep-alive строго в спокойной статике (> 15 с);
 * — Синхронное подключение ensureConnectedBlocking(...) для ночного будильника и плитки шторки.
 */
@SuppressLint("MissingPermission")
public final class NativeBleController {

    public interface Listener {
        void onStateChanged(StateSnapshot snap);
        void onScanDevice(ScannedDevice dev);
        void onReconnected();
    }

    public static final class ScannedDevice {
        public final String deviceId;
        public final String name;
        public final int rssi;
        @Nullable
        public final String detectedProtocol;
        public final boolean isKnownLed;

        public ScannedDevice(
            String deviceId,
            String name,
            int rssi,
            @Nullable String detectedProtocol,
            boolean isKnownLed
        ) {
            this.deviceId = deviceId;
            this.name = name;
            this.rssi = rssi;
            this.detectedProtocol = detectedProtocol;
            this.isKnownLed = isKnownLed;
        }
    }

    public static final class StateSnapshot {
        public final String status; // disconnected | scanning | connecting | reconnecting | connected
        @Nullable
        public final String deviceId;
        @Nullable
        public final String deviceName;
        public final String protocol;
        @Nullable
        public final Integer rssi;
        public final boolean isScanning;
        public final int reconnectAttempt;
        public final int recoveriesCount;
        public final int writeTimeouts;
        public final int adaptiveIntervalMs;
        @Nullable
        public final String lastError;

        public StateSnapshot(
            String status,
            @Nullable String deviceId,
            @Nullable String deviceName,
            String protocol,
            @Nullable Integer rssi,
            boolean isScanning,
            int reconnectAttempt,
            int recoveriesCount,
            int writeTimeouts,
            int adaptiveIntervalMs,
            @Nullable String lastError
        ) {
            this.status = status;
            this.deviceId = deviceId;
            this.deviceName = deviceName;
            this.protocol = protocol;
            this.rssi = rssi;
            this.isScanning = isScanning;
            this.reconnectAttempt = reconnectAttempt;
            this.recoveriesCount = recoveriesCount;
            this.writeTimeouts = writeTimeouts;
            this.adaptiveIntervalMs = adaptiveIntervalMs;
            this.lastError = lastError;
        }
    }

    private static final long WRITE_TIMEOUT_MS = 500L;
    private static final int MAX_WRITE_FAILS = 3;
    private static final long KEEP_ALIVE_INTERVAL_MS = 18000L;
    private static final long KEEP_ALIVE_IDLE_MS = 15000L;
    private static final long[] RECONNECT_DELAYS_MS = new long[] { 1200L, 2000L, 3500L, 5000L };
    private static final int MAX_RECONNECT_ATTEMPTS = 24;
    private static final long MORPH_STEP_MS = 20L;
    private static final double DRAG_EMA_TAU_MS = 26.0;

    private static final Pattern ELK_REGEX = Pattern.compile("(elk[-_ ]?bledom|melk|bledom|lotus|ledlamp|triones[-_ ]?elk)", Pattern.CASE_INSENSITIVE);
    private static final Pattern TRIONES_REGEX = Pattern.compile("(triones|qhm|ledble|happylighting|ledblue)", Pattern.CASE_INSENSITIVE);
    private static final Pattern ZENGGE_REGEX = Pattern.compile("(zengge|lednet|magichome|flux)", Pattern.CASE_INSENSITIVE);
    private static final Pattern GENERIC_REGEX = Pattern.compile("(led|strip|rgb|light|lamp|bulb|ble[-_ ]?rgb)", Pattern.CASE_INSENSITIVE);

    private static final String UUID_ELK_SVC = "0000fff0-0000-1000-8000-00805f9b34fb";
    private static final String UUID_ELK_CHAR = "0000fff3-0000-1000-8000-00805f9b34fb";
    private static final String UUID_TRIONES_SVC_1 = "0000ffd5-0000-1000-8000-00805f9b34fb";
    private static final String UUID_TRIONES_CHAR_1 = "0000ffd9-0000-1000-8000-00805f9b34fb";
    private static final String UUID_TRIONES_SVC_2 = "0000ffe5-0000-1000-8000-00805f9b34fb";
    private static final String UUID_TRIONES_CHAR_2 = "0000ffe9-0000-1000-8000-00805f9b34fb";
    private static final String UUID_ZENGGE_SVC = "0000ff00-0000-1000-8000-00805f9b34fb";
    private static final String UUID_ZENGGE_CHAR = "0000ff01-0000-1000-8000-00805f9b34fb";

    private final Context appCtx;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "GrisardNativeBle");
        t.setDaemon(true);
        return t;
    });

    private volatile Listener listener;
    private volatile Runnable serviceReconnectHook;

    private final Object gattLock = new Object();
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic writeChar;
    private boolean writeWithoutResponse = true;

    private volatile String status = "disconnected";
    private volatile String connectedDeviceId = null;
    private volatile String connectedDeviceName = null;
    private volatile String detectedProtocol = "elk-bledom";
    private volatile String protocolOverride = "auto";
    private volatile String channelOrder = "RGB";
    private volatile String calProfile = "grisard-rgb";
    private volatile int calBalR = 100;
    private volatile int calBalG = 100;
    private volatile int calBalB = 100;
    private volatile String streamSmoothness = "ultra"; // standard | ultra | adaptive
    private volatile String staticDimming = "software"; // software (точный ШИМ 20м) | hardware (регистр BR + предкомпенсация)
    private volatile int turnOnFloorG = LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_G;
    private volatile int turnOnFloorB = LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_B;

    // Adaptive Frame Pacing (18..46 мс под High-Priority BLE 11.25–15 мс — до 45–50 Гц!)
    private volatile long minThrottleMs = 20L;
    private volatile long maxThrottleMs = 46L;
    private volatile long currentThrottleMs = 22L;
    private volatile boolean adaptivePacingEnabled = true;
    private double emaWriteRttMs = 11.0;
    private int fastWriteStreak = 0;
    private long currentWriteStartedAtMs = 0L;
    private volatile boolean elkFullScaleArmed = false;
    private volatile boolean chipModeActive = false;

    private volatile Integer lastRssi = null;
    private volatile String lastError = null;
    private volatile boolean isScanning = false;
    private volatile boolean manualDisconnect = false;
    private volatile boolean streamActive = false;
    private volatile int reconnectAttempt = 0;
    private volatile int recoveriesCount = 0;
    private volatile int writeTimeouts = 0;

    private volatile CountDownLatch connectLatch = null;
    private volatile boolean connectLatchResult = false;

    // Очередь записи с раздельными слотами: arm ELK 100%, FIFO-приоритет (до 4 пакетов: BR -> Speed -> Mode) и стрим
    private final Object queueLock = new Object();
    private byte[] pendingElkArm = null;
    private final Deque<byte[]> priorityQueue = new ArrayDeque<>();
    private byte[] pendingStream = null;
    private boolean writeInFlight = false;
    private int writeGen = 0;
    private int consecutiveWriteFails = 0;
    private long lastWriteAtMs = 0L;
    private ScheduledFuture<?> drainFuture;
    private ScheduledFuture<?> writeTimeoutFuture;
    private ScheduledFuture<?> keepAliveFuture;
    private ScheduledFuture<?> reconnectFuture;
    private ScheduledFuture<?> scanStopFuture;

    // Continuous PWM-Space Morpher v1.9.1: 50 Гц в откалиброванном PWM-пространстве (0 скачков 0 -> 8/9!)
    private final Object morphLock = new Object();
    private double lastOutR = 245.0;
    private double lastOutG = 146.0;
    private double lastOutB = 64.0;
    private double lastOutBr = 82.0;
    private double lastPwmR = 200.0;
    private double lastPwmG = 60.0;
    private double lastPwmB = 10.0;
    private ScheduledFuture<?> morphFuture;
    private double dragEmaPwmR = -1.0;
    private double dragEmaPwmG = -1.0;
    private double dragEmaPwmB = -1.0;
    private long dragLastAtMs = 0L;

    private ScanCallback activeScanCallback;
    private final Map<String, ScannedDevice> scannedMap = new LinkedHashMap<>();

    // Байтово-точный deadband для атомарных потоковых кадров (0 искусственных ступенек!)
    private int lastAtomicR = -1;
    private int lastAtomicG = -1;
    private int lastAtomicB = -1;

    public NativeBleController(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        reloadConfigFromPrefs();
        int[] savedColor = LedNativePrefs.getLastColor(appCtx);
        lastOutR = savedColor[0];
        lastOutG = savedColor[1];
        lastOutB = savedColor[2];
        lastOutBr = LedNativePrefs.getLastBrightness(appCtx);
        double[] initPwm = LedProtocolCodec.calibrateAtomicStreamFloat(
            lastOutR, lastOutG, lastOutB, calProfile, calBalR, calBalG, calBalB, lastOutBr, turnOnFloorG, turnOnFloorB
        );
        lastPwmR = initPwm[0];
        lastPwmG = initPwm[1];
        lastPwmB = initPwm[2];
    }

    public void setListener(@Nullable Listener listener) {
        this.listener = listener;
    }

    public void setServiceReconnectHook(@Nullable Runnable hook) {
        this.serviceReconnectHook = hook;
    }

    public double[] getLastOutputFloat() {
        synchronized (morphLock) {
            return new double[] { lastOutR, lastOutG, lastOutB, lastOutBr };
        }
    }

    public double[] getLastPwmFloat() {
        synchronized (morphLock) {
            return new double[] { lastPwmR, lastPwmG, lastPwmB };
        }
    }

    public double[] calibrateToPwmFloat(double rFloat, double gFloat, double bFloat, double brPct) {
        return LedProtocolCodec.calibrateAtomicStreamFloat(
            rFloat, gFloat, bFloat, calProfile, calBalR, calBalG, calBalB, brPct, turnOnFloorG, turnOnFloorB
        );
    }

    public void recordOutputFloat(double r, double g, double b, double br) {
        synchronized (morphLock) {
            lastOutR = Math.max(0.0, Math.min(255.0, r));
            lastOutG = Math.max(0.0, Math.min(255.0, g));
            lastOutB = Math.max(0.0, Math.min(255.0, b));
            lastOutBr = Math.max(0.0, Math.min(100.0, br));
        }
    }

    public void recordPwmFloat(double rPwm, double gPwm, double bPwm) {
        synchronized (morphLock) {
            lastPwmR = Math.max(0.0, Math.min(255.0, rPwm));
            lastPwmG = Math.max(0.0, Math.min(255.0, gPwm));
            lastPwmB = Math.max(0.0, Math.min(255.0, bPwm));
        }
    }

    public void cancelMorph() {
        synchronized (morphLock) {
            if (morphFuture != null) {
                morphFuture.cancel(false);
                morphFuture = null;
            }
            dragEmaPwmR = -1.0;
            dragLastAtMs = 0L;
        }
    }

    public boolean isChipModeActive() {
        return chipModeActive;
    }

    public void setChipModeActive(boolean active) {
        this.chipModeActive = active;
        if (active) {
            cancelMorph();
            elkFullScaleArmed = false;
            synchronized (queueLock) {
                pendingElkArm = null;
                pendingStream = null;
            }
        }
    }

    public void reloadConfigFromPrefs() {
        protocolOverride = LedNativePrefs.getProtocolOverride(appCtx);
        channelOrder = LedNativePrefs.getChannelOrder(appCtx);
        calProfile = LedNativePrefs.getCalibrationProfile(appCtx);
        calBalR = LedNativePrefs.getCalBalR(appCtx);
        calBalG = LedNativePrefs.getCalBalG(appCtx);
        calBalB = LedNativePrefs.getCalBalB(appCtx);
        detectedProtocol = LedNativePrefs.getLastProtocol(appCtx);
        applySmoothnessMode(LedNativePrefs.getStreamSmoothness(appCtx));
        staticDimming = LedNativePrefs.getStaticDimming(appCtx);
        turnOnFloorG = LedNativePrefs.getTurnOnFloorG(appCtx);
        turnOnFloorB = LedNativePrefs.getTurnOnFloorB(appCtx);
    }

    private void applySmoothnessMode(@Nullable String mode) {
        String s = "standard".equals(mode) || "adaptive".equals(mode) ? mode : "ultra";
        this.streamSmoothness = s;
        synchronized (queueLock) {
            if ("standard".equals(s)) {
                minThrottleMs = 36L;
                maxThrottleMs = 52L;
                currentThrottleMs = 40L;
                adaptivePacingEnabled = false;
            } else if ("adaptive".equals(s)) {
                minThrottleMs = 18L;
                maxThrottleMs = 46L;
                currentThrottleMs = 20L;
                adaptivePacingEnabled = true;
            } else {
                // ultra (45–50 Гц по умолчанию под High-Priority BLE с самозащитой до 46 мс)
                minThrottleMs = 20L;
                maxThrottleMs = 46L;
                currentThrottleMs = 22L;
                adaptivePacingEnabled = true;
            }
            fastWriteStreak = 0;
        }
    }

    public int getCurrentThrottleMs() {
        return (int) currentThrottleMs;
    }

    public void updateConfig(
        String protocolOverride,
        String channelOrder,
        String calProfile,
        int balR,
        int balG,
        int balB,
        @Nullable String streamSmoothness,
        @Nullable String staticDimming,
        int turnOnFloorG,
        int turnOnFloorB
    ) {
        this.protocolOverride = protocolOverride != null ? protocolOverride : "auto";
        this.channelOrder = channelOrder != null ? channelOrder : "RGB";
        this.calProfile = calProfile != null ? calProfile : "grisard-rgb";
        this.calBalR = Math.max(50, Math.min(100, balR));
        this.calBalG = Math.max(50, Math.min(100, balG));
        this.calBalB = Math.max(50, Math.min(100, balB));
        if (streamSmoothness != null && !streamSmoothness.isEmpty()) {
            applySmoothnessMode(streamSmoothness);
        }
        if (staticDimming != null && !staticDimming.isEmpty()) {
            this.staticDimming = "hardware".equals(staticDimming) ? "hardware" : "software";
        }
        this.turnOnFloorG = Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, turnOnFloorG));
        this.turnOnFloorB = Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, turnOnFloorB));
        LedNativePrefs.saveConfig(
            appCtx,
            this.protocolOverride,
            this.channelOrder,
            this.calProfile,
            this.calBalR,
            this.calBalG,
            this.calBalB,
            this.streamSmoothness,
            this.staticDimming,
            this.turnOnFloorG,
            this.turnOnFloorB
        );
        emitState();
    }

    public String getEffectiveProtocol() {
        return !"auto".equals(protocolOverride) ? protocolOverride : (detectedProtocol != null ? detectedProtocol : "elk-bledom");
    }

    public boolean isConnected() {
        synchronized (gattLock) {
            return "connected".equals(status) && gatt != null && writeChar != null;
        }
    }

    public StateSnapshot getSnapshot() {
        return new StateSnapshot(
            status,
            connectedDeviceId,
            connectedDeviceName,
            getEffectiveProtocol(),
            lastRssi,
            isScanning,
            reconnectAttempt,
            recoveriesCount,
            writeTimeouts,
            (int) currentThrottleMs,
            lastError
        );
    }

    public void setStreamActive(boolean active) {
        boolean prev = this.streamActive;
        this.streamActive = active;
        synchronized (gattLock) {
            if (gatt != null && "connected".equals(status) && hasConnectPerm()) {
                try {
                    // Всегда держим CONNECTION_PRIORITY_HIGH (11.25–15 мс) для масляных морфов и потоков
                    gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH);
                } catch (Exception ignored) {
                    // ignore
                }
            }
        }
        if (active && !prev && !chipModeActive) {
            armElkFullScaleForAtomicStream();
        } else if (!active && prev) {
            elkFullScaleArmed = false;
        }
    }

    /**
     * Для ELK-BLEDOM один раз выставляет аппаратную яркость 100%, чтобы потоковые кадры
     * шли одним атомарным RGB-пакетом (вдвое выше FPS, 0 двойного моргания).
     */
    public void armElkFullScaleForAtomicStream() {
        if (elkFullScaleArmed) return;
        String proto = getEffectiveProtocol();
        if (!"elk-bledom".equals(proto)) return;
        elkFullScaleArmed = true;
        byte[] brPkt = LedProtocolCodec.buildBrightnessPacket(proto, 255, 255, 255, 100, channelOrder);
        synchronized (queueLock) {
            pendingElkArm = Arrays.copyOf(brPkt, brPkt.length);
            scheduleDrainLocked();
        }
    }

    public void resetStreamDeadband() {
        lastAtomicR = -1;
        lastAtomicG = -1;
        lastAtomicB = -1;
    }

    private boolean hasConnectPerm() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return ContextCompat.checkSelfPermission(appCtx, Manifest.permission.BLUETOOTH_CONNECT)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasScanPerm() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(appCtx, Manifest.permission.BLUETOOTH_SCAN)
                == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(appCtx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    @Nullable
    private BluetoothAdapter getAdapter() {
        BluetoothManager bm = (BluetoothManager) appCtx.getSystemService(Context.BLUETOOTH_SERVICE);
        return bm != null ? bm.getAdapter() : null;
    }

    // ==================== СКАНИРОВАНИЕ ====================

    public void startScan(long durationMs) {
        stopScan();
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            lastError = "Включите Bluetooth на телефоне, чтобы найти ленту.";
            emitState();
            return;
        }
        if (!hasScanPerm()) {
            lastError = "Нет разрешения на поиск Bluetooth-устройств.";
            emitState();
            return;
        }

        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            lastError = "BLE-сканер недоступен.";
            emitState();
            return;
        }

        scannedMap.clear();
        isScanning = true;
        lastError = null;
        if (!"connected".equals(status)) {
            status = "scanning";
        }
        emitState();

        activeScanCallback = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (result == null || result.getDevice() == null) return;
                BluetoothDevice dev = result.getDevice();
                String id = dev.getAddress();
                if (id == null || id.isEmpty()) return;

                String name = "";
                if (result.getScanRecord() != null && result.getScanRecord().getDeviceName() != null) {
                    name = result.getScanRecord().getDeviceName().trim();
                }
                if (name.isEmpty() && hasConnectPerm() && dev.getName() != null) {
                    name = dev.getName().trim();
                }
                if (name.isEmpty()) {
                    ScannedDevice prev = scannedMap.get(id);
                    name = prev != null ? prev.name : ("BLE " + id.substring(Math.max(0, id.length() - 5)));
                }

                String proto = detectProtocolFromScan(name, result);
                boolean known = proto != null || GENERIC_REGEX.matcher(name).find();

                ScannedDevice entry = new ScannedDevice(id, name, result.getRssi(), proto, known);
                scannedMap.put(id, entry);
                Listener l = listener;
                if (l != null) l.onScanDevice(entry);
            }

            @Override
            public void onScanFailed(int errorCode) {
                isScanning = false;
                lastError = "Ошибка BLE-сканирования (" + errorCode + ")";
                if ("scanning".equals(status)) status = "disconnected";
                emitState();
            }
        };

        try {
            ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
            scanner.startScan(null, settings, activeScanCallback);
            scanStopFuture = exec.schedule(this::stopScan, Math.max(2000L, durationMs), TimeUnit.MILLISECONDS);
        } catch (Exception e) {
            isScanning = false;
            lastError = "Не удалось запустить поиск: " + e.getMessage();
            if ("scanning".equals(status)) status = "disconnected";
            emitState();
        }
    }

    public void stopScan() {
        if (scanStopFuture != null) {
            scanStopFuture.cancel(false);
            scanStopFuture = null;
        }
        BluetoothAdapter adapter = getAdapter();
        if (activeScanCallback != null && adapter != null && adapter.isEnabled() && hasScanPerm()) {
            try {
                BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
                if (scanner != null) scanner.stopScan(activeScanCallback);
            } catch (Exception ignored) {
                // ignore
            }
        }
        activeScanCallback = null;
        if (isScanning) {
            isScanning = false;
            if ("scanning".equals(status)) {
                status = isConnected() ? "connected" : "disconnected";
            }
            emitState();
        }
    }

    @Nullable
    private static String detectProtocolFromName(@Nullable String name) {
        if (name == null || name.isEmpty()) return null;
        if (ELK_REGEX.matcher(name).find()) return "elk-bledom";
        if (TRIONES_REGEX.matcher(name).find()) return "triones";
        if (ZENGGE_REGEX.matcher(name).find()) return "zengge";
        return null;
    }

    @Nullable
    private static String detectProtocolFromScan(String name, ScanResult result) {
        if (result.getScanRecord() != null && result.getScanRecord().getServiceUuids() != null) {
            for (android.os.ParcelUuid pu : result.getScanRecord().getServiceUuids()) {
                String u = pu.getUuid().toString().toLowerCase(Locale.US);
                if (UUID_ELK_SVC.equals(u)) return "elk-bledom";
                if (UUID_TRIONES_SVC_1.equals(u) || UUID_TRIONES_SVC_2.equals(u)) return "triones";
                if (UUID_ZENGGE_SVC.equals(u)) return "zengge";
            }
        }
        return detectProtocolFromName(name);
    }

    // ==================== ПОДКЛЮЧЕНИЕ И РЕКОННЕКТ ====================

    public void connectAsync(String deviceId, @Nullable String deviceName, @Nullable String preferredProto, boolean silent) {
        stopScan();
        manualDisconnect = false;
        cancelReconnect();

        exec.execute(() -> connectInternal(deviceId, deviceName, preferredProto, silent));
    }

    /**
     * Блокирующее подключение для ночного будильника и плитки шторки:
     * делает до `maxAttempts` попыток с паузой `retryDelayMs`, работает даже при выгруженном UI.
     */
    public boolean ensureConnectedBlocking(int maxAttempts, long retryDelayMs) {
        if (isConnected()) return true;
        String targetId = connectedDeviceId != null ? connectedDeviceId : LedNativePrefs.getLastDeviceId(appCtx);
        if (targetId == null || targetId.isEmpty()) return false;
        String targetName = connectedDeviceName != null ? connectedDeviceName : LedNativePrefs.getLastDeviceName(appCtx);
        String targetProto = LedNativePrefs.getLastProtocol(appCtx);

        manualDisconnect = false;
        for (int attempt = 0; attempt < maxAttempts; attempt++) {
            if (isConnected()) return true;
            boolean ok = connectBlockingOnce(targetId, targetName, targetProto, 5500L);
            if (ok) return true;
            if (attempt + 1 < maxAttempts) {
                try {
                    Thread.sleep(retryDelayMs);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
        return isConnected();
    }

    private boolean connectBlockingOnce(String deviceId, String name, String proto, long timeoutMs) {
        CountDownLatch latch = new CountDownLatch(1);
        connectLatch = latch;
        connectLatchResult = false;
        exec.execute(() -> connectInternal(deviceId, name, proto, true));
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        connectLatch = null;
        return connectLatchResult && isConnected();
    }

    private void connectInternal(String deviceId, @Nullable String deviceName, @Nullable String preferredProto, boolean silent) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled() || !hasConnectPerm()) {
            if (!silent) {
                lastError = "Включите Bluetooth и выдайте разрешение на подключение.";
                status = "disconnected";
                emitState();
            }
            signalConnectLatch(false);
            return;
        }

        closeGattInternal();
        connectedDeviceId = deviceId;
        connectedDeviceName = deviceName != null && !deviceName.isEmpty() ? deviceName : "Bluetooth LED";
        if (preferredProto != null && !preferredProto.isEmpty()) {
            detectedProtocol = preferredProto;
        }

        if (!silent) {
            status = "connecting";
            lastError = null;
            emitState();
        }

        try {
            BluetoothDevice device = adapter.getRemoteDevice(deviceId);
            BluetoothGatt newGatt = device.connectGatt(appCtx, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
            synchronized (gattLock) {
                gatt = newGatt;
            }
        } catch (Exception e) {
            if (!silent) {
                lastError = "Ошибка подключения: " + e.getMessage();
                status = "disconnected";
                emitState();
            }
            signalConnectLatch(false);
        }
    }

    private void signalConnectLatch(boolean ok) {
        connectLatchResult = ok;
        CountDownLatch l = connectLatch;
        if (l != null) l.countDown();
    }

    public void disconnect() {
        manualDisconnect = true;
        cancelReconnect();
        stopKeepAlive();
        clearWriteQueue();
        closeGattInternal();
        status = "disconnected";
        lastRssi = null;
        reconnectAttempt = 0;
        lastError = null;
        emitState();
    }

    private void closeGattInternal() {
        synchronized (gattLock) {
            writeChar = null;
            if (gatt != null) {
                try {
                    gatt.disconnect();
                } catch (Exception ignored) {
                    // ignore
                }
                try {
                    gatt.close();
                } catch (Exception ignored) {
                    // ignore
                }
                gatt = null;
            }
        }
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int st, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED && st == BluetoothGatt.GATT_SUCCESS) {
                exec.execute(() -> {
                    synchronized (gattLock) {
                        if (gatt != g) return;
                        try {
                            g.discoverServices();
                        } catch (Exception e) {
                            handleUnexpectedDrop();
                        }
                    }
                });
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                exec.execute(() -> {
                    synchronized (gattLock) {
                        if (gatt != g && gatt != null) {
                            try {
                                g.close();
                            } catch (Exception ignored) {}
                            return;
                        }
                    }
                    signalConnectLatch(false);
                    handleUnexpectedDrop();
                });
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int st) {
            exec.execute(() -> {
                if (st != BluetoothGatt.GATT_SUCCESS) {
                    signalConnectLatch(false);
                    handleUnexpectedDrop();
                    return;
                }

                ResolvedEndpoint ep = resolveEndpoint(g.getServices(), detectProtocolFromName(connectedDeviceName));
                if (ep == null) {
                    lastError = "Не найдена характеристика управления LED.";
                    signalConnectLatch(false);
                    closeGattInternal();
                    status = "disconnected";
                    emitState();
                    return;
                }

                boolean wasReconnecting = "reconnecting".equals(status);
                synchronized (gattLock) {
                    if (gatt != g) return;
                    writeChar = ep.characteristic;
                    writeWithoutResponse = ep.writeWithoutResponse;
                }

                detectedProtocol = ep.protocol;
                consecutiveWriteFails = 0;
                resetStreamDeadband();
                if (connectedDeviceId != null) {
                    LedNativePrefs.saveLastDevice(appCtx, connectedDeviceId, connectedDeviceName, ep.protocol);
                }

                if (wasReconnecting) {
                    recoveriesCount += 1;
                }
                reconnectAttempt = 0;
                status = "connected";
                lastError = null;

                try {
                    // v1.9.1: ВСЕГДА запрашиваем HIGH priority (11.25–15 мс) сразу после подключения,
                    // чтобы статические 50 Гц морфы, драг и динамика шли без слипания пакетов!
                    g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH);
                } catch (Exception ignored) {}

                startKeepAlive();
                signalConnectLatch(true);
                emitState();

                Runnable hook = serviceReconnectHook;
                if (hook != null) {
                    exec.execute(hook);
                }
                if (wasReconnecting) {
                    Listener l = listener;
                    if (l != null) l.onReconnected();
                }
            });
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic ch, int st) {
            exec.execute(() -> onWriteFinished(st == BluetoothGatt.GATT_SUCCESS));
        }

        @Override
        public void onReadRemoteRssi(BluetoothGatt g, int rssi, int st) {
            if (st == BluetoothGatt.GATT_SUCCESS) {
                lastRssi = rssi;
                emitState();
            }
        }
    };

    private static final class ResolvedEndpoint {
        final String protocol;
        final BluetoothGattCharacteristic characteristic;
        final boolean writeWithoutResponse;

        ResolvedEndpoint(String protocol, BluetoothGattCharacteristic characteristic, boolean writeWithoutResponse) {
            this.protocol = protocol;
            this.characteristic = characteristic;
            this.writeWithoutResponse = writeWithoutResponse;
        }
    }

    @Nullable
    private ResolvedEndpoint resolveEndpoint(List<BluetoothGattService> services, @Nullable String preferred) {
        if (services == null || services.isEmpty()) return null;
        String[][] pairs = new String[][] {
            { "elk-bledom", UUID_ELK_SVC, UUID_ELK_CHAR },
            { "triones", UUID_TRIONES_SVC_1, UUID_TRIONES_CHAR_1 },
            { "triones", UUID_TRIONES_SVC_2, UUID_TRIONES_CHAR_2 },
            { "zengge", UUID_ZENGGE_SVC, UUID_ZENGGE_CHAR },
        };

        for (String[] pair : pairs) {
            String proto = pair[0];
            String svcUuid = pair[1];
            String charUuid = pair[2];
            for (BluetoothGattService svc : services) {
                if (!svcUuid.equalsIgnoreCase(svc.getUuid().toString())) continue;
                for (BluetoothGattCharacteristic ch : svc.getCharacteristics()) {
                    if (charUuid.equalsIgnoreCase(ch.getUuid().toString())) {
                        int props = ch.getProperties();
                        boolean noResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
                        return new ResolvedEndpoint(proto, ch, noResp);
                    }
                }
                for (BluetoothGattCharacteristic ch : svc.getCharacteristics()) {
                    int props = ch.getProperties();
                    boolean noResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
                    boolean withResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0;
                    if (noResp || withResp) {
                        return new ResolvedEndpoint(proto, ch, noResp);
                    }
                }
            }
        }

        // Резерв: первая записываемая характеристика не из Generic Access/Attribute
        for (BluetoothGattService svc : services) {
            String u = svc.getUuid().toString().toLowerCase(Locale.US);
            if (u.startsWith("00001800") || u.startsWith("00001801")) continue;
            for (BluetoothGattCharacteristic ch : svc.getCharacteristics()) {
                int props = ch.getProperties();
                boolean noResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
                boolean withResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0;
                if (noResp || withResp) {
                    return new ResolvedEndpoint(preferred != null ? preferred : "elk-bledom", ch, noResp);
                }
            }
        }
        return null;
    }

    private void handleUnexpectedDrop() {
        stopKeepAlive();
        cancelMorph();
        clearWriteQueue();
        closeGattInternal();

        if (manualDisconnect || connectedDeviceId == null) {
            status = "disconnected";
            reconnectAttempt = 0;
            emitState();
            return;
        }
        scheduleReconnect(0);
    }

    private void scheduleReconnect(int attemptIdx) {
        cancelReconnect();
        if (manualDisconnect || connectedDeviceId == null) return;
        int maxAttempts = streamActive ? MAX_RECONNECT_ATTEMPTS : 10;
        if (attemptIdx >= maxAttempts) {
            status = "disconnected";
            reconnectAttempt = 0;
            emitState();
            return;
        }

        status = "reconnecting";
        reconnectAttempt = attemptIdx + 1;
        emitState();

        long delay = RECONNECT_DELAYS_MS[Math.min(attemptIdx, RECONNECT_DELAYS_MS.length - 1)];
        reconnectFuture = exec.schedule(
            () -> {
                if (manualDisconnect || isConnected() || connectedDeviceId == null) return;
                boolean ok = connectBlockingOnce(connectedDeviceId, connectedDeviceName, detectedProtocol, 5000L);
                if (!ok && !manualDisconnect) {
                    scheduleReconnect(attemptIdx + 1);
                }
            },
            delay,
            TimeUnit.MILLISECONDS
        );
    }

    private void cancelReconnect() {
        if (reconnectFuture != null) {
            reconnectFuture.cancel(false);
            reconnectFuture = null;
        }
    }

    private void startKeepAlive() {
        stopKeepAlive();
        keepAliveFuture = exec.scheduleAtFixedRate(
            () -> {
                if (!isConnected() || streamActive) return;
                if (System.currentTimeMillis() - lastWriteAtMs < KEEP_ALIVE_IDLE_MS) return;
                synchronized (gattLock) {
                    if (gatt != null && hasConnectPerm()) {
                        try {
                            gatt.readRemoteRssi();
                        } catch (Exception ignored) {}
                    }
                }
            },
            KEEP_ALIVE_INTERVAL_MS,
            KEEP_ALIVE_INTERVAL_MS,
            TimeUnit.MILLISECONDS
        );
    }

    private void stopKeepAlive() {
        if (keepAliveFuture != null) {
            keepAliveFuture.cancel(false);
            keepAliveFuture = null;
        }
    }

    // ==================== ВЫСОКОУРОВНЕВЫЕ КОМАНДЫ УПРАВЛЕНИЯ ====================

    public void sendPower(boolean on) {
        cancelMorph();
        LedNativePrefs.savePower(appCtx, on);
        if (!on) {
            synchronized (morphLock) {
                lastOutBr = 0.0;
                lastPwmR = 0.0;
                lastPwmG = 0.0;
                lastPwmB = 0.0;
            }
        }
        byte[] pkt = LedProtocolCodec.buildPowerPacket(getEffectiveProtocol(), on);
        enqueuePacket(pkt, true);
    }

    /**
     * Бархатное включение/выключение питания через 50 Гц PWM-Space Morpher (v1.9.1):
     * — В подрежиме «Без BT (чип)» шлёт строго аппаратный пакет питания без RGB (не сбивая чип!);
     * — В обычных режимах плавно гасит/разгорает напрямую в откалиброванном PWM-пространстве (0 скачков 0 -> 8/9!).
     */
    public void morphPower(boolean on, int targetR, int targetG, int targetB, int targetBr, int durationMs) {
        cancelMorph();
        int safeR = LedProtocolCodec.clampByte(targetR);
        int safeG = LedProtocolCodec.clampByte(targetG);
        int safeB = LedProtocolCodec.clampByte(targetB);
        int safeBr = Math.max(1, Math.min(100, targetBr));

        if (chipModeActive) {
            sendPower(on);
            return;
        }

        if (durationMs <= 0) {
            sendPower(on);
            if (on) sendColorPriority(safeR, safeG, safeB, safeBr);
            return;
        }

        if (!on) {
            LedNativePrefs.savePower(appCtx, false);
            double[] startPwm = getLastPwmFloat();
            double startPeak = Math.max(startPwm[0], Math.max(startPwm[1], startPwm[2]));
            if (startPeak <= 0.5) {
                sendPower(false);
                return;
            }
            armElkFullScaleForAtomicStream();
            resetStreamDeadband();
            final long startedAt = System.currentTimeMillis();
            final double[] endPwm = new double[] { 0.0, 0.0, 0.0 };
            synchronized (morphLock) {
                morphFuture = exec.scheduleAtFixedRate(
                    () -> {
                        double rawT = Math.min(1.0, Math.max(0.0, (double) (System.currentTimeMillis() - startedAt) / durationMs));
                        double[] pwm = LedProtocolCodec.samplePwmMorphPoint(startPwm, null, endPwm, rawT, true);
                        sendRawPwmStreamFrame(pwm[0], pwm[1], pwm[2], 1, false);
                        if (rawT >= 1.0) {
                            cancelMorph();
                            recordOutputFloat(safeR, safeG, safeB, 0.0);
                            recordPwmFloat(0.0, 0.0, 0.0);
                            elkFullScaleArmed = false;
                            byte[] offPkt = LedProtocolCodec.buildPowerPacket(getEffectiveProtocol(), false);
                            enqueuePacket(offPkt, true);
                        }
                    },
                    0L,
                    MORPH_STEP_MS,
                    TimeUnit.MILLISECONDS
                );
            }
            return;
        }

        // Включение: power-on -> плавное 50 Гц разгорание в PWM-пространстве от (0,0,0) до точного v1.8.5 targetPwm
        LedNativePrefs.savePower(appCtx, true);
        LedNativePrefs.saveColorAndBrightness(appCtx, safeR, safeG, safeB, safeBr);
        byte[] onPkt = LedProtocolCodec.buildPowerPacket(getEffectiveProtocol(), true);
        enqueuePacket(onPkt, true);
        recordOutputFloat(safeR, safeG, safeB, 0.0);
        recordPwmFloat(0.0, 0.0, 0.0);
        morphColor(safeR, safeG, safeB, safeBr, durationMs, true);
    }

    /**
     * «Масляный» 50 Гц PWM-Space Morpher v1.9.1:
     * — Интерполирует напрямую от фактического откалиброванного PWM-вектора (lastPwmR/G/B) к целевому v1.8.5 PWM
     *   с квадратичной Безье-дугой для противоположных оттенков и мягким микро-изингом нижней зоны (<40 ШИМ);
     * — Полностью устраняет скачки 0 -> 8/9 и границу чистого красного по пути;
     * — Финальный кадр отправляет точный байт v1.8.5 1-в-1!
     */
    public void morphColor(
        int targetR,
        int targetG,
        int targetB,
        int targetBr,
        int durationMs,
        boolean alsoUpdateBrightness
    ) {
        chipModeActive = false;
        cancelMorph();
        int safeR = LedProtocolCodec.clampByte(targetR);
        int safeG = LedProtocolCodec.clampByte(targetG);
        int safeB = LedProtocolCodec.clampByte(targetB);
        int safeBr = Math.max(1, Math.min(100, targetBr));
        LedNativePrefs.saveColorAndBrightness(appCtx, safeR, safeG, safeB, safeBr);

        final double[] startUi = getLastOutputFloat();
        final double[] startPwm = getLastPwmFloat();
        final double[] endPwm = calibrateToPwmFloat(safeR, safeG, safeB, safeBr);

        double maxPwmDelta = Math.max(
            Math.abs(endPwm[0] - startPwm[0]),
            Math.max(Math.abs(endPwm[1] - startPwm[1]), Math.abs(endPwm[2] - startPwm[2]))
        );

        if (durationMs <= 0 || maxPwmDelta <= 0.6) {
            if (alsoUpdateBrightness) sendBrightnessPriority(safeR, safeG, safeB, safeBr);
            else sendColorPriority(safeR, safeG, safeB, safeBr);
            return;
        }

        final double[] ctrlPwm = LedProtocolCodec.computePwmBezierControl(
            startPwm,
            endPwm,
            new double[] { startUi[0], startUi[1], startUi[2] },
            new double[] { safeR, safeG, safeB },
            startUi[3],
            safeBr,
            calProfile,
            calBalR,
            calBalG,
            calBalB,
            turnOnFloorG,
            turnOnFloorB
        );

        armElkFullScaleForAtomicStream();
        resetStreamDeadband();
        final long startedAt = System.currentTimeMillis();
        final boolean useSmootherstep = durationMs >= 120;

        synchronized (morphLock) {
            morphFuture = exec.scheduleAtFixedRate(
                () -> {
                    double rawT = Math.min(1.0, Math.max(0.0, (double) (System.currentTimeMillis() - startedAt) / durationMs));
                    if (rawT >= 1.0) {
                        cancelMorph();
                        if (alsoUpdateBrightness) sendBrightnessPriority(safeR, safeG, safeB, safeBr);
                        else sendColorPriority(safeR, safeG, safeB, safeBr);
                        return;
                    }
                    double[] pwm = LedProtocolCodec.samplePwmMorphPoint(
                        startPwm, ctrlPwm, endPwm, rawT, useSmootherstep
                    );
                    recordOutputFloat(
                        startUi[0] + (safeR - startUi[0]) * rawT,
                        startUi[1] + (safeG - startUi[1]) * rawT,
                        startUi[2] + (safeB - startUi[2]) * rawT,
                        startUi[3] + (safeBr - startUi[3]) * rawT
                    );
                    sendRawPwmStreamFrame(pwm[0], pwm[1], pwm[2], 1, false);
                },
                0L,
                MORPH_STEP_MS,
                TimeUnit.MILLISECONDS
            );
        }
    }

    /** Мягко фильтрованный кадр драга пальцем в PWM-пространстве (~26 мс EMA) — 0 щелчков на границе 0 -> 8/9 */
    public void sendDragFrame(int r, int g, int b, int brightnessPct) {
        chipModeActive = false;
        int safeR = LedProtocolCodec.clampByte(r);
        int safeG = LedProtocolCodec.clampByte(g);
        int safeB = LedProtocolCodec.clampByte(b);
        int safeBr = Math.max(1, Math.min(100, brightnessPct));
        double[] targetPwm = calibrateToPwmFloat(safeR, safeG, safeB, safeBr);
        double outPwmR;
        double outPwmG;
        double outPwmB;
        synchronized (morphLock) {
            if (morphFuture != null) {
                morphFuture.cancel(false);
                morphFuture = null;
            }
            long now = System.currentTimeMillis();
            if (dragEmaPwmR < 0.0 || (now - dragLastAtMs) > 180L) {
                dragEmaPwmR = lastPwmR;
                dragEmaPwmG = lastPwmG;
                dragEmaPwmB = lastPwmB;
                dragLastAtMs = now;
            }
            double dt = Math.max(8.0, Math.min(120.0, (double) Math.max(16L, now - dragLastAtMs)));
            dragLastAtMs = now;
            double alpha = 1.0 - Math.exp(-dt / DRAG_EMA_TAU_MS);
            dragEmaPwmR += (targetPwm[0] - dragEmaPwmR) * alpha;
            dragEmaPwmG += (targetPwm[1] - dragEmaPwmG) * alpha;
            dragEmaPwmB += (targetPwm[2] - dragEmaPwmB) * alpha;
            outPwmR = dragEmaPwmR;
            outPwmG = dragEmaPwmG;
            outPwmB = dragEmaPwmB;
        }
        recordOutputFloat(safeR, safeG, safeB, safeBr);
        sendRawPwmStreamFrame(outPwmR, outPwmG, outPwmB, 1, false);
    }

    /** Гарантированная тройная отправка выключения (180 мс шаг) для ночного будильника */
    public void sendPowerOffTripleBlocking() {
        LedNativePrefs.savePower(appCtx, false);
        byte[] pkt = LedProtocolCodec.buildPowerPacket(getEffectiveProtocol(), false);
        for (int i = 0; i < 3; i++) {
            enqueuePacket(pkt, true);
            if (i < 2) {
                try {
                    Thread.sleep(180L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    /** Приоритетная отправка цвета (из RGB-круга / свотча) — НИКОГДА не перетирается стримом! */
    public void sendColorPriority(int r, int g, int b, int brightnessPct) {
        chipModeActive = false;
        cancelMorph();
        int safeBr = Math.max(1, Math.min(100, brightnessPct));
        recordOutputFloat(r, g, b, safeBr);
        double[] pwm = calibrateToPwmFloat(r, g, b, safeBr);
        recordPwmFloat(pwm[0], pwm[1], pwm[2]);
        String proto = getEffectiveProtocol();
        boolean useHardwarePrecomp = "hardware".equals(staticDimming) && "elk-bledom".equals(proto);
        if (!useHardwarePrecomp) {
            sendAtomicColorPriority(r, g, b, safeBr);
            return;
        }
        elkFullScaleArmed = false;
        LedNativePrefs.saveColorAndBrightness(appCtx, r, g, b, safeBr);
        int[] pre = LedProtocolCodec.computeHardwarePrecompensated(
            r, g, b, calProfile, calBalR, calBalG, calBalB, safeBr, turnOnFloorG, turnOnFloorB
        );
        byte[] colorPkt = LedProtocolCodec.buildColorPacket(proto, pre[0], pre[1], pre[2], pre[3], channelOrder);
        byte[] brPkt = LedProtocolCodec.buildBrightnessPacket(proto, pre[0], pre[1], pre[2], pre[3], channelOrder);
        resetStreamDeadband();
        enqueuePacketSequence(colorPkt, brPkt);
    }

    /** Приоритетный атомарный RGB-пакет с физической компенсацией порога зажигания G/B (v1.8.5) */
    public void sendAtomicColorPriority(double rFloat, double gFloat, double bFloat, double brightnessPct) {
        chipModeActive = false;
        recordOutputFloat(rFloat, gFloat, bFloat, brightnessPct);
        armElkFullScaleForAtomicStream();
        LedNativePrefs.saveColorAndBrightness(
            appCtx,
            LedProtocolCodec.clampByte(rFloat),
            LedProtocolCodec.clampByte(gFloat),
            LedProtocolCodec.clampByte(bFloat),
            Math.max(1, LedProtocolCodec.clampPercent(brightnessPct, 1, 100))
        );
        double[] pwm = calibrateToPwmFloat(rFloat, gFloat, bFloat, brightnessPct);
        recordPwmFloat(pwm[0], pwm[1], pwm[2]);
        int[] bytesRgb = LedProtocolCodec.calibrateAtomicStreamBytes(
            rFloat,
            gFloat,
            bFloat,
            calProfile,
            calBalR,
            calBalG,
            calBalB,
            brightnessPct,
            turnOnFloorG,
            turnOnFloorB
        );
        lastAtomicR = bytesRgb[0];
        lastAtomicG = bytesRgb[1];
        lastAtomicB = bytesRgb[2];
        byte[] pkt = LedProtocolCodec.buildAtomicRgbPacket(
            getEffectiveProtocol(),
            bytesRgb[0],
            bytesRgb[1],
            bytesRgb[2],
            channelOrder
        );
        enqueuePacket(pkt, true);
    }

    public void sendBrightnessPriority(int r, int g, int b, int brightnessPct) {
        if (chipModeActive) {
            updateChipSpectrumBrightness(Math.max(1, brightnessPct));
            return;
        }
        cancelMorph();
        int safeBr = Math.max(0, Math.min(100, brightnessPct));
        recordOutputFloat(r, g, b, safeBr);
        double[] pwm = calibrateToPwmFloat(r, g, b, safeBr);
        recordPwmFloat(pwm[0], pwm[1], pwm[2]);
        String proto = getEffectiveProtocol();
        boolean useHardwarePrecomp = "hardware".equals(staticDimming) && "elk-bledom".equals(proto);
        if (!useHardwarePrecomp) {
            sendAtomicColorPriority(r, g, b, safeBr);
            return;
        }
        int hwTarget = Math.max(1, safeBr);
        elkFullScaleArmed = false;
        LedNativePrefs.saveColorAndBrightness(appCtx, r, g, b, hwTarget);
        int[] pre = LedProtocolCodec.computeHardwarePrecompensated(
            r, g, b, calProfile, calBalR, calBalG, calBalB, hwTarget, turnOnFloorG, turnOnFloorB
        );
        byte[] colorPkt = LedProtocolCodec.buildColorPacket(proto, pre[0], pre[1], pre[2], pre[3], channelOrder);
        byte[] brPkt = LedProtocolCodec.buildBrightnessPacket(proto, pre[0], pre[1], pre[2], pre[3], channelOrder);
        resetStreamDeadband();
        enqueuePacketSequence(colorPkt, brPkt);
    }

    public void sendHardwareMode(String mode, int speedPct, int r, int g, int b, int brightnessPct) {
        chipModeActive = false;
        cancelMorph();
        elkFullScaleArmed = false;
        int[] cal = LedProtocolCodec.calibrateRgb(
            r, g, b, calProfile, calBalR, calBalG, calBalB, turnOnFloorG, turnOnFloorB
        );
        byte[] pkt = LedProtocolCodec.buildHardwareModePacket(getEffectiveProtocol(), mode, speedPct, cal[0], cal[1], cal[2], brightnessPct, channelOrder);
        enqueuePacket(pkt, true);
    }

    public void sendHardwareSpeed(String mode, int speedPct) {
        byte[] pkt = LedProtocolCodec.buildHardwareSpeedPacket(getEffectiveProtocol(), mode, speedPct);
        enqueuePacket(pkt, false);
    }

    /**
     * Запускает автономный аппаратный перелив «Без BT (чип)» внутри микроконтроллера ленты (v1.9.1):
     * шлёт строго последовательно Brightness -> Speed -> Mode, активирует chipModeActive (блокируя RGB-стрим),
     * чтобы лента продолжала плавно крутить RGB-круг даже после полного выключения Bluetooth на телефоне!
     */
    public void sendChipSpectrumSequence(String chipStyle, int speedPct, int brightnessPct) {
        cancelMorph();
        chipModeActive = true;
        elkFullScaleArmed = false;
        resetStreamDeadband();
        synchronized (queueLock) {
            pendingElkArm = null;
            pendingStream = null;
        }
        int safeSpd = LedProtocolCodec.clampPercent(speedPct, 1, 100);
        int safeBr = LedProtocolCodec.clampPercent(brightnessPct, 1, 100);
        String proto = getEffectiveProtocol();
        if ("elk-bledom".equals(proto)) {
            byte[] brPkt = LedProtocolCodec.buildBrightnessPacket(proto, 255, 255, 255, safeBr, channelOrder);
            byte[] spdPkt = LedProtocolCodec.buildChipSpectrumSpeedPacket(proto, chipStyle, safeSpd);
            byte[] modePkt = LedProtocolCodec.buildChipSpectrumModePacket(proto, chipStyle, safeSpd);
            enqueuePacketSequence(brPkt, spdPkt, modePkt);
        } else {
            byte[] modePkt = LedProtocolCodec.buildChipSpectrumModePacket(proto, chipStyle, safeSpd);
            enqueuePacket(modePkt, true);
        }
    }

    public void updateChipSpectrumSpeed(String chipStyle, int speedPct) {
        if (!chipModeActive) return;
        byte[] spdPkt = LedProtocolCodec.buildChipSpectrumSpeedPacket(getEffectiveProtocol(), chipStyle, speedPct);
        enqueuePacket(spdPkt, false);
    }

    public void updateChipSpectrumBrightness(int brightnessPct) {
        if (!chipModeActive) return;
        String proto = getEffectiveProtocol();
        if (!"elk-bledom".equals(proto)) return;
        int safeBr = LedProtocolCodec.clampPercent(brightnessPct, 1, 100);
        byte[] brPkt = LedProtocolCodec.buildBrightnessPacket(proto, 255, 255, 255, safeBr, channelOrder);
        enqueuePacket(brPkt, false);
    }

    /**
     * Прямая отправка откалиброванного PWM-вектора (0..255 float) без повторной калибровки (v1.9.1):
     * используется PWM-space морфером, драгом и плавным входом в Динамику (0 скачков 0 -> 8/9!).
     * При отключённом BLE тихо обновляет lastPwm и не забивает очередь.
     */
    public boolean sendRawPwmStreamFrame(
        double rPwm,
        double gPwm,
        double bPwm,
        int deadbandThreshold,
        boolean force
    ) {
        if (chipModeActive) return false;
        recordPwmFloat(rPwm, gPwm, bPwm);
        if (!isConnected()) return false;
        armElkFullScaleForAtomicStream();

        int outR = LedProtocolCodec.clampByte(rPwm);
        int outG = LedProtocolCodec.clampByte(gPwm);
        int outB = LedProtocolCodec.clampByte(bPwm);

        if (!force && lastAtomicR >= 0) {
            int maxDelta = Math.max(
                Math.abs(outR - lastAtomicR),
                Math.max(Math.abs(outG - lastAtomicG), Math.abs(outB - lastAtomicB))
            );
            if (maxDelta == 0) return false;
            boolean isZeroEdge = (outR == 0 && outG == 0 && outB == 0) &&
                (lastAtomicR != 0 || lastAtomicG != 0 || lastAtomicB != 0);
            if (maxDelta < Math.max(1, deadbandThreshold) && !isZeroEdge) {
                return false;
            }
        }

        lastAtomicR = outR;
        lastAtomicG = outG;
        lastAtomicB = outB;

        byte[] pkt = LedProtocolCodec.buildAtomicRgbPacket(
            getEffectiveProtocol(),
            outR,
            outG,
            outB,
            channelOrder
        );
        enqueuePacket(pkt, force);
        return true;
    }

    /**
     * Атомарный 1-пакетный кадр для «жидкой» Динамики и Музыки (v1.9.1):
     * — Дробный расчёт через `calibrateAtomicStreamFloat` -> `sendRawPwmStreamFrame`;
     * — При отключённом BLE тихо пропускает GATT-запись, позволяя Динамике непрерывно крутить фазу!
     */
    public boolean sendAtomicStreamFrame(
        double rFloat,
        double gFloat,
        double bFloat,
        double brightnessPct,
        int deadbandThreshold,
        boolean force
    ) {
        if (chipModeActive) return false;
        recordOutputFloat(rFloat, gFloat, bFloat, brightnessPct);
        double[] pwm = calibrateToPwmFloat(rFloat, gFloat, bFloat, brightnessPct);
        return sendRawPwmStreamFrame(pwm[0], pwm[1], pwm[2], deadbandThreshold, force);
    }

    /** Обратная совместимость: делегирует в атомарный 1-пакетный поток */
    public void sendStreamFrame(int r, int g, int b, int brightnessPct, boolean includeColor, boolean force) {
        sendAtomicStreamFrame(r, g, b, brightnessPct, 1, force);
    }

    // ==================== АНТИ-ДЕДЛОК ОЧЕРЕДЬ ЗАПИСИ ====================

    private void enqueuePacket(byte[] bytes, boolean priority) {
        if (bytes == null || bytes.length == 0) return;
        synchronized (queueLock) {
            if (priority) {
                priorityQueue.clear();
                priorityQueue.addLast(Arrays.copyOf(bytes, bytes.length));
            } else {
                pendingStream = Arrays.copyOf(bytes, bytes.length);
            }
            scheduleDrainLocked();
        }
    }

    private void enqueuePacketSequence(byte[]... packets) {
        if (packets == null || packets.length == 0) return;
        synchronized (queueLock) {
            priorityQueue.clear();
            for (byte[] p : packets) {
                if (p != null && p.length > 0) {
                    priorityQueue.addLast(Arrays.copyOf(p, p.length));
                }
            }
            scheduleDrainLocked();
        }
    }

    private void clearWriteQueue() {
        synchronized (queueLock) {
            pendingElkArm = null;
            priorityQueue.clear();
            pendingStream = null;
            writeInFlight = false;
            writeGen += 1;
            if (drainFuture != null) {
                drainFuture.cancel(false);
                drainFuture = null;
            }
            if (writeTimeoutFuture != null) {
                writeTimeoutFuture.cancel(false);
                writeTimeoutFuture = null;
            }
        }
    }

    private void scheduleDrainLocked() {
        if (writeInFlight) return;
        boolean hasPriority = pendingElkArm != null || !priorityQueue.isEmpty();
        if (!hasPriority && pendingStream == null) return;

        long throttle = currentThrottleMs;
        long elapsed = System.currentTimeMillis() - lastWriteAtMs;
        if (hasPriority || elapsed >= throttle) {
            if (drainFuture != null) {
                drainFuture.cancel(false);
                drainFuture = null;
            }
            exec.execute(this::drainNext);
            return;
        }

        if (drainFuture == null) {
            long wait = Math.max(1L, throttle - elapsed);
            drainFuture = exec.schedule(
                () -> {
                    synchronized (queueLock) {
                        drainFuture = null;
                    }
                    drainNext();
                },
                wait,
                TimeUnit.MILLISECONDS
            );
        }
    }

    private void adjustPacingLocked(long rttMs, boolean ok) {
        if (!adaptivePacingEnabled) return;
        if (!ok) {
            fastWriteStreak = 0;
            currentThrottleMs = Math.min(maxThrottleMs, currentThrottleMs + 8L);
            return;
        }
        emaWriteRttMs = emaWriteRttMs * 0.72 + rttMs * 0.28;
        if (rttMs > currentThrottleMs * 1.15 || emaWriteRttMs > currentThrottleMs * 0.92) {
            fastWriteStreak = 0;
            long target = Math.max(currentThrottleMs + 4L, (long) Math.ceil(emaWriteRttMs * 1.18));
            currentThrottleMs = Math.min(maxThrottleMs, target);
        } else if (currentThrottleMs > minThrottleMs) {
            fastWriteStreak += 1;
            if (fastWriteStreak >= 14 && emaWriteRttMs < currentThrottleMs * 0.74) {
                fastWriteStreak = 0;
                currentThrottleMs = Math.max(minThrottleMs, currentThrottleMs - 2L);
            }
        }
    }

    private void drainNext() {
        byte[] payload;
        int myGen;
        synchronized (queueLock) {
            if (writeInFlight) return;
            if (pendingElkArm != null) {
                payload = pendingElkArm;
                pendingElkArm = null;
            } else if (!priorityQueue.isEmpty()) {
                payload = priorityQueue.pollFirst();
            } else if (pendingStream != null && !chipModeActive) {
                payload = pendingStream;
                pendingStream = null;
            } else {
                if (chipModeActive) pendingStream = null;
                return;
            }
            writeInFlight = true;
            writeGen += 1;
            myGen = writeGen;
            long now = System.currentTimeMillis();
            lastWriteAtMs = now;
            currentWriteStartedAtMs = now;
        }

        BluetoothGatt g;
        BluetoothGattCharacteristic ch;
        boolean noResp;
        synchronized (gattLock) {
            g = gatt;
            ch = writeChar;
            noResp = writeWithoutResponse;
        }

        if (g == null || ch == null || !hasConnectPerm()) {
            onWriteFinished(false);
            return;
        }

        synchronized (queueLock) {
            if (writeTimeoutFuture != null) writeTimeoutFuture.cancel(false);
            writeTimeoutFuture = exec.schedule(
                () -> handleWriteTimeout(myGen),
                WRITE_TIMEOUT_MS,
                TimeUnit.MILLISECONDS
            );
        }

        boolean dispatched;
        try {
            int writeType = noResp
                ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                int code = g.writeCharacteristic(ch, payload, writeType);
                dispatched = (code == android.bluetooth.BluetoothStatusCodes.SUCCESS);
            } else {
                dispatched = writeLegacy(g, ch, payload, writeType);
            }
        } catch (Exception e) {
            dispatched = false;
        }

        if (!dispatched) {
            onWriteFinished(false);
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean writeLegacy(
        BluetoothGatt g,
        BluetoothGattCharacteristic ch,
        byte[] payload,
        int writeType
    ) {
        ch.setWriteType(writeType);
        ch.setValue(payload);
        return g.writeCharacteristic(ch);
    }

    private void handleWriteTimeout(int expectedGen) {
        boolean triggerDrop = false;
        synchronized (queueLock) {
            if (!writeInFlight || writeGen != expectedGen) return;
            writeInFlight = false;
            writeGen += 1;
            writeTimeouts += 1;
            consecutiveWriteFails += 1;
            adjustPacingLocked(WRITE_TIMEOUT_MS, false);
            if (consecutiveWriteFails >= MAX_WRITE_FAILS && !manualDisconnect) {
                consecutiveWriteFails = 0;
                triggerDrop = true;
            } else {
                scheduleDrainLocked();
            }
        }
        emitState();
        if (triggerDrop) {
            handleUnexpectedDrop();
        }
    }

    private void onWriteFinished(boolean ok) {
        boolean triggerDrop = false;
        synchronized (queueLock) {
            if (writeTimeoutFuture != null) {
                writeTimeoutFuture.cancel(false);
                writeTimeoutFuture = null;
            }
            long rttMs = Math.max(0L, System.currentTimeMillis() - currentWriteStartedAtMs);
            writeInFlight = false;
            adjustPacingLocked(rttMs, ok);
            if (ok) {
                consecutiveWriteFails = 0;
            } else {
                consecutiveWriteFails += 1;
                if (consecutiveWriteFails >= MAX_WRITE_FAILS && !manualDisconnect && "connected".equals(status)) {
                    consecutiveWriteFails = 0;
                    triggerDrop = true;
                }
            }
            if (!triggerDrop) {
                scheduleDrainLocked();
            }
        }
        if (triggerDrop) {
            handleUnexpectedDrop();
        }
    }

    private void emitState() {
        Listener l = listener;
        if (l != null) {
            StateSnapshot snap = getSnapshot();
            mainHandler.post(() -> l.onStateChanged(snap));
        }
    }

    public void shutdown() {
        stopScan();
        disconnect();
        exec.shutdownNow();
    }
}
