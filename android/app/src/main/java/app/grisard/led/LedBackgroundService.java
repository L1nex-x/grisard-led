package app.grisard.led;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.Visualizer;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Автономное нативное ядро Grisard LED v1.6.0:
 * — Единственный владелец NativeBleController (BluetoothGatt) на всё приложение;
 * — Автономная фоновая Музыка в Java (Visualizer(0) / AudioPlaybackCapture / AudioRecord ->
 *   NativeBeatDetector -> прямой BLE-поток), работает часами при выключенном экране и замороженном WebView;
 * — Автономная фоновая Динамика в Java (20 Гц, все 7 алгоритмов из LedProtocolCodec);
 * — Автономный циркадный движок (Засыпание / Рассвет) и ночной будильник (ACTION_ALARM_FIRE:
 *   до 6 попыток реконнекта BLE -> плавное 2-минутное затухание -> тройное power:false);
 * — Быстрая плитка шторки Android (ACTION_QUICK_TOGGLE_POWER);
 * — Watchdog Visualizer(0) (2.5 с) и AudioRecord (1.5 с) + автопродление PARTIAL_WAKE_LOCK каждые 30 мин.
 */
public class LedBackgroundService extends Service {

    // Старые действия (совместимость с SystemAudioPlugin)
    public static final String ACTION_START_AUDIO = "app.grisard.led.action.START_AUDIO";
    public static final String ACTION_RESTART_AUDIO = "app.grisard.led.action.RESTART_AUDIO";
    public static final String ACTION_STOP_AUDIO = "app.grisard.led.action.STOP_AUDIO";
    public static final String ACTION_START_KEEP_ALIVE = "app.grisard.led.action.START_KEEP_ALIVE";
    public static final String ACTION_STOP_KEEP_ALIVE = "app.grisard.led.action.STOP_KEEP_ALIVE";
    public static final String ACTION_STOP_ALL = "app.grisard.led.action.STOP_ALL";
    public static final String ACTION_STOP_FROM_NOTIFICATION = "app.grisard.led.action.STOP_FROM_NOTIFICATION";

    // Новые автономные действия v1.6.0
    public static final String ACTION_START_NATIVE_MUSIC = "app.grisard.led.action.START_NATIVE_MUSIC";
    public static final String ACTION_STOP_NATIVE_MUSIC = "app.grisard.led.action.STOP_NATIVE_MUSIC";
    public static final String ACTION_START_NATIVE_DYNAMIC = "app.grisard.led.action.START_NATIVE_DYNAMIC";
    public static final String ACTION_STOP_NATIVE_DYNAMIC = "app.grisard.led.action.STOP_NATIVE_DYNAMIC";
    public static final String ACTION_START_NATIVE_CIRCADIAN = "app.grisard.led.action.START_NATIVE_CIRCADIAN";
    public static final String ACTION_STOP_NATIVE_CIRCADIAN = "app.grisard.led.action.STOP_NATIVE_CIRCADIAN";
    public static final String ACTION_ALARM_FIRE = "app.grisard.led.action.ALARM_FIRE";
    public static final String ACTION_QUICK_TOGGLE_POWER = "app.grisard.led.action.QUICK_TOGGLE_POWER";

    public static final String EXTRA_AUDIO_MODE = "audioMode";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";
    public static final String EXTRA_KEEP_ALIVE_MODE = "keepAliveMode";
    public static final String EXTRA_KEEP_ALIVE_LABEL = "keepAliveLabel";
    public static final String EXTRA_TICK_INTERVAL_MS = "tickIntervalMs";

    public static final String AUDIO_NONE = "none";
    public static final String AUDIO_VISUALIZER = "visualizer";
    public static final String AUDIO_MICROPHONE = "nativeMicrophone";
    public static final String AUDIO_PLAYBACK_CAPTURE = "playbackCapture";

    public static final String KEEP_NONE = "none";
    public static final String KEEP_DYNAMIC = "dynamic";
    public static final String KEEP_SLEEP = "sleep";
    public static final String KEEP_SUNRISE = "sunrise";
    public static final String KEEP_TIMER = "timer";

    private static final String CHANNEL_ID = "grisard_led_background";
    private static final int NOTIFICATION_ID = 4120;
    private static final int SAMPLE_RATE = 44100;
    private static final int CHUNK_SAMPLES = 768; // ~17.4 мс окно PCM для минимальной задержки бита
    private static final long MIN_AUDIO_EMIT_MS = 20L; // ~50 Гц опрос аудиопотока
    private static final long UI_TELEMETRY_INTERVAL_MS = 48L; // ~20 Гц только при открытом UI
    private static final long WAKE_LOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L;
    private static final long WAKE_LOCK_RENEW_MS = 30L * 60L * 1000L;
    private static final long VISUALIZER_STALL_MS = 2500L;
    private static final long VISUALIZER_RESTART_COOLDOWN_MS = 3200L;
    private static final long RECORD_STALL_MS = 1500L;
    private static final double NON_ZERO_EPS = 0.008;
    private static final long SILENCE_THRESHOLD_MS = 3200L;

    private static final double[] BASS_FREQS_HZ = new double[] { 48.0, 74.0, 105.0, 138.0 };
    private static final double[] VOICE_FREQS_HZ = new double[] { 220.0, 460.0, 920.0, 1650.0, 2400.0 };
    private static final double[] HIGH_FREQS_HZ = new double[] { 3200.0, 5000.0, 7200.0 };

    // Совместимость со старым SystemAudioPlugin
    public interface ServiceCallbacks {
        void onAudioFrame(double bassEnergy, double voiceEnergy, double highEnergy, double broadband, String tier);
        void onAudioHealth(String status, int restarts);
        void onAudioStopped(@Nullable String reason);
        void onBackgroundTick(String mode, long timestampMs);
        void onStoppedByUser();
    }

    // Новые колбэки для NativeLedPlugin v1.9.0
    public interface NativeCallbacks {
        void onAudioTelemetry(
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
        );
        void onAudioHealth(String status, int restarts);
        void onAudioStopped(@Nullable String reason);
        void onDynamicFrame(int r, int g, int b, int brightness, int activeIndex);
        void onCircadianFrame(String kind, double progress, int remainingMinutes, int r, int g, int b, int brightness, boolean completed);
        void onPowerChanged(boolean on, String source);
        void onAlarmCompleted(String kind, boolean power);
        void onStoppedByUser();
    }

    private static volatile NativeBleController sharedBle;
    private static volatile ServiceCallbacks legacyCallbacks;
    private static volatile NativeCallbacks nativeCallbacks;
    private static volatile boolean serviceActive = false;
    private static volatile boolean uiVisible = true;
    private static volatile String activeEngineName = "none"; // none | music | dynamic | circadian | alarm
    private static volatile String sharedAudioTier = AUDIO_NONE;
    private static volatile String sharedAudioHealth = "active";
    private static volatile int sharedAudioRestarts = 0;

    // Общие потокобезопасные параметры автономных движков (обновляются мгновенно из NativeLedPlugin!)
    private static final Object ENGINE_LOCK = new Object();
    private static volatile boolean nativeMusicAutonomous = false;
    private static volatile String musicMode = "pulse"; // pulse | rhythm | boost | flow
    private static volatile String musicBaseKind = "color"; // color | dynamic
    private static volatile String musicBackdropLabel = "";
    private static volatile int musicBaseR = 245;
    private static volatile int musicBaseG = 146;
    private static volatile int musicBaseB = 64;
    private static volatile int musicBaseBrightness = 82;
    private static volatile int musicFloorPct = 18;
    private static volatile int[][] musicPalette = new int[][] {
        { 255, 138, 60 },
        { 255, 92, 92 },
        { 255, 196, 94 },
        { 216, 128, 255 },
    };
    private static volatile int[][] musicDynColors = new int[][] {
        { 255, 59, 20 },
        { 255, 122, 31 },
        { 255, 190, 85 },
    };
    private static volatile String musicDynStyle = "crossfade";
    private static volatile String musicDynSpectrumMode = "gamut";
    private static volatile double musicDynStepSeconds = 4.0;
    private static volatile int musicDynDepthPct = 74;
    private static volatile int musicPaletteIndex = 0;
    private static volatile double[] rhythmFromRgb = new double[] { 245.0, 146.0, 64.0 };
    private static volatile double[] rhythmToRgb = new double[] { 245.0, 146.0, 64.0 };
    private static volatile long rhythmBlendStartMs = 0L;
    private static volatile double musicDynamicPhaseMs = 0.0;
    private static volatile long musicLastPhaseAtMs = 0L;
    private static volatile int musicCurrentR = 245;
    private static volatile int musicCurrentG = 146;
    private static volatile int musicCurrentB = 64;
    private static volatile int musicCurrentBr = 82;
    private static final NativeBeatDetector sharedBeatDetector = new NativeBeatDetector();

    // Параметры автономной 8-алгоритмовой Динамики (вкл. «Весь RGB» + «Без BT (чип)»)
    private static volatile int[][] dynColors = new int[][] {
        { 245, 146, 64 },
        { 92, 168, 255 },
    };
    private static volatile String dynStyle = "crossfade";
    private static volatile String dynSpectrumMode = "gamut"; // gamut | ring | chip
    private static volatile String dynChipStyle = "smooth-rgb"; // smooth-rgb | rainbow-step | soft-breath
    private static volatile double dynStepSeconds = 4.0;
    private static volatile int dynDepthPct = 70;
    private static volatile int dynBrightness = 82;
    private static volatile String dynLabel = "Динамика";
    private static volatile boolean dynForceImmediate = false;
    private static volatile double[] dynBlendFromPwm = null;
    private static volatile long dynBlendStartMs = 0L;
    private static volatile long dynBlendDurationMs = 0L;

    // Параметры автономного Циркадного режима
    private static volatile String circadianKind = "sleep";
    private static volatile long circadianDurationMs = 20L * 60L * 1000L;
    private static volatile int circadianStartBr = 70;

    public static synchronized NativeBleController getBleController(Context ctx) {
        if (sharedBle == null) {
            sharedBle = new NativeBleController(ctx.getApplicationContext());
        }
        return sharedBle;
    }

    public static void setCallbacks(@Nullable ServiceCallbacks cb) {
        legacyCallbacks = cb;
    }

    public static void setNativeCallbacks(@Nullable NativeCallbacks cb) {
        nativeCallbacks = cb;
    }

    public static void setUiVisible(boolean visible) {
        uiVisible = visible;
    }

    public static boolean isRunning() {
        return serviceActive;
    }

    public static String getActiveEngineName() {
        return activeEngineName;
    }

    public static String getSharedAudioTier() {
        return sharedAudioTier;
    }

    public static String getSharedAudioHealth() {
        return sharedAudioHealth;
    }

    public static int getSharedAudioRestarts() {
        return sharedAudioRestarts;
    }

