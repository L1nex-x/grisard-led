package app.grisard.led;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Foreground Service (foregroundServiceType="mediaProjection") для захвата внутреннего звука
 * Android 10+ через AudioPlaybackCapture без крашей на Android 14/15/16 (targetSdk 35+).
 * Строго вызывает startForeground(..., FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) ДО getMediaProjection().
 */
public class AudioCaptureService extends Service {

    public static final String ACTION_START = "app.grisard.led.action.START_AUDIO_CAPTURE";
    public static final String ACTION_STOP = "app.grisard.led.action.STOP_AUDIO_CAPTURE";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";

    private static final String CHANNEL_ID = "grisard_audio_capture";
    private static final int NOTIFICATION_ID = 4110;
    private static final int SAMPLE_RATE = 44100;
    private static final int CHUNK_SAMPLES = 1024;
    private static final long MIN_EMIT_INTERVAL_MS = 34L; // ~29 Гц

    public interface FrameConsumer {
        void onFrame(double bassEnergy, double broadband);
        void onStopped(@Nullable String reason);
    }

    private static volatile FrameConsumer activeConsumer;

    public static void setFrameConsumer(@Nullable FrameConsumer consumer) {
        activeConsumer = consumer;
    }

    private final AtomicBoolean running = new AtomicBoolean(false);
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord audioRecord;
    private Thread captureThread;

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopCaptureInternal(null);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(intent.getAction())) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                notifyStopped("AudioPlaybackCapture требует Android 10+");
                stopSelf();
                return START_NOT_STICKY;
            }

            ensureChannel();
            Notification notification = buildNotification();
            int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                : 0;

            try {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType);
            } catch (Exception e) {
                notifyStopped("Не удалось запустить сервис захвата: " + e.getMessage());
                stopSelf();
                return START_NOT_STICKY;
            }

            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            Intent resultData = getParcelableIntent(intent, EXTRA_RESULT_DATA);
            if (resultCode != Activity.RESULT_OK || resultData == null) {
                notifyStopped("Захват звука устройства отменён пользователем.");
                stopCaptureInternal(null);
                stopSelf();
                return START_NOT_STICKY;
            }

            startPlaybackCapture(resultCode, resultData);
        }

        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    @Nullable
    private static Intent getParcelableIntent(Intent src, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return src.getParcelableExtra(key, Intent.class);
        }
        return src.getParcelableExtra(key);
    }

    private void startPlaybackCapture(int resultCode, Intent resultData) {
        // Освобождаем прошлые аудио-ресурсы, НЕ снимая уже запущенный Foreground Service!
        releaseAudioResources();

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            notifyStopped("AudioPlaybackCapture недоступен на этой версии Android.");
            stopSelf();
            return;
        }

        if (
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notifyStopped("Нет разрешения RECORD_AUDIO.");
            stopSelf();
            return;
        }

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(
                Context.MEDIA_PROJECTION_SERVICE
            );
            if (mpm == null) {
                notifyStopped("MediaProjectionManager недоступен.");
                stopSelf();
                return;
            }

            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                notifyStopped("Не удалось инициализировать MediaProjection.");
                stopSelf();
                return;
            }

            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopCaptureInternal("Системный захват звука остановлен.");
                    stopSelf();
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
                notifyStopped("Не удалось инициализировать AudioRecord.");
                stopCaptureInternal(null);
                stopSelf();
                return;
            }

            running.set(true);
            audioRecord.startRecording();

            captureThread = new Thread(this::captureLoop, "GrisardAudioCapture");
            captureThread.setPriority(Thread.NORM_PRIORITY);
            captureThread.start();
        } catch (SecurityException se) {
            notifyStopped("Нет системного разрешения на захват аудио: " + se.getMessage());
            stopCaptureInternal(null);
            stopSelf();
        } catch (Exception e) {
            notifyStopped("Ошибка AudioPlaybackCapture: " + e.getMessage());
            stopCaptureInternal(null);
            stopSelf();
        }
    }

    /**
     * Читает PCM-16 моно-чанки и вычисляет энергию суб-баса (40–160 Гц через фильтры Гёрцеля
     * на 55, 85, 120, 155 Гц) и широкополосный RMS — сверхмалая нагрузка на CPU (< 0.3%).
     */
    private void captureLoop() {
        final short[] pcm = new short[CHUNK_SAMPLES];
        final double[] targetFreqs = new double[] { 55.0, 85.0, 120.0, 155.0 };
        final double[] coeffs = new double[targetFreqs.length];
        for (int i = 0; i < targetFreqs.length; i++) {
            double omega = (2.0 * Math.PI * targetFreqs[i]) / SAMPLE_RATE;
            coeffs[i] = 2.0 * Math.cos(omega);
        }

        long lastEmitMs = 0L;

        while (running.get()) {
            AudioRecord rec = audioRecord;
            if (rec == null) break;

            int read = rec.read(pcm, 0, pcm.length, AudioRecord.READ_BLOCKING);
            if (read <= 0) continue;

            long nowMs = System.currentTimeMillis();
            if (nowMs - lastEmitMs < MIN_EMIT_INTERVAL_MS) continue;
            lastEmitMs = nowMs;

            double sumSq = 0.0;
            for (int i = 0; i < read; i++) {
                double s = pcm[i] / 32768.0;
                sumSq += s * s;
            }
            double rms = Math.sqrt(sumSq / read);

            // Четыре опорные частоты внутри полосы 40–160 Гц (бочка и суб-бас)
            double bassAcc = 0.0;
            for (int f = 0; f < coeffs.length; f++) {
                double coeff = coeffs[f];
                double sPrev = 0.0;
                double sPrev2 = 0.0;
                for (int i = 0; i < read; i++) {
                    double sample = pcm[i] / 32768.0;
                    double s = sample + coeff * sPrev - sPrev2;
                    sPrev2 = sPrev;
                    sPrev = s;
                }
                double power = sPrev2 * sPrev2 + sPrev * sPrev - coeff * sPrev * sPrev2;
                double mag = Math.sqrt(Math.max(0.0, power)) / (read * 0.5);
                bassAcc += mag;
            }

            double bassAvg = bassAcc / coeffs.length;
            double bassEnergy = Math.min(1.0, Math.max(0.0, bassAvg * 2.8));
            double broadband = Math.min(1.0, Math.max(0.0, rms * 2.4));

            FrameConsumer consumer = activeConsumer;
            if (consumer != null) {
                consumer.onFrame(bassEnergy, broadband);
            }
        }
    }

    private void releaseAudioResources() {
        running.set(false);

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
    }

    private void stopCaptureInternal(@Nullable String reason) {
        releaseAudioResources();

        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
            // ignore
        }

        if (reason != null) {
            notifyStopped(reason);
        }
    }

    private void notifyStopped(@Nullable String reason) {
        FrameConsumer consumer = activeConsumer;
        if (consumer != null) {
            consumer.onStopped(reason);
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Музыкальный режим LED",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Активный анализ звука устройства для управления RGB-лентой");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Grisard LED — Музыка")
            .setContentText("Синхронизация ленты со звуком устройства")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    @Override
    public void onDestroy() {
        stopCaptureInternal(null);
        super.onDestroy();
    }
}
