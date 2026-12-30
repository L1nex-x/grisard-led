package app.grisard.led;

/**
 * Автономный нативный DSP-детектор бита (полный порт beatDetector.ts v1.5.0 в Java):
 * работает напрямую внутри LedBackgroundService даже при замороженном/выгруженном WebView.
 * — Rolling Peak (4.8 с) + Rolling Valley (3.2 с) исключают «привыкание» на плотном басе;
 * — 4 частотных акцента: beat (35–140 Гц), balance, voice (180–2600 Гц), spectrum (до 8000 Гц);
 * — Плавный сброс после пауз > 1.5 с, защита от NaN и скачков dt.
 */
public final class NativeBeatDetector {

    public static final class Output {
        public final double level;
        public final double bassEnergy;
        public final double threshold;
        public final double envelope;
        public final boolean isBeat;

        public Output(double level, double bassEnergy, double threshold, double envelope, boolean isBeat) {
            this.level = level;
            this.bassEnergy = bassEnergy;
            this.threshold = threshold;
            this.envelope = envelope;
            this.isBeat = isBeat;
        }
    }

    private static final double PAUSE_SILENCE_EPS = 0.04;
    private static final double PAUSE_RESET_MS = 1500.0;
    private static final double PEAK_DECAY_MS = 4800.0;
    private static final double VALLEY_RISE_MS = 3200.0;
    private static final double BG_WINDOW_MS = 1200.0;

    private volatile int sensitivity = 62;
    private volatile int punch = 60;
    private volatile int cooldownMs = 145;
    private volatile String focus = "balance";

    private boolean initialized = false;
    private double rollingPeak = 0.35;
    private double rollingValley = 0.08;
    private double backgroundNorm = 0.25;
    private double prevNorm = 0.25;
    private double prevRaw = 0.0;
    private double smoothedLevel = 0.0;
    private double envelope = 0.0;
    private double silenceAccumMs = 0.0;
    private long lastBeatAtMs = Long.MIN_VALUE / 2;
    private long lastFrameAtMs = -1L;

    public synchronized void reset() {
        initialized = false;
        rollingPeak = 0.35;
        rollingValley = 0.08;
        backgroundNorm = 0.25;
        prevNorm = 0.25;
        prevRaw = 0.0;
        smoothedLevel = 0.0;
        envelope = 0.0;
        silenceAccumMs = 0.0;
        lastBeatAtMs = Long.MIN_VALUE / 2;
        lastFrameAtMs = -1L;
    }

    public void setParams(int sensitivity, String focus, int punch, int cooldownMs) {
        this.sensitivity = Math.max(1, Math.min(100, sensitivity));
        if (focus != null && !focus.isEmpty()) this.focus = focus;
        this.punch = Math.max(0, Math.min(100, punch));
        this.cooldownMs = Math.max(85, Math.min(260, cooldownMs));
    }

    public int getSensitivity() {
        return sensitivity;
    }

    public int getPunch() {
        return punch;
    }

    public int getCooldownMs() {
        return cooldownMs;
    }

    public String getFocus() {
        return focus;
    }

    private static double clampUnit(double v) {
        if (!Double.isFinite(v)) return 0.0;
        return Math.max(0.0, Math.min(1.0, v));
    }