    public static void configureNativeMusic(
        String mode,
        int sensitivity,
        String focus,
        int punch,
        int floorPct,
        int cooldownMs,
        int vibeDepth,
        int r,
        int g,
        int b,
        int baseBrightness,
        @Nullable int[][] palette,
        @Nullable String baseKind,
        @Nullable int[][] dynamicColors,
        @Nullable String dynamicStyle,
        @Nullable Double dynamicStepSeconds,
        @Nullable Integer dynamicDepth,
        @Nullable String spectrumMode,
        @Nullable String backdropLabel
    ) {
        synchronized (ENGINE_LOCK) {
            if (mode != null && !mode.isEmpty()) musicMode = mode;
            if (baseKind != null && !baseKind.isEmpty()) {
                musicBaseKind = "dynamic".equals(baseKind) ? "dynamic" : "color";
            }
            if (backdropLabel != null) musicBackdropLabel = backdropLabel;
            musicFloorPct = Math.max(0, Math.min(70, floorPct));
            musicBaseR = LedProtocolCodec.clampByte(r);
            musicBaseG = LedProtocolCodec.clampByte(g);
            musicBaseB = LedProtocolCodec.clampByte(b);
            musicBaseBrightness = LedProtocolCodec.clampPercent(baseBrightness, 1, 100);
            if (!"rhythm".equals(musicMode)) {
                musicCurrentR = musicBaseR;
                musicCurrentG = musicBaseG;
                musicCurrentB = musicBaseB;
            }
            if (palette != null && palette.length > 0) {
                musicPalette = palette;
                musicPaletteIndex = musicPaletteIndex % palette.length;
            }
            if (dynamicColors != null && dynamicColors.length >= 2) {
                musicDynColors = dynamicColors;
                musicPaletteIndex = musicPaletteIndex % dynamicColors.length;
            }
            if (dynamicStyle != null && !dynamicStyle.isEmpty()) musicDynStyle = dynamicStyle;
            if (spectrumMode != null && !spectrumMode.isEmpty()) {
                musicDynSpectrumMode = "ring".equals(spectrumMode) ? "ring" : "gamut";
            }
            if (dynamicStepSeconds != null) {
                musicDynStepSeconds = Math.max(0.3, Math.min(180.0, dynamicStepSeconds));
            }
            if (dynamicDepth != null) {
                musicDynDepthPct = Math.max(0, Math.min(100, dynamicDepth));
            }
            rhythmFromRgb = new double[] { musicCurrentR, musicCurrentG, musicCurrentB };
            rhythmToRgb = new double[] { musicCurrentR, musicCurrentG, musicCurrentB };
            rhythmBlendStartMs = System.currentTimeMillis();
            musicDynamicPhaseMs = 0.0;
            musicLastPhaseAtMs = System.currentTimeMillis();
            sharedBeatDetector.setParams(sensitivity, focus, punch, cooldownMs, vibeDepth);
        }
    }

    public static void updateNativeMusicTuning(
        @Nullable String mode,
        @Nullable Integer sensitivity,
        @Nullable String focus,
        @Nullable Integer punch,
        @Nullable Integer floorPct,
        @Nullable Integer cooldownMs,
        @Nullable Integer vibeDepth,
        @Nullable Integer baseBrightness,
        @Nullable int[][] palette,
        @Nullable String baseKind,
        @Nullable int[][] dynamicColors,
        @Nullable String dynamicStyle,
        @Nullable Double dynamicStepSeconds,
        @Nullable Integer dynamicDepth,
        @Nullable String spectrumMode,
        @Nullable String backdropLabel
    ) {
        synchronized (ENGINE_LOCK) {
            if (mode != null && !mode.isEmpty()) {
                musicMode = mode;
                if (!"rhythm".equals(mode)) {
                    musicCurrentR = musicBaseR;
                    musicCurrentG = musicBaseG;
                    musicCurrentB = musicBaseB;
                }
            }
            if (baseKind != null && !baseKind.isEmpty()) {
                musicBaseKind = "dynamic".equals(baseKind) ? "dynamic" : "color";
            }
            if (backdropLabel != null) musicBackdropLabel = backdropLabel;
            if (floorPct != null) musicFloorPct = Math.max(0, Math.min(70, floorPct));
            if (baseBrightness != null) musicBaseBrightness = LedProtocolCodec.clampPercent(baseBrightness, 1, 100);
            if (palette != null && palette.length > 0) {
                musicPalette = palette;
                musicPaletteIndex = musicPaletteIndex % palette.length;
            }
            if (dynamicColors != null && dynamicColors.length >= 2) {
                musicDynColors = dynamicColors;
                musicPaletteIndex = musicPaletteIndex % dynamicColors.length;
            }
            if (dynamicStyle != null && !dynamicStyle.isEmpty()) musicDynStyle = dynamicStyle;
            if (spectrumMode != null && !spectrumMode.isEmpty()) {
                musicDynSpectrumMode = "ring".equals(spectrumMode) ? "ring" : "gamut";
            }
            if (dynamicStepSeconds != null) {
                musicDynStepSeconds = Math.max(0.3, Math.min(180.0, dynamicStepSeconds));
            }
            if (dynamicDepth != null) {
                musicDynDepthPct = Math.max(0, Math.min(100, dynamicDepth));
            }
            sharedBeatDetector.setParams(
                sensitivity != null ? sensitivity : sharedBeatDetector.getSensitivity(),
                focus != null ? focus : sharedBeatDetector.getFocus(),
                punch != null ? punch : sharedBeatDetector.getPunch(),
                cooldownMs != null ? cooldownMs : sharedBeatDetector.getCooldownMs(),
                vibeDepth != null ? vibeDepth : sharedBeatDetector.getVibeDepth()
            );
        }
    }

    /**
     * Мгновенное и железобетонное обновление цвета RGB-круга прямо во время Музыки:
     * 1) Синхронно обновляет базовый цвет, фиксирует color-базу и (при необходимости) переводит rhythm/boost -> pulse;
     * 2) Шлёт атомарный пакет через ПРИОРИТЕТНЫЙ слот BLE — аудиокадр его никогда не перетрёт.
     */
    public static void setNativeMusicColorImmediate(Context ctx, int r, int g, int b, boolean forcePulse) {
        int cr = LedProtocolCodec.clampByte(r);
        int cg = LedProtocolCodec.clampByte(g);
        int cb = LedProtocolCodec.clampByte(b);
        int brToSend;
        synchronized (ENGINE_LOCK) {
            musicBaseKind = "color";
            musicBaseR = cr;
            musicBaseG = cg;
            musicBaseB = cb;
            musicCurrentR = cr;
            musicCurrentG = cg;
            musicCurrentB = cb;
            rhythmFromRgb = new double[] { cr, cg, cb };
            rhythmToRgb = new double[] { cr, cg, cb };
            if (forcePulse && ("rhythm".equals(musicMode) || "boost".equals(musicMode))) {
                musicMode = "pulse";
            }
            brToSend = Math.max(1, musicCurrentBr > 0 ? musicCurrentBr : musicBaseBrightness);
        }
        NativeBleController ble = getBleController(ctx);
        ble.sendAtomicColorPriority(cr, cg, cb, brToSend);
    }

    private static boolean isChipSpectrumLocked() {
        return "spectrum".equals(dynStyle) && "chip".equals(dynSpectrumMode);
    }

    public static void configureNativeDynamic(
        @Nullable Context ctx,
        int[][] colors,
        String style,
        double stepSeconds,
        int depthPct,
        int brightness,
        @Nullable String spectrumMode,
        @Nullable String chipStyle,
        @Nullable String label,
        boolean crossfadeIfChanged
    ) {
        boolean sendFullChip = false;
        boolean sendChipSpeed = false;
        boolean sendChipBr = false;
        boolean exitedChip = false;
        String activeChipStyle;
        double activeStepSec;
        int activeBr;

        synchronized (ENGINE_LOCK) {
            boolean wasChip = isChipSpectrumLocked();
            boolean effectSwitched = false;
            boolean chipStyleChanged = false;
            boolean stepChanged = false;
            boolean brChanged = false;

            if (colors != null && colors.length > 0) {
                if (dynColors == null || dynColors.length != colors.length) {
                    effectSwitched = true;
                } else {
                    for (int i = 0; i < colors.length; i++) {
                        if (
                            dynColors[i][0] != colors[i][0] ||
                            dynColors[i][1] != colors[i][1] ||
                            dynColors[i][2] != colors[i][2]
                        ) {
                            effectSwitched = true;
                            break;
                        }
                    }
                }
                dynColors = colors;
            }
            if (style != null && !style.isEmpty() && !style.equals(dynStyle)) {
                dynStyle = style;
                effectSwitched = true;
            }
            if (spectrumMode != null && !spectrumMode.isEmpty()) {
                String sm = "chip".equals(spectrumMode)
                    ? "chip"
                    : ("ring".equals(spectrumMode) ? "ring" : "gamut");
                if (!sm.equals(dynSpectrumMode)) {
                    dynSpectrumMode = sm;
                    effectSwitched = true;
                }
            }
            if (chipStyle != null && !chipStyle.isEmpty()) {
                String cs = "rainbow-step".equals(chipStyle)
                    ? "rainbow-step"
                    : ("soft-breath".equals(chipStyle) ? "soft-breath" : "smooth-rgb");
                if (!cs.equals(dynChipStyle)) {
                    dynChipStyle = cs;
                    chipStyleChanged = true;
                }
            }

            double nextStep = Math.max(0.3, Math.min(180.0, stepSeconds));
            if (Math.abs(nextStep - dynStepSeconds) >= 0.05) {
                dynStepSeconds = nextStep;
                stepChanged = true;
            }
            dynDepthPct = Math.max(0, Math.min(100, depthPct));
            int nextBr = Math.max(1, Math.min(100, brightness));
            if (nextBr != dynBrightness) {
                dynBrightness = nextBr;
                brChanged = true;
            }
            if (label != null && !label.isEmpty()) dynLabel = label;

            boolean nowChip = isChipSpectrumLocked();
            activeChipStyle = dynChipStyle;
            activeStepSec = dynStepSeconds;
            activeBr = dynBrightness;

            if ("dynamic".equals(activeEngineName)) {
                if (nowChip) {
                    dynBlendFromPwm = null;
                    dynBlendDurationMs = 0L;
                    if (!wasChip || chipStyleChanged) {
                        sendFullChip = true;
                    } else {
                        if (stepChanged) sendChipSpeed = true;
                        if (brChanged) sendChipBr = true;
                    }
                } else {
                    if (wasChip) {
                        exitedChip = true;
                    }
                    if (crossfadeIfChanged && effectSwitched && ctx != null) {
                        double[] curPwm = getBleController(ctx).getLastPwmFloat();
                        dynBlendFromPwm = new double[] { curPwm[0], curPwm[1], curPwm[2] };
                        dynBlendStartMs = System.currentTimeMillis();
                        dynBlendDurationMs = 600L;
                    } else {
                        dynForceImmediate = true;
                    }
                }
            }
        }

        if (ctx != null) {
            NativeBleController ble = getBleController(ctx);
            if (sendFullChip) {
                ble.setStreamActive(false);
                int spd = LedProtocolCodec.stepSecondsToChipSpeed(activeStepSec);
                ble.sendChipSpectrumSequence(activeChipStyle, spd, activeBr);
            } else {
                if (sendChipSpeed) {
                    int spd = LedProtocolCodec.stepSecondsToChipSpeed(activeStepSec);
                    ble.updateChipSpectrumSpeed(activeChipStyle, spd);
                }
                if (sendChipBr) {
                    ble.updateChipSpectrumBrightness(activeBr);
                }
                if (exitedChip) {
                    ble.setChipModeActive(false);
                    ble.setStreamActive(true);
                    ble.resetStreamDeadband();
                }
            }
            persistDynamicSnapshot(ctx);
        }
    }

