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
import java.util.ArrayList;
import java.util.Arrays;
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
            this.lastError = lastError;
        }
    }

    private static final long THROTTLE_MS = 48L;
    private static final long WRITE_TIMEOUT_MS = 500L;
    private static final int MAX_WRITE_FAILS = 3;
    private static final long KEEP_ALIVE_INTERVAL_MS = 18000L;
    private static final long KEEP_ALIVE_IDLE_MS = 15000L;
    private static final long[] RECONNECT_DELAYS_MS = new long[] { 1000L, 2000L, 4000L, 8000L, 8000L, 8000L };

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

    // Очередь записи с приоритетным слотом для цвета/питания и отдельным слотом для стрима яркости
    private final Object queueLock = new Object();
    private byte[] pendingPriority = null;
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

    private ScanCallback activeScanCallback;
    private final Map<String, ScannedDevice> scannedMap = new LinkedHashMap<>();

    // Deadband для потоковых кадров (сбрасывается при смене цвета/реконнекте)
    private int lastStreamBr = -1;
    private int lastStreamR = -1;
    private int lastStreamG = -1;
    private int lastStreamB = -1;

    public NativeBleController(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        reloadConfigFromPrefs();
    }

    public void setListener(@Nullable Listener listener) {
        this.listener = listener;
    }

    public void reloadConfigFromPrefs() {
        protocolOverride = LedNativePrefs.getProtocolOverride(appCtx);
        channelOrder = LedNativePrefs.getChannelOrder(appCtx);
        calProfile = LedNativePrefs.getCalibrationProfile(appCtx);
        calBalR = LedNativePrefs.getCalBalR(appCtx);
        calBalG = LedNativePrefs.getCalBalG(appCtx);
        calBalB = LedNativePrefs.getCalBalB(appCtx);
        detectedProtocol = LedNativePrefs.getLastProtocol(appCtx);
    }

    public void updateConfig(
        String protocolOverride,
        String channelOrder,
        String calProfile,
        int balR,
        int balG,
        int balB
    ) {
        this.protocolOverride = protocolOverride != null ? protocolOverride : "auto";
        this.channelOrder = channelOrder != null ? channelOrder : "RGB";
        this.calProfile = calProfile != null ? calProfile : "grisard-rgb";
        this.calBalR = Math.max(50, Math.min(100, balR));
        this.calBalG = Math.max(50, Math.min(100, balG));
        this.calBalB = Math.max(50, Math.min(100, balB));
        LedNativePrefs.saveConfig(appCtx, this.protocolOverride, this.channelOrder, this.calProfile, this.calBalR, this.calBalG, this.calBalB);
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
            lastError
        );
    }

    public void setStreamActive(boolean active) {
        this.streamActive = active;
        synchronized (gattLock) {
            if (gatt != null && "connected".equals(status) && hasConnectPerm()) {
                try {
                    gatt.requestConnectionPriority(
                        active ? BluetoothGatt.CONNECTION_PRIORITY_HIGH : BluetoothGatt.CONNECTION_PRIORITY_BALANCED
                    );
                } catch (Exception ignored) {
                    // ignore
                }
            }
        }
    }

    public void resetStreamDeadband() {
        lastStreamBr = -1;
        lastStreamR = -1;
        lastStreamG = -1;
        lastStreamB = -1;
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
                    g.requestConnectionPriority(
                        streamActive ? BluetoothGatt.CONNECTION_PRIORITY_HIGH : BluetoothGatt.CONNECTION_PRIORITY_BALANCED
                    );
                } catch (Exception ignored) {}

                startKeepAlive();
                signalConnectLatch(true);
                emitState();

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
        if (attemptIdx >= RECONNECT_DELAYS_MS.length) {
            status = "disconnected";
            reconnectAttempt = 0;
            emitState();
            return;
        }

        status = "reconnecting";
        reconnectAttempt = attemptIdx + 1;
        emitState();

        long delay = RECONNECT_DELAYS_MS[attemptIdx];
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
        LedNativePrefs.savePower(appCtx, on);
        byte[] pkt = LedProtocolCodec.buildPowerPacket(getEffectiveProtocol(), on);
        enqueuePacket(pkt, true);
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

    /** Приоритетная отправка цвета (из RGB-круга / свотча) — НИКОГДА не перетирается стримом яркости! */
    public void sendColorPriority(int r, int g, int b, int brightnessPct) {
        LedNativePrefs.saveColorAndBrightness(appCtx, r, g, b, Math.max(1, brightnessPct));
        int[] cal = LedProtocolCodec.calibrateRgb(r, g, b, calProfile, calBalR, calBalG, calBalB);
        byte[] pkt = LedProtocolCodec.buildColorPacket(getEffectiveProtocol(), cal[0], cal[1], cal[2], brightnessPct, channelOrder);
        lastStreamR = r;
        lastStreamG = g;
        lastStreamB = b;
        enqueuePacket(pkt, true);
    }

    public void sendBrightnessPriority(int r, int g, int b, int brightnessPct) {
        LedNativePrefs.saveColorAndBrightness(appCtx, r, g, b, Math.max(1, brightnessPct));
        int[] cal = LedProtocolCodec.calibrateRgb(r, g, b, calProfile, calBalR, calBalG, calBalB);
        byte[] pkt = LedProtocolCodec.buildBrightnessPacket(getEffectiveProtocol(), cal[0], cal[1], cal[2], brightnessPct, channelOrder);
        lastStreamBr = brightnessPct;
        enqueuePacket(pkt, true);
    }

    public void sendHardwareMode(String mode, int speedPct, int r, int g, int b, int brightnessPct) {
        int[] cal = LedProtocolCodec.calibrateRgb(r, g, b, calProfile, calBalR, calBalG, calBalB);
        byte[] pkt = LedProtocolCodec.buildHardwareModePacket(getEffectiveProtocol(), mode, speedPct, cal[0], cal[1], cal[2], brightnessPct, channelOrder);
        enqueuePacket(pkt, true);
    }

    public void sendHardwareSpeed(String mode, int speedPct) {
        byte[] pkt = LedProtocolCodec.buildHardwareSpeedPacket(getEffectiveProtocol(), mode, speedPct);
        enqueuePacket(pkt, false);
    }

    /** Потоковый кадр для автономной Музыки / Динамики с встроенным deadband */
    public void sendStreamFrame(int r, int g, int b, int brightnessPct, boolean includeColor, boolean force) {
        int br = LedProtocolCodec.clampPercent(brightnessPct, 0, 100);
        boolean colorChanged = force ||
            lastStreamR < 0 ||
            Math.max(Math.abs(r - lastStreamR), Math.max(Math.abs(g - lastStreamG), Math.abs(b - lastStreamB))) >= 5;
        boolean brEdge = (br == 0 || br == 1 || br == 100) && br != lastStreamBr;
        boolean brChanged = force || lastStreamBr < 0 || Math.abs(br - lastStreamBr) >= 3 || brEdge;

        if (!colorChanged && !brChanged) return;

        int[] cal = LedProtocolCodec.calibrateRgb(r, g, b, calProfile, calBalR, calBalG, calBalB);
        String proto = getEffectiveProtocol();

        if (includeColor && colorChanged) {
            lastStreamR = r;
            lastStreamG = g;
            lastStreamB = b;
            byte[] cPkt = LedProtocolCodec.buildColorPacket(proto, cal[0], cal[1], cal[2], br, channelOrder);
            enqueuePacket(cPkt, force);
            if (!"elk-bledom".equals(proto)) {
                lastStreamBr = br;
                return;
            }
        }

        if (brChanged) {
            lastStreamBr = br;
            byte[] bPkt = LedProtocolCodec.buildBrightnessPacket(proto, cal[0], cal[1], cal[2], br, channelOrder);
            enqueuePacket(bPkt, false);
        }
    }

    // ==================== АНТИ-ДЕДЛОК ОЧЕРЕДЬ ЗАПИСИ ====================

    private void enqueuePacket(byte[] bytes, boolean priority) {
        if (bytes == null || bytes.length == 0) return;
        synchronized (queueLock) {
            if (priority) {
                pendingPriority = Arrays.copyOf(bytes, bytes.length);
            } else {
                pendingStream = Arrays.copyOf(bytes, bytes.length);
            }
            scheduleDrainLocked();
        }
    }

    private void clearWriteQueue() {
        synchronized (queueLock) {
            pendingPriority = null;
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
        boolean hasPriority = pendingPriority != null;
        if (!hasPriority && pendingStream == null) return;

        long elapsed = System.currentTimeMillis() - lastWriteAtMs;
        if (hasPriority || elapsed >= THROTTLE_MS) {
            if (drainFuture != null) {
                drainFuture.cancel(false);
                drainFuture = null;
            }
            exec.execute(this::drainNext);
            return;
        }

        if (drainFuture == null) {
            long wait = Math.max(1L, THROTTLE_MS - elapsed);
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

    private void drainNext() {
        byte[] payload;
        int myGen;
        synchronized (queueLock) {
            if (writeInFlight) return;
            if (pendingPriority != null) {
                payload = pendingPriority;
                pendingPriority = null;
            } else if (pendingStream != null) {
                payload = pendingStream;
                pendingStream = null;
            } else {
                return;
            }
            writeInFlight = true;
            writeGen += 1;
            myGen = writeGen;
            lastWriteAtMs = System.currentTimeMillis();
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
            writeInFlight = false;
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
