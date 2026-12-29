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
 * Единый нативный Foreground Service для Grisard LED v1.4.0:
 * — Удерживает CPU (PARTIAL_WAKE_LOCK) и процесс живыми при сворачивании и выключенном экране;
 * — Выполняет нативный захват звука устройства (Visualizer(0) или Android 10+ AudioPlaybackCapture)
 *   и микрофона/голоса (AudioRecord 16-bit PCM с полосами 40–160 Гц суб-баса и 160–2500 Гц голоса);
 * — Крутит фоновый тикер (ScheduledExecutorService) для кастомной Динамики, Засыпания/Рассвета и Таймера;
 * — Строго вычисляет foregroundServiceType под Android 14/15/16+ (API 34+) только из разрешённых типов;
 * — Показывает тихое уведомление (IMPORTANCE_LOW) с возвратом в приложение и кнопкой «Стоп».
 */
public class LedBackgroundService extends Service {

    public static final String ACTION_START_AUDIO = "app.grisard.led.action.START_AUDIO";
    public static final String ACTION_STOP_AUDIO = "app.grisard.led.action.STOP_AUDIO";
    public static final String ACTION_START_KEEP_ALIVE = "app.grisard.led.action.START_KEEP_ALIVE";
    public static final String ACTION_STOP_KEEP_ALIVE = "app.grisard.led.action.STOP_KEEP_ALIVE";
    public static final String ACTION_STOP_ALL = "app.grisard.led.action.STOP_ALL";
    public static final String ACTION_STOP_FROM_NOTIFICATION = "app.grisard.led.action.STOP_FROM_NOTIFICATION";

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
    private static final int CHUNK_SAMPLES = 1024;
    private static final long MIN_AUDIO_EMIT_MS = 34L; // ~29 Гц
    private static final long WAKE_LOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L; // 6 ч таймаут безопасности

    // Опорные частоты Гёрцеля: суб-бас / бочка (40–160 Гц) и голос / инструменты (160–2500 Гц)
    private static final double[] BASS_FREQS_HZ = new double[] { 55.0, 85.0, 120.0, 155.0 };
    private static final double[] VOICE_FREQS_HZ = new double[] { 220.0, 420.0, 820.0, 1450.0, 2200.0 };

    public interface ServiceCallbacks {
        void onAudioFrame(double bassEnergy, double voiceEnergy, double broadband, String tier);
        void onAudioStopped(@Nullable String reason);
        void onBackgroundTick(String mode, long timestampMs);
        void onStoppedByUser();
    }

    private static volatile ServiceCallbacks callbacks;
    private static volatile boolean serviceActive = false;

    public static void setCallbacks(@Nullable ServiceCallbacks cb) {
        callbacks = cb;
    }

    public static boolean isRunning() {
        return serviceActive;
    }

    /** Проверяет, допустим ли запуск Foreground Service для выбранной задачи на текущей версии Android. */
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

        // Если активен только keep-alive (динамика/таймер), достаточно CONNECTED_DEVICE
        if (fgsType == 0 && !KEEP_NONE.equals(keepAliveMode) && hasBle) {
            fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        }