    private static void persistDynamicSnapshot(Context ctx) {
        try {
            org.json.JSONObject obj = new org.json.JSONObject();
            synchronized (ENGINE_LOCK) {
                org.json.JSONArray arr = new org.json.JSONArray();
                if (dynColors != null) {
                    for (int[] c : dynColors) {
                        arr.put(String.format(java.util.Locale.US, "#%02X%02X%02X", c[0] & 0xff, c[1] & 0xff, c[2] & 0xff));
                    }
                }
                obj.put("colors", arr);
                obj.put("style", dynStyle);
                obj.put("spectrumMode", dynSpectrumMode);
                obj.put("chipStyle", dynChipStyle);
                obj.put("stepSeconds", dynStepSeconds);
                obj.put("depth", dynDepthPct);
                obj.put("brightness", dynBrightness);
                obj.put("label", dynLabel);
            }
            LedNativePrefs.saveDynamicStateJson(ctx, obj.toString());
        } catch (Exception ignored) {
            // ignore
        }
    }

    public static org.json.JSONObject getLiveDynamicSnapshotJson() {
        org.json.JSONObject obj = new org.json.JSONObject();
        try {
            synchronized (ENGINE_LOCK) {
                obj.put("running", "dynamic".equals(activeEngineName));
                obj.put("style", dynStyle);
                obj.put("spectrumMode", dynSpectrumMode);
                obj.put("chipStyle", dynChipStyle);
                obj.put("stepSeconds", dynStepSeconds);
                obj.put("depth", dynDepthPct);
                obj.put("brightness", dynBrightness);
                obj.put("label", dynLabel);
                org.json.JSONArray arr = new org.json.JSONArray();
                if (dynColors != null) {
                    for (int[] c : dynColors) {
                        arr.put(String.format(java.util.Locale.US, "#%02X%02X%02X", c[0] & 0xff, c[1] & 0xff, c[2] & 0xff));
                    }
                }
                obj.put("colors", arr);
            }
        } catch (Exception ignored) {}
        return obj;
    }

    public static void configureNativeCircadian(String kind, int durationMin, int startBrightness) {
        synchronized (ENGINE_LOCK) {
            circadianKind = "sunrise".equals(kind) ? "sunrise" : "sleep";
            circadianDurationMs = Math.max(1L, Math.min(60L, durationMin)) * 60L * 1000L;
            circadianStartBr = Math.max(5, Math.min(100, startBrightness));
        }
    }