    public synchronized Output processBands(
        double bassRaw,
        double voiceRaw,
        double highRaw,
        double broadRaw,
        boolean isNativeMic,
        long nowMs
    ) {
        double bass = clampUnit(bassRaw);
        double voice = clampUnit(voiceRaw);
        double high = clampUnit(highRaw);
        double broad = clampUnit(broadRaw);

        double energy;
        double broadband;
        String activeFocus = this.focus;

        if ("beat".equals(activeFocus)) {
            double isolated = Math.max(0.0, bass - voice * 0.16 - high * 0.08);
            energy = clampUnit(isolated);
            broadband = clampUnit(Math.max(isolated, broad * 0.72));
        } else if ("voice".equals(activeFocus)) {
            energy = clampUnit(voice * 0.98 + bass * 0.14);
            broadband = clampUnit(Math.max(voice * 0.96, broad * 0.75));
        } else if ("spectrum".equals(activeFocus)) {
            energy = clampUnit(Math.max(bass * 0.94, Math.max(voice * 0.84, high * 0.92)));
            broadband = clampUnit(Math.max(broad, energy * 0.9));
        } else {
            if (isNativeMic) {
                energy = clampUnit(Math.max(bass, voice * 0.92));
                broadband = clampUnit(Math.max(broad, voice * 0.95));
            } else {
                energy = clampUnit(Math.max(bass, bass * 0.74 + voice * 0.34));
                broadband = clampUnit(Math.max(broad, Math.max(voice * 0.58, high * 0.42)));
            }
        }

        if (!initialized) {
            initialized = true;
            rollingPeak = Math.max(0.24, energy);
            rollingValley = energy;
            backgroundNorm = 0.25;
            prevNorm = 0.25;
            prevRaw = energy;
            smoothedLevel = Math.max(broadband, energy * 0.85);
            lastFrameAtMs = nowMs;
            return new Output(smoothedLevel, energy, 0.45, 0.0, false);
        }

        double rawDt = lastFrameAtMs < 0 ? 34.0 : (double) (nowMs - lastFrameAtMs);
        double dt = Math.max(4.0, Math.min(100.0, rawDt));
        lastFrameAtMs = nowMs;

        if (energy < PAUSE_SILENCE_EPS && broadband < PAUSE_SILENCE_EPS * 1.25) {
            silenceAccumMs += dt;
            if (silenceAccumMs >= PAUSE_RESET_MS) {
                double relaxAlpha = 1.0 - Math.exp(-dt / 450.0);
                rollingPeak += (0.24 - rollingPeak) * relaxAlpha;
                rollingValley += (energy - rollingValley) * relaxAlpha;
                backgroundNorm += (0.15 - backgroundNorm) * relaxAlpha;
            }
        } else {
            silenceAccumMs = 0.0;
        }

        if (energy > rollingPeak) {
            rollingPeak += (energy - rollingPeak) * (1.0 - Math.exp(-dt / 95.0));
        } else {
            rollingPeak = Math.max(0.20, rollingPeak * Math.exp(-dt / PEAK_DECAY_MS));
        }

        if (energy < rollingValley) {
            rollingValley += (energy - rollingValley) * (1.0 - Math.exp(-dt / 180.0));
        } else {
            rollingValley += (energy - rollingValley) * (1.0 - Math.exp(-dt / VALLEY_RISE_MS));
        }

        if (rollingValley > rollingPeak) rollingValley = rollingPeak;

        double span = Math.max(0.16, rollingPeak - rollingValley * 0.88);
        double normEnergy = clampUnit((energy - rollingValley * 0.65) / span);

        double sensNorm = (sensitivity - 1.0) / 99.0;
        double multiplier = 1.62 - sensNorm * 0.44;
        double minNormFloor = 0.36 - sensNorm * 0.16;
        double minNormDelta = 0.12 - sensNorm * 0.065;
        double minRawFlux = 0.022 - sensNorm * 0.013;
        double minAbsEnergy = 0.10 - sensNorm * 0.055;

        double normThreshold = Math.min(0.86, Math.max(minNormFloor, backgroundNorm * multiplier));
        double normFlux = normEnergy - prevNorm;
        double rawFlux = energy - prevRaw;
        prevNorm = normEnergy;
        prevRaw = energy;

        boolean cooldownPassed = (nowMs - lastBeatAtMs) >= cooldownMs;
        boolean isBeat =
            cooldownPassed &&
            energy >= minAbsEnergy &&
            rawFlux >= minRawFlux &&
            normFlux >= minRawFlux * 1.1 &&
            normEnergy > normThreshold &&
            (normEnergy - backgroundNorm) >= minNormDelta;

        double decayMs = Math.max(95.0, 400.0 - (punch / 100.0) * 305.0);
        if (isBeat) {
            lastBeatAtMs = nowMs;
            double punchBoost = Math.min(1.0, 0.8 + (normEnergy - normThreshold) * 1.1);
            envelope = Math.max(envelope, punchBoost);
        } else {
            envelope *= Math.exp(-dt / decayMs);
            if (envelope < 0.008) envelope = 0.0;
        }

        double bgWin = isBeat ? BG_WINDOW_MS * 1.55 : BG_WINDOW_MS;
        backgroundNorm += (normEnergy - backgroundNorm) * (1.0 - Math.exp(-dt / bgWin));

        double targetLevel = Math.max(broadband, energy * 0.85);
        smoothedLevel += (targetLevel - smoothedLevel) * (1.0 - Math.exp(-dt / 90.0));

        if (!Double.isFinite(rollingPeak)) rollingPeak = 0.35;
        if (!Double.isFinite(rollingValley)) rollingValley = 0.08;
        if (!Double.isFinite(backgroundNorm)) backgroundNorm = 0.25;
        if (!Double.isFinite(smoothedLevel)) smoothedLevel = 0.0;
        if (!Double.isFinite(envelope)) envelope = 0.0;

        return new Output(
            clampUnit(smoothedLevel),
            energy,
            clampUnit(normThreshold),
            clampUnit(envelope),
            isBeat
        );
    }
}