        return fgsType;
    }

    private final AtomicBoolean pcmRunning = new AtomicBoolean(false);
    private String currentAudioMode = AUDIO_NONE;
    private String currentKeepAliveMode = KEEP_NONE;
    private String currentKeepAliveLabel = null;
    private long currentTickIntervalMs = 75L;

    private Visualizer visualizer;
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord audioRecord;
    private Thread captureThread;

    private ScheduledExecutorService tickExecutor;
    private ScheduledFuture<?> tickFuture;

    private PowerManager.WakeLock wakeLock;
    private boolean foregroundPromoted = false;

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

        if (ACTION_STOP_AUDIO.equals(action)) {
            stopAudioInternal(null);
            if (KEEP_NONE.equals(currentKeepAliveMode)) {
                stopEverythingAndSelf(false, null);
            } else {
                promoteOrUpdateForeground();
            }
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_KEEP_ALIVE.equals(action)) {
            stopKeepAliveInternal();
            if (AUDIO_NONE.equals(currentAudioMode)) {
                stopEverythingAndSelf(false, null);
            } else {
                promoteOrUpdateForeground();
            }
            return START_NOT_STICKY;
        }

        if (ACTION_START_AUDIO.equals(action)) {
            String requestedMode = intent.getStringExtra(EXTRA_AUDIO_MODE);
            if (requestedMode == null) requestedMode = AUDIO_VISUALIZER;

            // Освобождаем предыдущий аудио-источник перед переключением
            stopAudioInternal(null);
            currentAudioMode = requestedMode;

            if (!promoteOrUpdateForeground()) {
                currentAudioMode = AUDIO_NONE;
                notifyAudioStopped("Не удалось запустить фоновый сервис аудио.");
                if (KEEP_NONE.equals(currentKeepAliveMode)) {
                    stopEverythingAndSelf(false, null);
                }
                return START_NOT_STICKY;
            }

            acquireWakeLock();
            serviceActive = true;

            if (AUDIO_VISUALIZER.equals(requestedMode)) {
                startVisualizerInternal();
            } else if (AUDIO_MICROPHONE.equals(requestedMode)) {
                startMicrophoneInternal();
            } else if (AUDIO_PLAYBACK_CAPTURE.equals(requestedMode)) {
                int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
                Intent resultData = getParcelableIntent(intent, EXTRA_RESULT_DATA);
                if (resultCode != Activity.RESULT_OK || resultData == null) {
                    currentAudioMode = AUDIO_NONE;
                    notifyAudioStopped("Захват звука устройства отменён пользователем.");
                    if (KEEP_NONE.equals(currentKeepAliveMode)) {
                        stopEverythingAndSelf(false, null);
                    } else {
                        promoteOrUpdateForeground();
                    }
                    return START_NOT_STICKY;
                }
                startPlaybackCaptureInternal(resultCode, resultData);
            }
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
                if (AUDIO_NONE.equals(currentAudioMode)) {
                    stopEverythingAndSelf(false, null);
                }
                return START_NOT_STICKY;
            }

            acquireWakeLock();
            serviceActive = true;
            startKeepAliveTicker();
            return START_NOT_STICKY;
        }

        return START_NOT_STICKY;
    }

    /**
     * Поднимает сервис в Foreground (или обновляет тип/уведомление) строго по правилам Android 14/15/16+.
     */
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
            // Запасная попытка обновить текст уведомления, если сервис уже был в foreground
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

    private void startVisualizerInternal() {
        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO.");
            finishIfIdle();
            return;
        }

        try {
            Visualizer vis = new Visualizer(0);
            int[] range = Visualizer.getCaptureSizeRange();
            int captureSize = range.length >= 2 ? Math.min(1024, range[1]) : 512;
            vis.setCaptureSize(captureSize);
            vis.setScalingMode(Visualizer.SCALING_MODE_NORMALIZED);

            int maxRate = Visualizer.getMaxCaptureRate();
            int rateMilliHz = Math.min(maxRate, 28000);

            vis.setDataCaptureListener(
                new Visualizer.OnDataCaptureListener() {
                    @Override
                    public void onWaveFormDataCapture(Visualizer v, byte[] waveform, int samplingRate) {
                        // Используем только FFT
                    }

                    @Override
                    public void onFftDataCapture(Visualizer v, byte[] fft, int samplingRateMilliHz) {
                        if (fft == null || fft.length < 8) return;
                        double sampleRateHz = Math.max(8000.0, samplingRateMilliHz / 1000.0);
                        int binsCount = fft.length / 2;
                        double binHz = sampleRateHz / fft.length;

                        int bassStart = Math.max(1, (int) Math.floor(40.0 / binHz));
                        int bassEnd = Math.min(
                            binsCount - 1,
                            Math.max(bassStart + 1, (int) Math.ceil(160.0 / binHz))
                        );
                        int voiceStart = Math.min(binsCount - 1, Math.max(bassEnd + 1, (int) Math.floor(160.0 / binHz)));
                        int voiceEnd = Math.min(
                            binsCount - 1,
                            Math.max(voiceStart + 1, (int) Math.ceil(2500.0 / binHz))
                        );
                        int fullEnd = Math.min(
                            binsCount - 1,
                            Math.max(voiceEnd + 1, (int) Math.ceil(6000.0 / binHz))
                        );

                        double bassSum = 0.0;
                        double bassWeights = 0.0;
                        for (int k = bassStart; k <= bassEnd; k++) {
                            double mag = Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            double w = (k == bassStart) ? 1.35 : 1.0;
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

                        double fullSum = 0.0;
                        int fullCount = 0;
                        for (int k = bassStart; k <= fullEnd; k++) {
                            fullSum += Math.hypot(fft[2 * k], fft[2 * k + 1]) / 128.0;
                            fullCount++;
                        }
                        double fullNorm = fullCount > 0 ? fullSum / fullCount : bassNorm;

                        double bassEnergy = Math.min(1.0, Math.log1p(bassNorm * 3.4) / Math.log(4.4));
                        double voiceEnergy = Math.min(1.0, Math.log1p(voiceNorm * 3.6) / Math.log(4.6));
                        double broadband = Math.min(1.0, Math.log1p(fullNorm * 3.8) / Math.log(4.8));

                        ServiceCallbacks cb = callbacks;
                        if (cb != null) {
                            cb.onAudioFrame(bassEnergy, voiceEnergy, broadband, AUDIO_VISUALIZER);
                        }
                    }
                },
                rateMilliHz,
                false,
                true
            );

            vis.setEnabled(true);
            this.visualizer = vis;
        } catch (Exception e) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("Не удалось запустить Visualizer(0): " + e.getMessage());
            finishIfIdle();
        }
    }

    private void startMicrophoneInternal() {
        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO для микрофона.");
            finishIfIdle();
            return;
        }

        int minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        int bufBytes = Math.max(minBuf * 2, CHUNK_SAMPLES * 4);

        // Предпочитаем UNPROCESSED или VOICE_RECOGNITION (меньше агрессивного AGC/шумодава), резерв — MIC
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

        AudioRecord created = null;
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
                    created = candidate;
                    break;
                }
                candidate.release();
            } catch (Exception ignored) {
                // пробуем следующий источник
            }
        }

        if (created == null) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("Не удалось открыть микрофон (AudioRecord).");
            finishIfIdle();
            return;
        }

        try {
            audioRecord = created;
            pcmRunning.set(true);
            audioRecord.startRecording();

            captureThread = new Thread(
                () -> runPcmCaptureLoop(AUDIO_MICROPHONE, true),
                "GrisardMicCapture"
            );
            captureThread.setPriority(Thread.NORM_PRIORITY);
            captureThread.start();
        } catch (Exception e) {
            stopAudioInternal("Ошибка записи микрофона: " + e.getMessage());
            finishIfIdle();
        }
    }

    private void startPlaybackCaptureInternal(int resultCode, Intent resultData) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("AudioPlaybackCapture требует Android 10+.");
            finishIfIdle();
            return;
        }

        if (!hasRecordAudioPermission(this)) {
            currentAudioMode = AUDIO_NONE;
            notifyAudioStopped("Нет разрешения RECORD_AUDIO.");
            finishIfIdle();
            return;
        }

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(
                Context.MEDIA_PROJECTION_SERVICE
            );
            if (mpm == null) {
                currentAudioMode = AUDIO_NONE;
                notifyAudioStopped("MediaProjectionManager недоступен.");
                finishIfIdle();
                return;
            }

            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                currentAudioMode = AUDIO_NONE;
                notifyAudioStopped("Не удалось инициализировать MediaProjection.");
                finishIfIdle();
                return;
            }

            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopAudioInternal("Системный захват звука остановлен.");
                    finishIfIdle();
                }
            };
            mediaProjection.registerCallback(projectionCallback, new Handler(Looper.getMainLooper()));

            AudioPlaybackCaptureConfiguration config =
                new AudioPlaybackCaptureConfiguration.Builder(mediaProjection)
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

            audioRecord = new AudioRecord.Builder()
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufBytes)
                .setAudioPlaybackCaptureConfig(config)
                .build();

            if (audioRecord.getState() != AudioRecord.STATE_INITIALIZED) {
                stopAudioInternal("Не удалось инициализировать AudioRecord для захвата.");
                finishIfIdle();
                return;
            }

            pcmRunning.set(true);
            audioRecord.startRecording();

            captureThread = new Thread(
                () -> runPcmCaptureLoop(AUDIO_PLAYBACK_CAPTURE, false),
                "GrisardPlaybackCapture"
            );
            captureThread.setPriority(Thread.NORM_PRIORITY);
            captureThread.start();
        } catch (SecurityException se) {
            stopAudioInternal("Нет системного разрешения на захват аудио: " + se.getMessage());
            finishIfIdle();
        } catch (Exception e) {
            stopAudioInternal("Ошибка AudioPlaybackCapture: " + e.getMessage());
            finishIfIdle();
        }
    }

    /**
     * Общий PCM-16 цикл анализа на выделенном потоке (< 0.4% CPU):
     * — Считает суб-бас 40–160 Гц (бочка), голосовой диапазон 160–2500 Гц (речь/вокал/колонки) и общий RMS;
     * — Для микрофона применяет мягкую логарифмическую кривую чувствительности, чтобы уверенно ловить
     *   и спокойный разговор в комнате, и громкую музыку с колонок без клиппинга.
     */
    private void runPcmCaptureLoop(String tier, boolean isMicrophone) {
        final short[] pcm = new short[CHUNK_SAMPLES];
        final double[] bassCoeffs = buildGoertzelCoeffs(BASS_FREQS_HZ, SAMPLE_RATE);
        final double[] voiceCoeffs = buildGoertzelCoeffs(VOICE_FREQS_HZ, SAMPLE_RATE);

        long lastEmitMs = 0L;

        while (pcmRunning.get()) {
            AudioRecord rec = audioRecord;
            if (rec == null) break;

            int read = rec.read(pcm, 0, pcm.length, AudioRecord.READ_BLOCKING);
            if (read <= 0) continue;

            long nowMs = System.currentTimeMillis();
            if (nowMs - lastEmitMs < MIN_AUDIO_EMIT_MS) continue;
            lastEmitMs = nowMs;

            // Удаляем возможный DC-offset микрофона и вычисляем RMS
            double mean = 0.0;
            for (int i = 0; i < read; i++) {
                mean += pcm[i];
            }
            mean /= read;

            double sumSq = 0.0;
            for (int i = 0; i < read; i++) {
                double s = (pcm[i] - mean) / 32768.0;
                sumSq += s * s;
            }
            double rms = Math.sqrt(sumSq / read);

            double bassAvg = computeGoertzelBand(pcm, read, mean, bassCoeffs);
            double voiceAvg = computeGoertzelBand(pcm, read, mean, voiceCoeffs);

            double bassEnergy;
            double voiceEnergy;
            double broadband;

            if (isMicrophone) {
                // Повышенное усиление + мягкая лог-компрессия для голоса и колонок в комнате
                bassEnergy = Math.min(1.0, Math.log1p(bassAvg * 14.0) / Math.log(15.0));
                voiceEnergy = Math.min(1.0, Math.log1p(voiceAvg * 24.0) / Math.log(25.0));
                broadband = Math.min(1.0, Math.log1p(rms * 11.5) / Math.log(12.5));
            } else {
                bassEnergy = Math.min(1.0, Math.max(0.0, bassAvg * 2.8));
                voiceEnergy = Math.min(1.0, Math.max(0.0, voiceAvg * 3.2));
                broadband = Math.min(1.0, Math.max(0.0, rms * 2.4));
            }

            ServiceCallbacks cb = callbacks;
            if (cb != null) {
                cb.onAudioFrame(bassEnergy, voiceEnergy, broadband, tier);
            }
        }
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
                ServiceCallbacks cb = callbacks;
                if (cb != null) {
                    cb.onBackgroundTick(modeSnapshot, System.currentTimeMillis());
                }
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

        if (visualizer != null) {
            try {
                visualizer.setEnabled(false);
            } catch (Exception ignored) {
                // ignore
            }
            try {
                visualizer.release();
            } catch (Exception ignored) {
                // ignore
            }
            visualizer = null;
        }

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
            try {
                audioRecord.stop();
            } catch (Exception ignored) {
                // ignore
            }
            try {
                audioRecord.release();
            } catch (Exception ignored) {
                // ignore
            }
            audioRecord = null;
        }

        if (mediaProjection != null) {
            try {
                if (projectionCallback != null) {
                    mediaProjection.unregisterCallback(projectionCallback);
                }
                mediaProjection.stop();
            } catch (Exception ignored) {
                // ignore
            }
            projectionCallback = null;
            mediaProjection = null;
        }

        currentAudioMode = AUDIO_NONE;
        if (reason != null) {
            notifyAudioStopped(reason);
        }
    }

    private void finishIfIdle() {
        if (AUDIO_NONE.equals(currentAudioMode) && KEEP_NONE.equals(currentKeepAliveMode)) {
            stopEverythingAndSelf(false, null);
        } else {
            promoteOrUpdateForeground();
        }
    }

    private void stopEverythingAndSelf(boolean stoppedByUser, @Nullable String audioReason) {
        stopAudioInternal(audioReason);
        stopKeepAliveInternal();

        if (tickExecutor != null) {
            tickExecutor.shutdownNow();
            tickExecutor = null;
        }

        releaseWakeLock();
        serviceActive = false;
        foregroundPromoted = false;

        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
            // ignore
        }

        if (stoppedByUser) {
            ServiceCallbacks cb = callbacks;
            if (cb != null) {
                cb.onStoppedByUser();
            }
        }

        stopSelf();
    }

    private void notifyAudioStopped(@Nullable String reason) {
        ServiceCallbacks cb = callbacks;
        if (cb != null) {
            cb.onAudioStopped(reason);
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "GrisardLED::BackgroundAudioBle"
                    );
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) {
            // ignore
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
            // ignore
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Фоновая работа Grisard LED",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Синхронизация ленты с музыкой, микрофоном, динамикой и таймером в фоне");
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

        String title;
        String text;

        if (AUDIO_MICROPHONE.equals(currentAudioMode)) {
            title = "Grisard LED · Музыка (Микрофон)";
            text = "Реакция на голос и звук в фоне активна";
        } else if (AUDIO_PLAYBACK_CAPTURE.equals(currentAudioMode)) {
            title = "Grisard LED · Музыка (Захват)";
            text = "Синхронизация со звуком устройства в фоне";
        } else if (AUDIO_VISUALIZER.equals(currentAudioMode)) {
            title = "Grisard LED · Музыка (Устройство)";
            text = "Синхронизация со звуком телефона в фоне";
        } else if (KEEP_DYNAMIC.equals(currentKeepAliveMode)) {
            title = "Grisard LED · Динамика активна";
            text = currentKeepAliveLabel != null ? currentKeepAliveLabel : "Плавный перелив цветов в фоне";
        } else if (KEEP_SLEEP.equals(currentKeepAliveMode)) {
            title = "Grisard LED · Засыпание";
            text = "Мягкий закат и выключение ленты в фоне";
        } else if (KEEP_SUNRISE.equals(currentKeepAliveMode)) {
            title = "Grisard LED · Рассвет";
            text = "Плавное разгорание ленты в фоне";
        } else if (KEEP_TIMER.equals(currentKeepAliveMode)) {
            title = "Grisard LED · Таймер погашения";
            text = currentKeepAliveLabel != null ? currentKeepAliveLabel : "Обратный отсчёт выключения активен";
        } else {
            title = "Grisard LED";
            text = "Фоновое управление лентой активно";
        }

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_media_play)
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
        super.onDestroy();
    }
}
