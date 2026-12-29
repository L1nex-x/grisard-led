package app.grisard.led;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.audiofx.Visualizer;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import androidx.activity.result.ActivityResult;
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
 * Нативный Capacitor-плагин захвата внутреннего аудио Android:
 * 1) Основной путь (без системного диалога записи экрана): Visualizer(0) на глобальном миксе;
 * 2) Усиленный путь (Android 10+): AudioPlaybackCapture через MediaProjection + AudioCaptureService.
 * Расчёт энергии суб-баса (40–160 Гц) и широкополосного уровня идёт в Java (~25–29 Гц),
 * в WebView уходит только лёгкий JSON-фрейм (0 перегрузки моста и батареи).
 */
@CapacitorPlugin(
    name = "SystemAudio",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class SystemAudioPlugin extends Plugin {

    private static final long SILENCE_THRESHOLD_MS = 3200L;
    private static final double SILENCE_EPS = 0.012;

    private Visualizer visualizer;
    private String activeTier = "none";
    private long silentSinceMs = 0L;
    private boolean silenceNotified = false;
    private PluginCall pendingProjectionCall;

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject res = new JSObject();
        res.put("visualizerSupported", true);
        res.put("playbackCaptureSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        res.put("apiLevel", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    /**
     * Запускает захват глобального выходного микса (sessionId = 0) через Visualizer.
     * Не требует окна записи экрана; просит только RECORD_AUDIO.
     */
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
        stopAllInternal();

        try {
            Visualizer vis = new Visualizer(0);
            int[] range = Visualizer.getCaptureSizeRange();
            int captureSize = range.length >= 2 ? Math.min(1024, range[1]) : 512;
            vis.setCaptureSize(captureSize);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                vis.setScalingMode(Visualizer.SCALING_MODE_NORMALIZED);
            }

            int maxRate = Visualizer.getMaxCaptureRate();
            int rateMilliHz = Math.min(maxRate, 28000); // ~28 Гц

            vis.setDataCaptureListener(
                new Visualizer.OnDataCaptureListener() {
                    @Override
                    public void onWaveFormDataCapture(
                        Visualizer v,
                        byte[] waveform,
                        int samplingRate
                    ) {
                        // Используем только FFT-канал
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
                        int fullEnd = Math.min(
                            binsCount - 1,
                            Math.max(bassEnd + 2, (int) Math.ceil(6000.0 / binHz))
                        );

                        double bassSum = 0.0;
                        double bassWeights = 0.0;
                        for (int k = bassStart; k <= bassEnd; k++) {
                            double re = fft[2 * k];
                            double im = fft[2 * k + 1];
                            double mag = Math.hypot(re, im) / 128.0;
                            double w = (k == bassStart) ? 1.35 : 1.0;
                            bassSum += mag * w;
                            bassWeights += w;
                        }
                        double bassNorm = bassWeights > 0 ? bassSum / bassWeights : 0.0;

                        double fullSum = 0.0;
                        int fullCount = 0;
                        for (int k = bassStart; k <= fullEnd; k++) {
                            double re = fft[2 * k];
                            double im = fft[2 * k + 1];
                            fullSum += Math.hypot(re, im) / 128.0;
                            fullCount++;
                        }
                        double fullNorm = fullCount > 0 ? fullSum / fullCount : bassNorm;

                        // Мягкая логарифмическая компрессия для стабильной шкалы 0..1
                        double bassEnergy = Math.min(1.0, Math.log1p(bassNorm * 3.4) / Math.log(4.4));
                        double broadband = Math.min(1.0, Math.log1p(fullNorm * 3.8) / Math.log(4.8));

                        emitAudioFrame(bassEnergy, broadband, "visualizer");
                    }
                },
                rateMilliHz,
                false,
                true
            );

            vis.setEnabled(true);
            this.visualizer = vis;
            this.activeTier = "visualizer";
            this.silentSinceMs = System.currentTimeMillis();
            this.silenceNotified = false;

            JSObject out = new JSObject();
            out.put("started", true);
            out.put("tier", "visualizer");
            out.put("captureSize", captureSize);
            call.resolve(out);
        } catch (Exception e) {
            stopAllInternal();
            call.reject(
                "Не удалось запустить Visualizer(0): " + e.getMessage(),
                "VISUALIZER_FAILED"
            );
        }
    }

    /**
     * Усиленный путь для Android 10+: AudioPlaybackCapture через MediaProjection + Foreground Service.
     */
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
        stopAllInternal();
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

        AudioCaptureService.setFrameConsumer(
            new AudioCaptureService.FrameConsumer() {
                @Override
                public void onFrame(double bassEnergy, double broadband) {
                    emitAudioFrame(bassEnergy, broadband, "playbackCapture");
                }

                @Override
                public void onStopped(String reason) {
                    activeTier = "none";
                    JSObject ev = new JSObject();
                    ev.put("running", false);
                    ev.put("reason", reason != null ? reason : "stopped");
                    notifyListeners("audioState", ev);
                }
            }
        );

        Context ctx = getContext();
        Intent svcIntent = new Intent(ctx, AudioCaptureService.class);
        svcIntent.setAction(AudioCaptureService.ACTION_START);
        svcIntent.putExtra(AudioCaptureService.EXTRA_RESULT_CODE, result.getResultCode());
        svcIntent.putExtra(AudioCaptureService.EXTRA_RESULT_DATA, result.getData());

        this.activeTier = "playbackCapture";
        this.silentSinceMs = System.currentTimeMillis();
        this.silenceNotified = false;
        ContextCompat.startForegroundService(ctx, svcIntent);

        if (targetCall != null) {
            JSObject out = new JSObject();
            out.put("started", true);
            out.put("tier", "playbackCapture");
            targetCall.resolve(out);
        }
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        stopAllInternal();
        JSObject out = new JSObject();
        out.put("stopped", true);
        call.resolve(out);
    }

    private void emitAudioFrame(double bassEnergy, double broadband, String tier) {
        long now = System.currentTimeMillis();
        boolean isQuiet = bassEnergy < SILENCE_EPS && broadband < SILENCE_EPS;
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
        payload.put("broadband", Math.max(0.0, Math.min(1.0, broadband)));
        payload.put("tier", tier);
        payload.put("silent", silentWarning || (isQuiet && silenceNotified));
        payload.put("timestamp", now);
        notifyListeners("audioFrame", payload);
    }

    private void stopAllInternal() {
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

        AudioCaptureService.setFrameConsumer(null);
        try {
            Context ctx = getContext();
            if (ctx != null) {
                Intent stopIntent = new Intent(ctx, AudioCaptureService.class);
                stopIntent.setAction(AudioCaptureService.ACTION_STOP);
                ctx.stopService(stopIntent);
            }
        } catch (Exception ignored) {
            // ignore
        }

        activeTier = "none";
        silentSinceMs = 0L;
        silenceNotified = false;
    }

    @Override
    protected void handleOnDestroy() {
        stopAllInternal();
        super.handleOnDestroy();
    }
}