    public static boolean canStartForegroundFor(Context ctx, String audioMode, String keepAliveMode) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            return true;
        }
        return computeForegroundTypeFor(ctx, audioMode, keepAliveMode) != 0;
    }

    public static boolean hasBluetoothConnectPermission(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT)
            == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean hasRecordAudioPermission(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
    }

    private static int computeForegroundTypeFor(Context ctx, String audioMode, String keepAliveMode) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return 0;
        }

        int fgsType = 0;
        boolean hasBle = hasBluetoothConnectPermission(ctx);
        boolean hasMic = hasRecordAudioPermission(ctx);

        if (hasBle) {
            fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        }

        if (AUDIO_PLAYBACK_CAPTURE.equals(audioMode)) {
            fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
        } else if (AUDIO_MICROPHONE.equals(audioMode) || AUDIO_VISUALIZER.equals(audioMode)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMic) {
                fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
        }

        if (fgsType == 0 && !KEEP_NONE.equals(keepAliveMode) && hasBle) {
            fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        }

        return fgsType;
    }

    private final AtomicBoolean pcmRunning = new AtomicBoolean(false);
    private final Object visualizerLock = new Object();

    private volatile String currentAudioMode = AUDIO_NONE;
    private volatile String currentKeepAliveMode = KEEP_NONE;
    private String currentKeepAliveLabel = null;
    private long currentTickIntervalMs = 75L;

    private Visualizer visualizer;
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord audioRecord;
    private Thread captureThread;

    private ScheduledExecutorService tickExecutor;
    private ScheduledFuture<?> tickFuture;
    private ScheduledExecutorService dynamicExecutor;
    private ScheduledFuture<?> dynamicFuture;
    private ScheduledFuture<?> circadianFuture;
    private ScheduledExecutorService watchdogExecutor;
    private ScheduledFuture<?> watchdogFuture;
    private ScheduledExecutorService workerExecutor;

    private PowerManager.WakeLock wakeLock;
    private long lastWakeLockRenewMs = 0L;
    private boolean foregroundPromoted = false;

    private volatile long lastAudioCallbackMs = 0L;
    private volatile long lastNonZeroAudioMs = 0L;
    private volatile long lastAudioRestartMs = 0L;
    private volatile long lastTelemetryEmitMs = 0L;
    private volatile long lastDynamicUiEmitMs = 0L;
    private volatile long dynamicStartedAtMs = 0L;
    private volatile long circadianStartedAtMs = 0L;
    private volatile int audioRestartCount = 0;
    private volatile String lastHealthStatus = "active";

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent == null) {
            stopEverythingAndSelf(false, null);
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP_FROM_NOTIFICATION.equals(action)) {
            stopEverythingAndSelf(true, null);
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_ALL.equals(action)) {
            stopEverythingAndSelf(false, null);
            return START_NOT_STICKY;
        }

        if (ACTION_QUICK_TOGGLE_POWER.equals(action)) {
            boolean nextPower = intent.getBooleanExtra("power", !LedNativePrefs.getPower(this));
            handleQuickTileToggle(nextPower);
            return START_NOT_STICKY;
        }

        if (ACTION_ALARM_FIRE.equals(action)) {
            String kind = intent.getStringExtra(LedAlarmScheduler.EXTRA_ALARM_KIND);
            boolean softFade = intent.getBooleanExtra(LedAlarmScheduler.EXTRA_SOFT_FADE, true);
            long targetEndMs = intent.getLongExtra(LedAlarmScheduler.EXTRA_TARGET_END_MS, System.currentTimeMillis());
            int durationMin = intent.getIntExtra(LedAlarmScheduler.EXTRA_DURATION_MIN, 20);
            handleAlarmFire(kind != null ? kind : "sleep_timer", softFade, targetEndMs, durationMin);
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_NATIVE_MUSIC.equals(action) || ACTION_STOP_AUDIO.equals(action)) {
            nativeMusicAutonomous = false;
            stopAudioInternal(null);
            LedNativePrefs.saveActiveEngineMode(this, "none");
            getBleController(this).setStreamActive(isAnyStreamActive());
            refreshActiveEngineName();
            finishIfIdle();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_NATIVE_DYNAMIC.equals(action)) {
            stopNativeDynamicInternal();
            LedNativePrefs.saveActiveEngineMode(this, "none");
            NativeBleController ble = getBleController(this);
            ble.setChipModeActive(false);
            ble.setStreamActive(isAnyStreamActive());
            refreshActiveEngineName();
            finishIfIdle();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_NATIVE_CIRCADIAN.equals(action)) {
            stopNativeCircadianInternal();
            getBleController(this).setStreamActive(isAnyStreamActive());
            refreshActiveEngineName();
            finishIfIdle();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_KEEP_ALIVE.equals(action)) {
            stopKeepAliveInternal();
            refreshActiveEngineName();
            finishIfIdle();
            return START_NOT_STICKY;
        }

        if (ACTION_RESTART_AUDIO.equals(action)) {
            if (AUDIO_VISUALIZER.equals(currentAudioMode)) {
                restartVisualizerSafely();
            } else if (AUDIO_MICROPHONE.equals(currentAudioMode)) {
                restartMicrophoneSafely();
            }
            return START_NOT_STICKY;
        }

        if (ACTION_START_NATIVE_MUSIC.equals(action)) {
            stopNativeDynamicInternal();
            stopNativeCircadianInternal();
            stopKeepAliveInternal();
            nativeMusicAutonomous = true;
            sharedBeatDetector.reset();

            String requestedMode = intent.getStringExtra(EXTRA_AUDIO_MODE);
            if (requestedMode == null) requestedMode = AUDIO_VISUALIZER;
            startAudioFlow(requestedMode, intent);
            return START_NOT_STICKY;
        }

        if (ACTION_START_AUDIO.equals(action)) {
            nativeMusicAutonomous = false;
            String requestedMode = intent.getStringExtra(EXTRA_AUDIO_MODE);
            if (requestedMode == null) requestedMode = AUDIO_VISUALIZER;
            startAudioFlow(requestedMode, intent);
            return START_NOT_STICKY;
        }

        if (ACTION_START_NATIVE_DYNAMIC.equals(action)) {
            nativeMusicAutonomous = false;
            stopAudioInternal(null);
            stopNativeCircadianInternal();
            stopKeepAliveInternal();
            currentKeepAliveMode = KEEP_DYNAMIC;
            currentKeepAliveLabel = dynLabel;

            if (!promoteOrUpdateForeground()) {
                // Даже без FGS (редкий случай отсутствия прав) запустим тикер пока жива Activity
                acquireWakeLock();
            } else {
                acquireWakeLock();
            }

            serviceActive = true;
            ensureWatchdogStarted();
            startNativeDynamicLoop();
            refreshActiveEngineName();
            return START_NOT_STICKY;
        }

        if (ACTION_START_NATIVE_CIRCADIAN.equals(action)) {
            nativeMusicAutonomous = false;
            stopAudioInternal(null);
            stopNativeDynamicInternal();
            stopKeepAliveInternal();
            currentKeepAliveMode = "sunrise".equals(circadianKind) ? KEEP_SUNRISE : KEEP_SLEEP;
            currentKeepAliveLabel = "sunrise".equals(circadianKind) ? "Рассвет" : "Засыпание";

            promoteOrUpdateForeground();
            acquireWakeLock();
            serviceActive = true;
            ensureWatchdogStarted();
            startNativeCircadianLoop();
            refreshActiveEngineName();
            return START_NOT_STICKY;
        }

        if (ACTION_START_KEEP_ALIVE.equals(action)) {
            String mode = intent.getStringExtra(EXTRA_KEEP_ALIVE_MODE);
            if (mode == null || mode.isEmpty()) mode = KEEP_DYNAMIC;
            String label = intent.getStringExtra(EXTRA_KEEP_ALIVE_LABEL);
            long interval = intent.getLongExtra(EXTRA_TICK_INTERVAL_MS, 75L);
            currentKeepAliveMode = mode;
            currentKeepAliveLabel = label;
            currentTickIntervalMs = Math.max(55L, Math.min(2000L, interval));

            if (!promoteOrUpdateForeground()) {
                currentKeepAliveMode = KEEP_NONE;
                finishIfIdle();
                return START_NOT_STICKY;
            }

            acquireWakeLock();
            serviceActive = true;
            ensureWatchdogStarted();
            startKeepAliveTicker();
            refreshActiveEngineName();
            return START_NOT_STICKY;
        }

        return START_NOT_STICKY;
    }

    private void startAudioFlow(String requestedMode, Intent intent) {
        stopAudioInternal(null);
        currentAudioMode = requestedMode;
        sharedAudioTier = requestedMode;

        if (!promoteOrUpdateForeground()) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Не удалось запустить фоновый сервис аудио.");
            finishIfIdle();
            return;
        }

        acquireWakeLock();
        serviceActive = true;
        long now = System.currentTimeMillis();
        lastAudioCallbackMs = now;
        lastNonZeroAudioMs = now;
        emitHealthIfChanged("active");
        ensureWatchdogStarted();

        NativeBleController ble = getBleController(this);
        if (nativeMusicAutonomous) {
            bindServiceBleReconnectHook();
            ble.cancelMorph();
            ble.setStreamActive(true);
            ble.resetStreamDeadband();
            LedNativePrefs.saveActiveEngineMode(this, "music");
            if ("dynamic".equals(musicBaseKind) && musicDynColors != null && musicDynColors.length >= 2) {
                int[] firstC = musicDynColors[0];
                ble.sendAtomicColorPriority(firstC[0], firstC[1], firstC[2], musicBaseBrightness);
            } else {
                ble.sendAtomicColorPriority(musicBaseR, musicBaseG, musicBaseB, musicBaseBrightness);
            }
        }

        if (AUDIO_VISUALIZER.equals(requestedMode)) {
            startVisualizerInternal();
        } else if (AUDIO_MICROPHONE.equals(requestedMode)) {
            startMicrophoneInternal();
        } else if (AUDIO_PLAYBACK_CAPTURE.equals(requestedMode)) {
            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            Intent resultData = getParcelableIntent(intent, EXTRA_RESULT_DATA);
            if (resultCode != Activity.RESULT_OK || resultData == null) {
                currentAudioMode = AUDIO_NONE;
                sharedAudioTier = AUDIO_NONE;
                nativeMusicAutonomous = false;
                notifyAudioStopped("Захват звука устройства отменён пользователем.");
                finishIfIdle();
                return;
            }
            startPlaybackCaptureInternal(resultCode, resultData);
        }
        refreshActiveEngineName();
    }

    // ==================== АВТОНОМНАЯ ОБРАБОТКА АУДИО-КАДРА В JAVA ====================

    private void handleRawAudioBands(
        double bassEnergy,
        double voiceEnergy,
        double highEnergy,
        double broadband,
        String tier
    ) {
        long now = System.currentTimeMillis();

        // Обратная совместимость со старым SystemAudioPlugin (если кто-то его слушает)
        ServiceCallbacks legacy = legacyCallbacks;
        if (legacy != null && !nativeMusicAutonomous) {
            legacy.onAudioFrame(bassEnergy, voiceEnergy, highEnergy, broadband, tier);
        }

        if (!nativeMusicAutonomous) return;

        boolean isMic = AUDIO_MICROPHONE.equals(tier);
        NativeBeatDetector.Output out = sharedBeatDetector.processBands(
            bassEnergy,
            voiceEnergy,
            highEnergy,
            broadband,
            isMic,
            now
        );

        double sendRf;
        double sendGf;
        double sendBf;
        double sendBrFloat;
        int sendR;
        int sendG;
        int sendB;
        int sendBr;
        String activeMode;
        boolean dynamicBase;

        synchronized (ENGINE_LOCK) {
            activeMode = musicMode;
            dynamicBase = "dynamic".equals(musicBaseKind)
                && ("spectrum".equals(musicDynStyle) || (musicDynColors != null && musicDynColors.length >= 2));
            double maxBr = Math.max(12.0, (double) musicBaseBrightness);
            double vibe = Math.max(0.18, Math.min(1.0, out.vibeFactor));
            // Двухконтурный Вайб v1.9.0: в тихих куплетах огни мягкие (<55%), на дропах раскрываются до 100%!
            double vibeCeiling = Math.max(8.0, Math.min(100.0, maxBr * vibe));
            double rawFloor = Math.min(maxBr - 4.0, Math.max(0.0, (double) musicFloorPct));
            double minBr = Math.min(rawFloor, vibeCeiling * 0.68);
            double punchCurve = 0.72 + (sharedBeatDetector.getPunch() / 100.0) * 0.88;
            double shapedEnv = Math.pow(Math.max(0.0, Math.min(1.0, out.envelope)), punchCurve);

            long dtPhase = musicLastPhaseAtMs > 0L
                ? Math.max(4L, Math.min(120L, now - musicLastPhaseAtMs))
                : 22L;
            musicLastPhaseAtMs = now;

            if ("rhythm".equals(activeMode)) {
                if (out.isBeat) {
                    if (dynamicBase && "spectrum".equals(musicDynStyle)) {
                        musicPaletteIndex = (musicPaletteIndex + 1) % 3600;
                        double nextAngle = "ring".equals(musicDynSpectrumMode)
                            ? (musicPaletteIndex * 30.0) % 360.0
                            : (musicPaletteIndex * 137.507764) % 360.0;
                        double sat = "ring".equals(musicDynSpectrumMode)
                            ? (25.0 + (LedProtocolCodec.clampPercent(musicDynDepthPct, 0, 100) / 100.0) * 75.0)
                            : Math.max(
                                18.0,
                                Math.min(
                                    100.0,
                                    100.0 - (LedProtocolCodec.clampPercent(musicDynDepthPct, 0, 100) / 100.0) * 78.0
                                        * (0.5 - 0.5 * Math.cos(musicPaletteIndex * 1.19998))
                                )
                            );
                        double[] nextC = LedProtocolCodec.hsvToRgbFloat(
                            LedProtocolCodec.warpedAngleToHue(nextAngle),
                            sat,
                            100.0
                        );
                        rhythmFromRgb = new double[] { musicCurrentR, musicCurrentG, musicCurrentB };
                        rhythmToRgb = nextC;
                        rhythmBlendStartMs = now;
                    } else {
                        int[][] seq = dynamicBase ? musicDynColors : musicPalette;
                        if (seq != null && seq.length > 0) {
                            musicPaletteIndex = (musicPaletteIndex + 1) % seq.length;
                            int[] nextC = seq[musicPaletteIndex];
                            rhythmFromRgb = new double[] { musicCurrentR, musicCurrentG, musicCurrentB };
                            rhythmToRgb = new double[] { nextC[0], nextC[1], nextC[2] };
                            rhythmBlendStartMs = now;
                        }
                    }
                }
                double blendMs = 140.0 + (1.0 - vibe) * 200.0;
                double blendT = Math.min(1.0, Math.max(0.0, (now - rhythmBlendStartMs) / blendMs));
                double smoothBlend = LedProtocolCodec.smootherstep(blendT);
                double[] blended = LedProtocolCodec.interpolateOklabFloat(rhythmFromRgb, rhythmToRgb, smoothBlend);
                sendRf = blended[0];
                sendGf = blended[1];
                sendBf = blended[2];
                sendBrFloat = minBr + (vibeCeiling - minBr) * shapedEnv;
            } else if ("boost".equals(activeMode)) {
                // Разгон: в тихой яме почти замирает, на громких дропах летит в такт битам!
                double vibeSpeedScale = 0.22 + 0.78 * vibe;
                double speedMult = vibeSpeedScale * (0.45 + out.level * 1.35 + out.envelope * 2.8);
                musicDynamicPhaseMs += dtPhase * speedMult;
                int[][] seq = dynamicBase ? musicDynColors : musicPalette;
                String st = dynamicBase ? musicDynStyle : "crossfade";
                double stepS = dynamicBase ? musicDynStepSeconds : 2.8;
                int dp = dynamicBase ? musicDynDepthPct : 76;
                String sm = dynamicBase ? musicDynSpectrumMode : "gamut";
                LedProtocolCodec.DynamicSample baseSample = LedProtocolCodec.sampleDynamicFrame(
                    seq,
                    st,
                    stepS,
                    dp,
                    musicDynamicPhaseMs,
                    (int) Math.round(maxBr),
                    sm
                );
                sendRf = baseSample.rFloat;
                sendGf = baseSample.gFloat;
                sendBf = baseSample.bFloat;
                double baseFrac = baseSample.brightnessFloat / Math.max(1.0, maxBr);
                double audioLift = 0.56 + 0.44 * Math.max(out.level * 0.85, shapedEnv);
                sendBrFloat = Math.max(minBr, Math.min(100.0, vibeCeiling * baseFrac * audioLift));
            } else if ("flow".equals(activeMode)) {
                if (dynamicBase) {
                    musicDynamicPhaseMs += dtPhase * (0.35 + 0.65 * vibe);
                    LedProtocolCodec.DynamicSample baseSample = LedProtocolCodec.sampleDynamicFrame(
                        musicDynColors,
                        musicDynStyle,
                        musicDynStepSeconds,
                        musicDynDepthPct,
                        musicDynamicPhaseMs,
                        (int) Math.round(maxBr),
                        musicDynSpectrumMode
                    );
                    sendRf = baseSample.rFloat;
                    sendGf = baseSample.gFloat;
                    sendBf = baseSample.bFloat;
                } else {
                    sendRf = musicBaseR;
                    sendGf = musicBaseG;
                    sendBf = musicBaseB;
                }
                double flowCurve = Math.pow(Math.max(0.0, Math.min(1.0, out.level)), 0.85);
                sendBrFloat = minBr + (vibeCeiling - minBr) * flowCurve;
            } else {
                // 'pulse': точная вспышка в бит с высотой по vibeCeiling + мягкое фоновое дыхание
                double breath = Math.max(0.0, Math.min(1.0, out.level)) * vibe * 0.14;
                double drive = Math.min(1.0, Math.max(shapedEnv, breath));
                if (dynamicBase) {
                    musicDynamicPhaseMs += dtPhase * (0.45 + 0.55 * vibe);
                    LedProtocolCodec.DynamicSample baseSample = LedProtocolCodec.sampleDynamicFrame(
                        musicDynColors,
                        musicDynStyle,
                        musicDynStepSeconds,
                        musicDynDepthPct,
                        musicDynamicPhaseMs,
                        (int) Math.round(maxBr),
                        musicDynSpectrumMode
                    );
                    sendRf = baseSample.rFloat;
                    sendGf = baseSample.gFloat;
                    sendBf = baseSample.bFloat;
                    double baseMod = 0.45 + 0.55 * (baseSample.brightnessFloat / Math.max(1.0, maxBr));
                    sendBrFloat = (minBr + (vibeCeiling - minBr) * drive) * baseMod;
                } else {
                    sendRf = musicBaseR;
                    sendGf = musicBaseG;
                    sendBf = musicBaseB;
                    sendBrFloat = minBr + (vibeCeiling - minBr) * drive;
                }
            }

            sendR = LedProtocolCodec.clampByte(sendRf);
            sendG = LedProtocolCodec.clampByte(sendGf);
            sendB = LedProtocolCodec.clampByte(sendBf);
            sendBr = LedProtocolCodec.clampPercent(sendBrFloat, 0, 100);
            musicCurrentR = sendR;
            musicCurrentG = sendG;
            musicCurrentB = sendB;
            musicCurrentBr = sendBr;
        }

        // Атомарная 1-пакетная отправка напрямую в BluetoothGatt без WebView!
        // Фронт бита (isBeat=true) уходит в приоритетный слот мгновенно (<25 мс), спад идёт гладко на 30–35 Гц!
        int dbThreshold = (dynamicBase || out.envelope > 0.015 || out.isBeat) ? 1 : 2;
        NativeBleController ble = getBleController(this);
        ble.sendAtomicStreamFrame(sendRf, sendGf, sendBf, sendBrFloat, dbThreshold, out.isBeat);

        // В JS отправляем телеметрию ТОЛЬКО когда экран/приложение открыто (~20 Гц)
        NativeCallbacks ncb = nativeCallbacks;
        if (ncb != null && uiVisible && (now - lastTelemetryEmitMs >= UI_TELEMETRY_INTERVAL_MS || out.isBeat)) {
            lastTelemetryEmitMs = now;
            boolean silent = (now - lastNonZeroAudioMs) >= SILENCE_THRESHOLD_MS;
            ncb.onAudioTelemetry(
                out.level,
                out.bassEnergy,
                out.threshold,
                out.envelope,
                out.vibeEnergy,
                out.vibeFactor,
                out.isBeat,
                sendR,
                sendG,
                sendB,
                sendBr,
                activeMode,
                tier,
                silent
            );
        }
    }

    // ==================== АВТОНОМНАЯ ДИНАМИКА В JAVA (50 ГЦ PWM-SPACE, «БЕЗ BT» ЧИП + НЕПРЕРЫВНАЯ ФАЗА) ====================

    private void bindServiceBleReconnectHook() {
        NativeBleController ble = getBleController(this);
        ble.setServiceReconnectHook(() -> {
            // v1.9.1: при обратном включении Bluetooth / реконнекте (даже без WebView!):
            // — В «Без BT (чип)» НЕ перезаписываем ленту RGB-пакетами (чип сам продолжает крутиться!);
            // — В потоковых режимах НИКОГДА не сбрасываем dynamicStartedAtMs и dynStepSeconds —
            //   мягко вливаемся за 400 мс в PWM-пространстве прямо в текущую живую фазу!
            ble.reloadConfigFromPrefs();
            if (dynamicFuture != null) {
                boolean isChip;
                synchronized (ENGINE_LOCK) {
                    isChip = isChipSpectrumLocked();
                }
                if (isChip) {
                    return;
                }
                ble.setChipModeActive(false);
                ble.sendPower(true);
                ble.setStreamActive(true);
                ble.resetStreamDeadband();
                synchronized (ENGINE_LOCK) {
                    dynBlendFromPwm = new double[] { 0.0, 0.0, 0.0 };
                    dynBlendStartMs = System.currentTimeMillis();
                    dynBlendDurationMs = 400L;
                    dynForceImmediate = true;
                }
            } else if (nativeMusicAutonomous && !AUDIO_NONE.equals(currentAudioMode)) {
                ble.setChipModeActive(false);
                ble.sendPower(true);
                ble.setStreamActive(true);
                ble.resetStreamDeadband();
            }
        });
    }

    private void startNativeDynamicLoop() {
        stopNativeDynamicInternal();
        bindServiceBleReconnectHook();
        if (dynamicExecutor == null || dynamicExecutor.isShutdown()) {
            dynamicExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "GrisardNativeDynamic");
                t.setDaemon(true);
                return t;
            });
        }
        dynamicStartedAtMs = System.currentTimeMillis();
        NativeBleController ble = getBleController(this);
        ble.cancelMorph();
        LedNativePrefs.saveActiveEngineMode(this, "dynamic");

        boolean initChip;
        String initChipStyle;
        double initStepSec;
        int initBr;
        synchronized (ENGINE_LOCK) {
            initChip = isChipSpectrumLocked();
            initChipStyle = dynChipStyle;
            initStepSec = dynStepSeconds;
            initBr = dynBrightness;
            if (initChip) {
                dynBlendFromPwm = null;
                dynBlendDurationMs = 0L;
            } else {
                double[] entryPwm = ble.getLastPwmFloat();
                dynBlendFromPwm = new double[] { entryPwm[0], entryPwm[1], entryPwm[2] };
                dynBlendStartMs = dynamicStartedAtMs;
                dynBlendDurationMs = 650L;
            }
        }

        if (initChip) {
            ble.setStreamActive(false);
            int spd = LedProtocolCodec.stepSecondsToChipSpeed(initStepSec);
            ble.sendChipSpectrumSequence(initChipStyle, spd, initBr);
        } else {
            ble.setChipModeActive(false);
            ble.setStreamActive(true);
            ble.resetStreamDeadband();
        }

        dynamicFuture = dynamicExecutor.scheduleAtFixedRate(
            () -> {
                try {
                    long now = System.currentTimeMillis();
                    long elapsed = Math.max(0L, now - dynamicStartedAtMs);
                    int[][] colors;
                    String style;
                    String specMode;
                    double stepSec;
                    int depth;
                    int br;
                    boolean forceNow;
                    double[] blendFromPwm;
                    long blendStart;
                    long blendDur;
                    boolean isChip;
                    synchronized (ENGINE_LOCK) {
                        colors = dynColors;
                        style = dynStyle;
                        specMode = dynSpectrumMode;
                        stepSec = dynStepSeconds;
                        depth = dynDepthPct;
                        br = dynBrightness;
                        forceNow = dynForceImmediate;
                        dynForceImmediate = false;
                        blendFromPwm = dynBlendFromPwm;
                        blendStart = dynBlendStartMs;
                        blendDur = dynBlendDurationMs;
                        isChip = isChipSpectrumLocked();
                    }

                    // В «Без BT (чип)» НЕ шлём RGB в ленту (чтобы не выбить чип!), только плавно двигаем UI-круг!
                    if (isChip) {
                        NativeCallbacks ncb = nativeCallbacks;
                        if (ncb != null && uiVisible && (forceNow || now - lastDynamicUiEmitMs >= 160L)) {
                            lastDynamicUiEmitMs = now;
                            LedProtocolCodec.DynamicSample visual = LedProtocolCodec.sampleDynamicFrame(
                                colors, "spectrum", stepSec, 100, (double) elapsed, br, "chip"
                            );
                            ncb.onDynamicFrame(visual.r, visual.g, visual.b, visual.brightness, visual.activeIndex);
                        }
                        return;
                    }

                    LedProtocolCodec.DynamicSample sample = LedProtocolCodec.sampleDynamicFrame(
                        colors,
                        style,
                        stepSec,
                        depth,
                        (double) elapsed,
                        br,
                        specMode
                    );

                    NativeBleController ctrl = getBleController(this);
                    double[] targetPwm = ctrl.calibrateToPwmFloat(
                        sample.rFloat, sample.gFloat, sample.bFloat, sample.brightnessFloat
                    );
                    ctrl.recordOutputFloat(sample.rFloat, sample.gFloat, sample.bFloat, sample.brightnessFloat);

                    double[] sendPwm = targetPwm;
                    if (blendFromPwm != null && blendDur > 0L) {
                        double rawT = (double) (now - blendStart) / (double) blendDur;
                        if (rawT >= 1.0) {
                            synchronized (ENGINE_LOCK) {
                                dynBlendFromPwm = null;
                                dynBlendDurationMs = 0L;
                            }
                        } else if (rawT > 0.0) {
                            sendPwm = LedProtocolCodec.samplePwmMorphPoint(blendFromPwm, null, targetPwm, rawT, true);
                        }
                    }

                    // При отключённом BT тихо пропустит GATT-запись, но цикл и фаза продолжают идти непрерывно!
                    ctrl.sendRawPwmStreamFrame(sendPwm[0], sendPwm[1], sendPwm[2], 1, forceNow);

                    NativeCallbacks ncb = nativeCallbacks;
                    if (ncb != null && uiVisible && (forceNow || now - lastDynamicUiEmitMs >= 80L)) {
                        lastDynamicUiEmitMs = now;
                        ncb.onDynamicFrame(
                            sample.r,
                            sample.g,
                            sample.b,
                            sample.brightness,
                            sample.activeIndex
                        );
                    }
                } catch (Exception ignored) {
                    // ignore
                }
            },
            0L,
            20L,
            TimeUnit.MILLISECONDS
        );
    }

    private void stopNativeDynamicInternal() {
        if (dynamicFuture != null) {
            dynamicFuture.cancel(false);
            dynamicFuture = null;
        }
        if (KEEP_DYNAMIC.equals(currentKeepAliveMode)) {
            currentKeepAliveMode = KEEP_NONE;
            currentKeepAliveLabel = null;
        }
    }

    // ==================== АВТОНОМНЫЙ ЦИРКАДНЫЙ ДВИЖОК (ЗАСЫПАНИЕ / РАССВЕТ) ====================

    private void startNativeCircadianLoop() {
        stopNativeCircadianInternal();
        if (dynamicExecutor == null || dynamicExecutor.isShutdown()) {
            dynamicExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "GrisardNativeDynamic");
                t.setDaemon(true);
                return t;
            });
        }
        circadianStartedAtMs = System.currentTimeMillis();
        NativeBleController ble = getBleController(this);
        ble.setStreamActive(true);
        ble.resetStreamDeadband();

        circadianFuture = dynamicExecutor.scheduleAtFixedRate(
            () -> {
                try {
                    long now = System.currentTimeMillis();
                    String kind;
                    long durMs;
                    int startBr;
                    synchronized (ENGINE_LOCK) {
                        kind = circadianKind;
                        durMs = circadianDurationMs;
                        startBr = circadianStartBr;
                    }
                    double progress = Math.max(0.0, Math.min(1.0, (double) (now - circadianStartedAtMs) / (double) Math.max(1000L, durMs)));
                    int remMin = (int) Math.ceil(Math.max(0L, durMs - (now - circadianStartedAtMs)) / 60000.0);
                    LedProtocolCodec.DynamicSample sample = LedProtocolCodec.sampleCircadianFrame(kind, progress, startBr);

                    if (progress >= 1.0) {
                        stopNativeCircadianInternal();
                        if ("sleep".equals(kind)) {
                            ble.sendPowerOffTripleBlocking();
                            LedQuickTileService.requestTileRefresh(this);
                            NativeCallbacks ncb = nativeCallbacks;
                            if (ncb != null) {
                                ncb.onCircadianFrame(kind, 1.0, 0, sample.r, sample.g, sample.b, 0, true);
                                ncb.onPowerChanged(false, "circadian_sleep");
                            }
                        } else {
                            ble.sendColorPriority(sample.r, sample.g, sample.b, sample.brightness);
                            ble.sendBrightnessPriority(sample.r, sample.g, sample.b, sample.brightness);
                            NativeCallbacks ncb = nativeCallbacks;
                            if (ncb != null) {
                                ncb.onCircadianFrame(kind, 1.0, 0, sample.r, sample.g, sample.b, sample.brightness, true);
                            }
                        }
                        ble.setStreamActive(isAnyStreamActive());
                        refreshActiveEngineName();
                        finishIfIdle();
                        return;
                    }

                    ble.sendStreamFrame(sample.r, sample.g, sample.b, sample.brightness, true, false);
                    NativeCallbacks ncb = nativeCallbacks;
                    if (ncb != null && uiVisible) {
                        ncb.onCircadianFrame(kind, progress, remMin, sample.r, sample.g, sample.b, sample.brightness, false);
                    }
                } catch (Exception ignored) {
                    // ignore
                }
            },
            0L,
            2000L,
            TimeUnit.MILLISECONDS
        );
    }

    private void stopNativeCircadianInternal() {
        if (circadianFuture != null) {
            circadianFuture.cancel(false);
            circadianFuture = null;
        }
        if (KEEP_SLEEP.equals(currentKeepAliveMode) || KEEP_SUNRISE.equals(currentKeepAliveMode)) {
            currentKeepAliveMode = KEEP_NONE;
            currentKeepAliveLabel = null;
        }
    }

    // ==================== НОЧНОЙ БУДИЛЬНИК И БЫСТРАЯ ПЛИТКА ====================

    private void ensureWorkerExecutor() {
        if (workerExecutor == null || workerExecutor.isShutdown()) {
            workerExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "GrisardNativeWorker");
                t.setDaemon(true);
                return t;
            });
        }
    }

    private void handleAlarmFire(String kind, boolean softFade, long targetEndMs, int durationMin) {
        currentKeepAliveMode = KEEP_TIMER;
        currentKeepAliveLabel = "schedule_sunrise".equals(kind) ? "Рассвет по расписанию" : "Выключение ленты";
        promoteOrUpdateForeground();
        acquireWakeLock();
        serviceActive = true;
        activeEngineName = "alarm";

        ensureWorkerExecutor();
        workerExecutor.execute(() -> {
            try {
                NativeBleController ble = getBleController(this);
                ble.reloadConfigFromPrefs();

                if ("schedule_sunrise".equals(kind)) {
                    boolean connected = ble.ensureConnectedBlocking(6, 1500L);
                    if (connected) {
                        ble.sendPower(true);
                        LedQuickTileService.requestTileRefresh(this);
                        NativeCallbacks ncb = nativeCallbacks;
                        if (ncb != null) ncb.onPowerChanged(true, "schedule_sunrise");
                        configureNativeCircadian("sunrise", durationMin, 85);
                        currentKeepAliveMode = KEEP_SUNRISE;
                        currentKeepAliveLabel = "Рассвет по расписанию";
                        promoteOrUpdateForeground();
                        startNativeCircadianLoop();
                        refreshActiveEngineName();
                    }
                    LedAlarmScheduler.rescheduleNext(this);
                    if (!connected) {
                        currentKeepAliveMode = KEEP_NONE;
                        finishIfIdle();
                    }
                    return;
                }

                // Ночной таймер или расписание выключения
                nativeMusicAutonomous = false;
                stopAudioInternal(null);
                stopNativeDynamicInternal();
                stopNativeCircadianInternal();

                boolean connected = ble.ensureConnectedBlocking(6, 1500L);
                if (connected) {
                    if (softFade) {
                        long remainingMs = Math.min(120_000L, targetEndMs - System.currentTimeMillis());
                        if (remainingMs > 3000L) {
                            int startBr = Math.max(8, LedNativePrefs.getLastBrightness(this));
                            int[] rgb = LedNativePrefs.getLastColor(this);
                            long fadeStart = System.currentTimeMillis();
                            while (true) {
                                long elapsed = System.currentTimeMillis() - fadeStart;
                                if (elapsed >= remainingMs) break;
                                double frac = Math.max(0.0, 1.0 - ((double) elapsed / (double) remainingMs));
                                int nextBr = Math.max(1, (int) Math.round(startBr * frac));
                                ble.sendBrightnessPriority(rgb[0], rgb[1], rgb[2], nextBr);
                                try {
                                    Thread.sleep(1200L);
                                } catch (InterruptedException ie) {
                                    Thread.currentThread().interrupt();
                                    break;
                                }
                            }
                        }
                    }

                    // Тройной пакет выключения для 100% надёжности
                    ble.sendPowerOffTripleBlocking();
                    try {
                        Thread.sleep(450L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    }
                } else {
                    LedNativePrefs.savePower(this, false);
                }

                if ("sleep_timer".equals(kind)) {
                    LedNativePrefs.clearSleepTimer(this);
                }
                LedAlarmScheduler.rescheduleNext(this);
                LedQuickTileService.requestTileRefresh(this);

                NativeCallbacks ncb = nativeCallbacks;
                if (ncb != null) {
                    ncb.onPowerChanged(false, kind);
                    ncb.onAlarmCompleted(kind, false);
                } else if (connected) {
                    // Если UI полностью выгружен — отпускаем GATT чтобы не тратить батарею ночью
                    ble.disconnect();
                }

                currentKeepAliveMode = KEEP_NONE;
                currentKeepAliveLabel = null;
                refreshActiveEngineName();
                finishIfIdle();
            } catch (Exception ignored) {
                LedAlarmScheduler.rescheduleNext(this);
                currentKeepAliveMode = KEEP_NONE;
                finishIfIdle();
            }
        });
    }

    private void handleQuickTileToggle(boolean nextPower) {
        if (!serviceActive) {
            currentKeepAliveMode = KEEP_TIMER;
            currentKeepAliveLabel = nextPower ? "Включение ленты" : "Выключение ленты";
            promoteOrUpdateForeground();
        }
        acquireWakeLock();
        ensureWorkerExecutor();
        workerExecutor.execute(() -> {
            try {
                NativeBleController ble = getBleController(this);
                ble.reloadConfigFromPrefs();
                boolean connected = ble.ensureConnectedBlocking(3, 1000L);
                if (connected) {
                    if (!nextPower) {
                        nativeMusicAutonomous = false;
                        stopAudioInternal(null);
                        stopNativeDynamicInternal();
                        stopNativeCircadianInternal();
                        ble.sendPowerOffTripleBlocking();
                    } else {
                        ble.sendPower(true);
                        int[] rgb = LedNativePrefs.getLastColor(this);
                        int br = LedNativePrefs.getLastBrightness(this);
                        try {
                            Thread.sleep(80L);
                        } catch (InterruptedException ignored) {}
                        ble.sendColorPriority(rgb[0], rgb[1], rgb[2], br);
                        try {
                            Thread.sleep(80L);
                        } catch (InterruptedException ignored) {}
                        ble.sendBrightnessPriority(rgb[0], rgb[1], rgb[2], br);
                    }
                    try {
                        Thread.sleep(350L);
                    } catch (InterruptedException ignored) {}
                }
                LedNativePrefs.savePower(this, nextPower);
                LedQuickTileService.requestTileRefresh(this);

                NativeCallbacks ncb = nativeCallbacks;
                if (ncb != null) {
                    ncb.onPowerChanged(nextPower, "quick_tile");
                }
            } finally {
                if (KEEP_TIMER.equals(currentKeepAliveMode) && AUDIO_NONE.equals(currentAudioMode) && dynamicFuture == null && circadianFuture == null) {
                    currentKeepAliveMode = KEEP_NONE;
                    currentKeepAliveLabel = null;
                    finishIfIdle();
                }
            }
        });
    }

    private boolean isAnyStreamActive() {
        return nativeMusicAutonomous || dynamicFuture != null || circadianFuture != null;
    }

    private void refreshActiveEngineName() {
        if (nativeMusicAutonomous && !AUDIO_NONE.equals(currentAudioMode)) {
            activeEngineName = "music";
        } else if (dynamicFuture != null) {
            activeEngineName = "dynamic";
        } else if (circadianFuture != null) {
            activeEngineName = "circadian";
        } else {
            activeEngineName = "none";
        }
    }

    private boolean promoteOrUpdateForeground() {
        ensureChannel();
        Notification notification = buildNotification();
        int fgsType = computeForegroundTypeFor(this, currentAudioMode, currentKeepAliveMode);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && fgsType == 0) {
            return false;
        }

        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType);
            foregroundPromoted = true;
            return true;
        } catch (SecurityException se) {
            return false;
        } catch (Exception e) {
            if (foregroundPromoted) {
                NotificationManager nm = getSystemService(NotificationManager.class);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notification);
                }
                return true;
            }
            return false;
        }
    }

    private void ensureWatchdogStarted() {
        if (watchdogExecutor == null || watchdogExecutor.isShutdown()) {
            watchdogExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "GrisardAudioWatchdog");
                t.setDaemon(true);
                return t;
            });
        }
        if (watchdogFuture != null && !watchdogFuture.isCancelled()) return;

        watchdogFuture = watchdogExecutor.scheduleAtFixedRate(
            this::runWatchdogStep,
            1500L,
            1000L,
            TimeUnit.MILLISECONDS
        );
    }

    private void runWatchdogStep() {
        if (!serviceActive) return;
        long now = System.currentTimeMillis();

        if (now - lastWakeLockRenewMs >= WAKE_LOCK_RENEW_MS) {
            acquireWakeLock();
        }

        if (AUDIO_VISUALIZER.equals(currentAudioMode)) {
            boolean noCallbacks = (now - lastAudioCallbackMs) >= VISUALIZER_STALL_MS;
            boolean musicPlaying = isSystemMusicActive();
            boolean silentWhileMusic = musicPlaying && (now - lastNonZeroAudioMs) >= VISUALIZER_STALL_MS;

            if ((noCallbacks || silentWhileMusic) && (now - lastAudioRestartMs) >= VISUALIZER_RESTART_COOLDOWN_MS) {
                restartVisualizerSafely();
            } else if (!musicPlaying && (now - lastNonZeroAudioMs) >= VISUALIZER_STALL_MS) {
                emitHealthIfChanged("silent");
            }
        }
    }

    private boolean isSystemMusicActive() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            return am != null && am.isMusicActive();
        } catch (Exception ignored) {
            return false;
        }
    }

    private void restartVisualizerSafely() {
        if (!AUDIO_VISUALIZER.equals(currentAudioMode)) return;
        lastAudioRestartMs = System.currentTimeMillis();
        audioRestartCount += 1;
        sharedAudioRestarts = audioRestartCount;
        emitHealthIfChanged("restarting");

        releaseVisualizerOnly();
        boolean ok = openVisualizer();
        if (ok) {
            long now = System.currentTimeMillis();
            lastAudioCallbackMs = now;
            lastNonZeroAudioMs = now;
            emitHealthIfChanged("active");
        }
    }

    private void restartMicrophoneSafely() {
        if (!AUDIO_MICROPHONE.equals(currentAudioMode)) return;
        lastAudioRestartMs = System.currentTimeMillis();
        audioRestartCount += 1;
        sharedAudioRestarts = audioRestartCount;
        emitHealthIfChanged("restarting");
        boolean wasAutonomous = nativeMusicAutonomous;
        stopAudioInternal(null);
        nativeMusicAutonomous = wasAutonomous;
        currentAudioMode = AUDIO_MICROPHONE;
        sharedAudioTier = AUDIO_MICROPHONE;
        startMicrophoneInternal();
    }

    private void startVisualizerInternal() {
        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO.");
            finishIfIdle();
            return;
        }

        if (!openVisualizer()) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Не удалось запустить Visualizer(0).");
            finishIfIdle();
        }
    }

    private void releaseVisualizerOnly() {
        synchronized (visualizerLock) {
            if (visualizer != null) {
                try {
                    visualizer.setEnabled(false);
                } catch (Exception ignored) {}
                try {
                    visualizer.release();
                } catch (Exception ignored) {}
                visualizer = null;
            }
        }
    }

    private boolean openVisualizer() {
        synchronized (visualizerLock) {
            releaseVisualizerOnly();
            try {
                Visualizer vis = new Visualizer(0);
                int[] range = Visualizer.getCaptureSizeRange();
                int captureSize = range.length >= 2 ? Math.min(1024, range[1]) : 512;
                vis.setCaptureSize(captureSize);
                vis.setScalingMode(Visualizer.SCALING_MODE_NORMALIZED);

                int maxRate = Visualizer.getMaxCaptureRate();
                int rateMilliHz = Math.min(maxRate, 48000); // ~48 Гц для точного onset-попадания в бит

                vis.setDataCaptureListener(
                    new Visualizer.OnDataCaptureListener() {
                        @Override
                        public void onWaveFormDataCapture(Visualizer v, byte[] waveform, int samplingRate) {}

                        @Override
                        public void onFftDataCapture(Visualizer v, byte[] fft, int samplingRateMilliHz) {
                            if (fft == null || fft.length < 8) return;
                            long now = System.currentTimeMillis();
                            lastAudioCallbackMs = now;

                            double sampleRateHz = Math.max(8000.0, samplingRateMilliHz / 1000.0);
                            int binsCount = fft.length / 2;
                            double binHz = sampleRateHz / fft.length;

                            int bassStart = Math.max(1, (int) Math.floor(35.0 / binHz));
                            int bassEnd = Math.min(binsCount - 1, Math.max(bassStart + 1, (int) Math.ceil(140.0 / binHz)));
                            int voiceStart = Math.min(binsCount - 1, Math.max(bassEnd + 1, (int) Math.floor(180.0 / binHz)));
                            int voiceEnd = Math.min(binsCount - 1, Math.max(voiceStart + 1, (int) Math.ceil(2600.0 / binHz)));
                            int highStart = Math.min(binsCount - 1, Math.max(voiceEnd + 1, (int) Math.floor(2600.0 / binHz)));
                            int highEnd = Math.min(binsCount - 1, Math.max(highStart + 1, (int) Math.ceil(8000.0 / binHz)));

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

                            if (
                                bassEnergy > NON_ZERO_EPS ||
                                voiceEnergy > NON_ZERO_EPS ||
                                highEnergy > NON_ZERO_EPS ||
                                broadband > NON_ZERO_EPS
                            ) {
                                lastNonZeroAudioMs = now;
                                emitHealthIfChanged("active");
                            }

                            handleRawAudioBands(bassEnergy, voiceEnergy, highEnergy, broadband, AUDIO_VISUALIZER);
                        }
                    },
                    rateMilliHz,
                    false,
                    true
                );

                vis.setEnabled(true);
                this.visualizer = vis;
                return true;
            } catch (Exception e) {
                releaseVisualizerOnly();
                return false;
            }
        }
    }

    @Nullable
    private AudioRecord createMicrophoneRecord() {
        int minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        int bufBytes = Math.max(minBuf * 2, CHUNK_SAMPLES * 4);

        int[] candidateSources = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
            ? new int[] {
                MediaRecorder.AudioSource.UNPROCESSED,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC,
            }
            : new int[] {
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC,
            };

        for (int src : candidateSources) {
            try {
                AudioRecord candidate = new AudioRecord(
                    src,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufBytes
                );
                if (candidate.getState() == AudioRecord.STATE_INITIALIZED) {
                    return candidate;
                }
                candidate.release();
            } catch (Exception ignored) {}
        }
        return null;
    }

    @Nullable
    private AudioRecord createPlaybackAudioRecord(MediaProjection projection) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || projection == null) return null;
        try {
            AudioPlaybackCaptureConfiguration config =
                new AudioPlaybackCaptureConfiguration.Builder(projection)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .build();

            AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build();

            int minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bufBytes = Math.max(minBuf * 2, CHUNK_SAMPLES * 4);

            AudioRecord rec = new AudioRecord.Builder()
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufBytes)
                .setAudioPlaybackCaptureConfig(config)
                .build();

            if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                return rec;
            }
            rec.release();
        } catch (Exception ignored) {}
        return null;
    }

    private void startMicrophoneInternal() {
        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO для микрофона.");
            finishIfIdle();
            return;
        }

        AudioRecord created = createMicrophoneRecord();
        if (created == null) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Не удалось открыть микрофон (AudioRecord).");
            finishIfIdle();
            return;
        }

        try {
            audioRecord = created;
            pcmRunning.set(true);
            audioRecord.startRecording();
            emitHealthIfChanged("active");

            captureThread = new Thread(
                () -> runPcmCaptureLoop(AUDIO_MICROPHONE, true),
                "GrisardMicCapture"
            );
            captureThread.setPriority(Thread.NORM_PRIORITY);
            captureThread.start();
        } catch (Exception e) {
            nativeMusicAutonomous = false;
            stopAudioInternal("Ошибка записи микрофона: " + e.getMessage());
            finishIfIdle();
        }
    }

    private void startPlaybackCaptureInternal(int resultCode, Intent resultData) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("AudioPlaybackCapture требует Android 10+.");
            finishIfIdle();
            return;
        }

        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            sharedAudioTier = AUDIO_NONE;
            nativeMusicAutonomous = false;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO.");
            finishIfIdle();
            return;
        }

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                currentAudioMode = AUDIO_NONE;
                sharedAudioTier = AUDIO_NONE;
                nativeMusicAutonomous = false;
                notifyAudioStopped("MediaProjectionManager недоступен.");
                finishIfIdle();
                return;
            }

            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                currentAudioMode = AUDIO_NONE;
                sharedAudioTier = AUDIO_NONE;
                nativeMusicAutonomous = false;
                notifyAudioStopped("Не удалось инициализировать MediaProjection.");
                finishIfIdle();
                return;
            }

            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    nativeMusicAutonomous = false;
                    stopAudioInternal("Системный захват звука остановлен.");
                    finishIfIdle();
                }
            };
            mediaProjection.registerCallback(projectionCallback, new Handler(Looper.getMainLooper()));

            AudioRecord rec = createPlaybackAudioRecord(mediaProjection);
            if (rec == null) {
                nativeMusicAutonomous = false;
                stopAudioInternal("Не удалось инициализировать AudioRecord для захвата.");
                finishIfIdle();
                return;
            }

            audioRecord = rec;
            pcmRunning.set(true);
            audioRecord.startRecording();
            emitHealthIfChanged("active");

            captureThread = new Thread(
                () -> runPcmCaptureLoop(AUDIO_PLAYBACK_CAPTURE, false),
                "GrisardPlaybackCapture"
            );
            captureThread.setPriority(Thread.NORM_PRIORITY);
            captureThread.start();
        } catch (SecurityException se) {
            nativeMusicAutonomous = false;
            stopAudioInternal("Нет системного разрешения на захват аудио: " + se.getMessage());
            finishIfIdle();
        } catch (Exception e) {
            nativeMusicAutonomous = false;
            stopAudioInternal("Ошибка AudioPlaybackCapture: " + e.getMessage());
            finishIfIdle();
        }
    }

    private void runPcmCaptureLoop(String tier, boolean isMicrophone) {
        final short[] pcm = new short[CHUNK_SAMPLES];
        final double[] bassCoeffs = buildGoertzelCoeffs(BASS_FREQS_HZ, SAMPLE_RATE);
        final double[] voiceCoeffs = buildGoertzelCoeffs(VOICE_FREQS_HZ, SAMPLE_RATE);
        final double[] highCoeffs = buildGoertzelCoeffs(HIGH_FREQS_HZ, SAMPLE_RATE);

        long lastEmitMs = 0L;
        long errorSinceMs = 0L;

        while (pcmRunning.get()) {
            AudioRecord rec = audioRecord;
            if (rec == null) break;

            int read;
            try {
                read = rec.read(pcm, 0, pcm.length, AudioRecord.READ_BLOCKING);
            } catch (Exception e) {
                read = -1;
            }

            long nowMs = System.currentTimeMillis();

            if (read <= 0) {
                if (errorSinceMs == 0L) errorSinceMs = nowMs;
                if (nowMs - errorSinceMs >= RECORD_STALL_MS) {
                    errorSinceMs = 0L;
                    if (!reopenAudioRecordInline(isMicrophone)) {
                        try {
                            Thread.sleep(250);
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            break;
                        }
                    }
                } else {
                    try {
                        Thread.sleep(45);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                continue;
            }

            errorSinceMs = 0L;
            lastAudioCallbackMs = nowMs;

            if (nowMs - lastEmitMs < MIN_AUDIO_EMIT_MS) continue;
            lastEmitMs = nowMs;

            double mean = 0.0;
            for (int i = 0; i < read; i++) mean += pcm[i];
            mean /= read;

            double sumSq = 0.0;
            for (int i = 0; i < read; i++) {
                double s = (pcm[i] - mean) / 32768.0;
                sumSq += s * s;
            }
            double rms = Math.sqrt(sumSq / read);

            double bassAvg = computeGoertzelBand(pcm, read, mean, bassCoeffs);
            double voiceAvg = computeGoertzelBand(pcm, read, mean, voiceCoeffs);
            double highAvg = computeGoertzelBand(pcm, read, mean, highCoeffs);

            double bassEnergy;
            double voiceEnergy;
            double highEnergy;
            double broadband;

            if (isMicrophone) {
                bassEnergy = Math.min(1.0, Math.log1p(bassAvg * 14.5) / Math.log(15.5));
                voiceEnergy = Math.min(1.0, Math.log1p(voiceAvg * 24.0) / Math.log(25.0));
                highEnergy = Math.min(1.0, Math.log1p(highAvg * 28.0) / Math.log(29.0));
                broadband = Math.min(1.0, Math.log1p(rms * 11.5) / Math.log(12.5));
            } else {
                bassEnergy = Math.min(1.0, Math.max(0.0, bassAvg * 2.9));
                voiceEnergy = Math.min(1.0, Math.max(0.0, voiceAvg * 3.2));
                highEnergy = Math.min(1.0, Math.max(0.0, highAvg * 4.4));
                broadband = Math.min(1.0, Math.max(0.0, rms * 2.4));
            }

            if (
                bassEnergy > NON_ZERO_EPS ||
                voiceEnergy > NON_ZERO_EPS ||
                highEnergy > NON_ZERO_EPS ||
                broadband > NON_ZERO_EPS
            ) {
                lastNonZeroAudioMs = nowMs;
                emitHealthIfChanged("active");
            }

            handleRawAudioBands(bassEnergy, voiceEnergy, highEnergy, broadband, tier);
        }
    }

    private boolean reopenAudioRecordInline(boolean isMicrophone) {
        if (!pcmRunning.get()) return false;
        audioRestartCount += 1;
        sharedAudioRestarts = audioRestartCount;
        emitHealthIfChanged("restarting");

        AudioRecord old = audioRecord;
        audioRecord = null;
        if (old != null) {
            try { old.stop(); } catch (Exception ignored) {}
            try { old.release(); } catch (Exception ignored) {}
        }

        AudioRecord fresh = isMicrophone
            ? createMicrophoneRecord()
            : createPlaybackAudioRecord(mediaProjection);
        if (fresh == null) return false;

        try {
            fresh.startRecording();
            audioRecord = fresh;
            emitHealthIfChanged("active");
            return true;
        } catch (Exception e) {
            try { fresh.release(); } catch (Exception ignored) {}
            return false;
        }
    }

    private void emitHealthIfChanged(String nextStatus) {
        if (nextStatus.equals(lastHealthStatus) && !"restarting".equals(nextStatus)) return;
        lastHealthStatus = nextStatus;
        sharedAudioHealth = nextStatus;
        ServiceCallbacks cb = legacyCallbacks;
        if (cb != null) cb.onAudioHealth(nextStatus, audioRestartCount);
        NativeCallbacks ncb = nativeCallbacks;
        if (ncb != null) ncb.onAudioHealth(nextStatus, audioRestartCount);
    }

    private static double[] buildGoertzelCoeffs(double[] freqsHz, int sampleRate) {
        double[] coeffs = new double[freqsHz.length];
        for (int i = 0; i < freqsHz.length; i++) {
            double omega = (2.0 * Math.PI * freqsHz[i]) / sampleRate;
            coeffs[i] = 2.0 * Math.cos(omega);
        }
        return coeffs;
    }

    private static double computeGoertzelBand(short[] pcm, int read, double dcMean, double[] coeffs) {
        double acc = 0.0;
        for (int f = 0; f < coeffs.length; f++) {
            double coeff = coeffs[f];
            double sPrev = 0.0;
            double sPrev2 = 0.0;
            for (int i = 0; i < read; i++) {
                double sample = (pcm[i] - dcMean) / 32768.0;
                double s = sample + coeff * sPrev - sPrev2;
                sPrev2 = sPrev;
                sPrev = s;
            }
            double power = sPrev2 * sPrev2 + sPrev * sPrev - coeff * sPrev * sPrev2;
            double mag = Math.sqrt(Math.max(0.0, power)) / (read * 0.5);
            acc += mag;
        }
        return coeffs.length > 0 ? acc / coeffs.length : 0.0;
    }

    private void startKeepAliveTicker() {
        stopKeepAliveTickerOnly();
        if (KEEP_NONE.equals(currentKeepAliveMode)) return;

        if (tickExecutor == null || tickExecutor.isShutdown()) {
            tickExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "GrisardBgTicker");
                t.setDaemon(true);
                return t;
            });
        }

        final String modeSnapshot = currentKeepAliveMode;
        tickFuture = tickExecutor.scheduleAtFixedRate(
            () -> {
                ServiceCallbacks cb = legacyCallbacks;
                if (cb != null) cb.onBackgroundTick(modeSnapshot, System.currentTimeMillis());
            },
            currentTickIntervalMs,
            currentTickIntervalMs,
            TimeUnit.MILLISECONDS
        );
    }

    private void stopKeepAliveTickerOnly() {
        if (tickFuture != null) {
            tickFuture.cancel(false);
            tickFuture = null;
        }
    }

    private void stopKeepAliveInternal() {
        stopKeepAliveTickerOnly();
        currentKeepAliveMode = KEEP_NONE;
        currentKeepAliveLabel = null;
    }

    private void stopAudioInternal(@Nullable String reason) {
        pcmRunning.set(false);
        releaseVisualizerOnly();

        if (captureThread != null) {
            captureThread.interrupt();
            try {
                captureThread.join(250);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            captureThread = null;
        }

        if (audioRecord != null) {
            try { audioRecord.stop(); } catch (Exception ignored) {}
            try { audioRecord.release(); } catch (Exception ignored) {}
            audioRecord = null;
        }

        if (mediaProjection != null) {
            try {
                if (projectionCallback != null) mediaProjection.unregisterCallback(projectionCallback);
                mediaProjection.stop();
            } catch (Exception ignored) {}
            projectionCallback = null;
            mediaProjection = null;
        }

        currentAudioMode = AUDIO_NONE;
        sharedAudioTier = AUDIO_NONE;
        if (reason != null) {
            notifyAudioStopped(reason);
        }
    }

    private void finishIfIdle() {
        if (
            AUDIO_NONE.equals(currentAudioMode) &&
            KEEP_NONE.equals(currentKeepAliveMode) &&
            dynamicFuture == null &&
            circadianFuture == null
        ) {
            stopEverythingAndSelf(false, null);
        } else {
            promoteOrUpdateForeground();
        }
    }

    private void stopEverythingAndSelf(boolean stoppedByUser, @Nullable String audioReason) {
        nativeMusicAutonomous = false;
        stopAudioInternal(audioReason);
        stopNativeDynamicInternal();
        stopNativeCircadianInternal();
        stopKeepAliveInternal();

        getBleController(this).setStreamActive(false);

        if (watchdogFuture != null) {
            watchdogFuture.cancel(false);
            watchdogFuture = null;
        }
        if (watchdogExecutor != null) {
            watchdogExecutor.shutdownNow();
            watchdogExecutor = null;
        }
        if (tickExecutor != null) {
            tickExecutor.shutdownNow();
            tickExecutor = null;
        }
        if (dynamicExecutor != null) {
            dynamicExecutor.shutdownNow();
            dynamicExecutor = null;
        }

        releaseWakeLock();
        serviceActive = false;
        foregroundPromoted = false;
        activeEngineName = "none";
        if (stoppedByUser) {
            LedNativePrefs.saveActiveEngineMode(this, "none");
        }

        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {}

        if (stoppedByUser) {
            ServiceCallbacks cb = legacyCallbacks;
            if (cb != null) cb.onStoppedByUser();
            NativeCallbacks ncb = nativeCallbacks;
            if (ncb != null) ncb.onStoppedByUser();
        }

        stopSelf();
    }

    private void notifyAudioStopped(@Nullable String reason) {
        ServiceCallbacks cb = legacyCallbacks;
        if (cb != null) cb.onAudioStopped(reason);
        NativeCallbacks ncb = nativeCallbacks;
        if (ncb != null) ncb.onAudioStopped(reason);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GrisardLED::BackgroundAudioBle");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
                lastWakeLockRenewMs = System.currentTimeMillis();
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Фоновая работа Ореол",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Автономная работа музыки, динамики и таймера ленты в фоне");
        channel.setShowBadge(false);
        channel.setSound(null, null);
        channel.enableVibration(false);
        nm.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent openPending = PendingIntent.getActivity(this, 100, openIntent, piFlags);

        Intent stopIntent = new Intent(this, LedBackgroundService.class);
        stopIntent.setAction(ACTION_STOP_FROM_NOTIFICATION);
        PendingIntent stopPending = PendingIntent.getService(this, 101, stopIntent, piFlags);

        String customName = LedNativePrefs.getCustomStripName(this);
        String brand = (customName != null && !customName.isEmpty()) ? customName : "Ореол";

        String title;
        String text;

        String baseInfo = (musicBackdropLabel != null && !musicBackdropLabel.isEmpty())
            ? (" · " + musicBackdropLabel)
            : "";

        if (AUDIO_MICROPHONE.equals(currentAudioMode)) {
            title = brand + " · Музыка (Микрофон)";
            text = "Автономная реакция в фоне" + baseInfo;
        } else if (AUDIO_PLAYBACK_CAPTURE.equals(currentAudioMode)) {
            title = brand + " · Музыка (Захват)";
            text = "Синхронизация со звуком телефона" + baseInfo;
        } else if (AUDIO_VISUALIZER.equals(currentAudioMode)) {
            title = brand + " · Музыка (Устройство)";
            text = "Синхронизация со звуком в фоне" + baseInfo;
        } else if (dynamicFuture != null || KEEP_DYNAMIC.equals(currentKeepAliveMode)) {
            title = brand + " · Динамика";
            text = currentKeepAliveLabel != null ? currentKeepAliveLabel : "Автономный световой эффект в фоне";
        } else if (KEEP_SLEEP.equals(currentKeepAliveMode)) {
            title = brand + " · Засыпание";
            text = "Мягкий закат и выключение ленты в фоне";
        } else if (KEEP_SUNRISE.equals(currentKeepAliveMode)) {
            title = brand + " · Рассвет";
            text = "Плавное разгорание ленты в фоне";
        } else if (KEEP_TIMER.equals(currentKeepAliveMode)) {
            title = brand + " · Ночной таймер";
            text = currentKeepAliveLabel != null ? currentKeepAliveLabel : "Выполнение команды выключения";
        } else {
            title = brand;
            text = "Фоновое управление лентой активно";
        }

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_tile_led)
            .setContentIntent(openPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Стоп", stopPending)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();
    }

    @SuppressWarnings("deprecation")
    @Nullable
    private static Intent getParcelableIntent(Intent src, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return src.getParcelableExtra(key, Intent.class);
        }
        return src.getParcelableExtra(key);
    }

    @Override
    public void onDestroy() {
        stopEverythingAndSelf(false, null);
        if (workerExecutor != null) {
            workerExecutor.shutdownNow();
            workerExecutor = null;
        }
        super.onDestroy();
    }
}
