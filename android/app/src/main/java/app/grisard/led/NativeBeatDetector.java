package app.grisard.led;

/**
 * Автономный нативный двухконтурный DSP-детектор бита и «Вайба» трека (полный 1:1 порт beatDetector.ts v1.9.0):
 * работает напрямую внутри LedBackgroundService даже при замороженном/выгруженном WebView.
 * — Контур 1 (Макро-громкость / Вайб): сравнивает macroRms (0.4–0.9 с) с долгоживущим trackLoudPeak (спад 40 с +
 *   абсолютный порог 0.62) -> на тихих куплетах огни мягкие (<55%), на громких дропах раскрываются до 100%;
 * — Контур 2 (Positive Spectral Flux Onset): ловит самый передний фронт удара бочки (<25 мс)
 *   с Rolling Peak (4.8 с) + Valley (3.2 с) и 0 привыкания на плотном басе.
 */
public final class NativeBeatDetector {

    public static final class Output {
        public final double level;
        public final double bassEnergy;
        public final double threshold;
        public final double envelope;
        public final double vibeEnergy;
        public final double vibeFactor;
        public final boolean isBeat;

        public Output(
            double level,
            double bassEnergy,
            double threshold,
            double envelope,
            double vibeEnergy,
            double vibeFactor,
            boolean isBeat
        ) {
            this.level = level;
            this.bassEnergy = bassEnergy;
            this.threshold = threshold;
            this.envelope = envelope;
            this.vibeEnergy = vibeEnergy;
            this.vibeFactor = vibeFactor;
            this.isBeat = isBeat;
        }
    }

    private static final double PAUSE_SILENCE_EPS = 0.04;
    private static final double PAUSE_RESET_MS = 1500.0;
    private static final double TRACK_END_RESET_MS = 5000.0;
    private static final double PEAK_DECAY_MS = 4800.0;
    private static final double VALLEY_RISE_MS = 3200.0;
    private static final double TRACK_PEAK_DECAY_MS = 40000.0;
    private static final double MIN_LOUD_REFERENCE = 0.62;
    private static final double MACRO_RMS_ATTACK_MS = 420.0;
    private static final double MACRO_RMS_RELEASE_MS = 880.0;
    private static final double FLUX_BG_WINDOW_MS = 650.0;
    private static final double BG_WINDOW_MS = 1200.0;

    private volatile int sensitivity = 62;
    private volatile int punch = 60;
    private volatile int cooldownMs = 145;
    private volatile int vibeDepth = 70;
    private volatile String focus = "balance";

    private boolean initialized = false;
    private double rollingPeak = 0.35;
    private double rollingValley = 0.08;
    private double backgroundNorm = 0.25;
    private double fluxBg = 0.04;
    private double prevNorm = 0.25;
    private double prevRaw = 0.0;
    private double smoothedLevel = 0.0;
    private double macroRms = 0.20;
    private double trackLoudPeak = MIN_LOUD_REFERENCE;
    private double envelope = 0.0;
    private double silenceAccumMs = 0.0;
    private long lastBeatAtMs = Long.MIN_VALUE / 2;
    private long lastFrameAtMs = -1L;

    public synchronized void reset() {
        initialized = false;
        rollingPeak = 0.35;
        rollingValley = 0.08;
        backgroundNorm = 0.25;
        fluxBg = 0.04;
        prevNorm = 0.25;
        prevRaw = 0.0;
        smoothedLevel = 0.0;
        macroRms = 0.20;
        trackLoudPeak = MIN_LOUD_REFERENCE;
        envelope = 0.0;
        silenceAccumMs = 0.0;
        lastBeatAtMs = Long.MIN_VALUE / 2;
        lastFrameAtMs = -1L;
    }

    public void setParams(int sensitivity, String focus, int punch, int cooldownMs) {
        setParams(sensitivity, focus, punch, cooldownMs, this.vibeDepth);
    }

    public void setParams(int sensitivity, String focus, int punch, int cooldownMs, int vibeDepth) {
        this.sensitivity = Math.max(1, Math.min(100, sensitivity));
        if (focus != null && !focus.isEmpty()) this.focus = focus;
        this.punch = Math.max(0, Math.min(100, punch));
        this.cooldownMs = Math.max(85, Math.min(260, cooldownMs));
        this.vibeDepth = Math.max(0, Math.min(100, vibeDepth));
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

    public int getVibeDepth() {
        return vibeDepth;
    }

    public String getFocus() {
        return focus;
    }

    private static double clampUnit(double v) {
        if (!Double.isFinite(v)) return 0.0;
        return Math.max(0.0, Math.min(1.0, v));
    }

    private double computeVibeEnergy() {
        double ref = Math.max(MIN_LOUD_REFERENCE, trackLoudPeak);
        return clampUnit(macroRms / ref);
    }

    private double computeVibeFactor(double vibeEnergy) {
        double vibeCurve = 0.18 + 0.82 * Math.pow(vibeEnergy, 1.35);
        double vd = vibeDepth / 100.0;
        return Math.max(0.18, Math.min(1.0, 1.0 - vd * (1.0 - vibeCurve)));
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

        double loudSample = Math.max(broadband, energy * 0.88);

        if (!initialized) {
            initialized = true;
            rollingPeak = Math.max(0.24, energy);
            rollingValley = energy;
            backgroundNorm = 0.25;
            fluxBg = 0.04;
            prevNorm = 0.25;
            prevRaw = energy;
            smoothedLevel = loudSample;
            macroRms = loudSample;
            trackLoudPeak = Math.max(MIN_LOUD_REFERENCE, loudSample);
            lastFrameAtMs = nowMs;
            double ve = computeVibeEnergy();
            return new Output(smoothedLevel, energy, 0.45, 0.0, ve, computeVibeFactor(ve), false);
        }

        double rawDt = lastFrameAtMs < 0 ? 22.0 : (double) (nowMs - lastFrameAtMs);
        double dt = Math.max(4.0, Math.min(100.0, rawDt));
        lastFrameAtMs = nowMs;

        if (energy < PAUSE_SILENCE_EPS && broadband < PAUSE_SILENCE_EPS * 1.25) {
            silenceAccumMs += dt;
            if (silenceAccumMs >= PAUSE_RESET_MS) {
                double relaxAlpha = 1.0 - Math.exp(-dt / 450.0);
                rollingPeak += (0.24 - rollingPeak) * relaxAlpha;
                rollingValley += (energy - rollingValley) * relaxAlpha;
                backgroundNorm += (0.15 - backgroundNorm) * relaxAlpha;
                fluxBg += (0.025 - fluxBg) * relaxAlpha;
            }
            if (silenceAccumMs >= TRACK_END_RESET_MS) {
                double trackRelax = 1.0 - Math.exp(-dt / 1200.0);
                trackLoudPeak += (MIN_LOUD_REFERENCE - trackLoudPeak) * trackRelax;
            }
        } else {
            silenceAccumMs = 0.0;
        }

        // Контур 1: Макро-громкость / Вайб
        double macroTau = loudSample > macroRms ? MACRO_RMS_ATTACK_MS : MACRO_RMS_RELEASE_MS;
        macroRms += (loudSample - macroRms) * (1.0 - Math.exp(-dt / macroTau));

        if (loudSample > trackLoudPeak) {
            trackLoudPeak += (loudSample - trackLoudPeak) * (1.0 - Math.exp(-dt / 140.0));
        } else {
            trackLoudPeak = Math.max(MIN_LOUD_REFERENCE, trackLoudPeak * Math.exp(-dt / TRACK_PEAK_DECAY_MS));
        }

        double vibeEnergy = computeVibeEnergy();
        double vibeFactor = computeVibeFactor(vibeEnergy);

        // Короткая авто-нормировка (0 привыкания)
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

        // Контур 2: Positive Spectral Flux Onset (ловит самый передний фронт удара бочки!)
        double sensNorm = (sensitivity - 1.0) / 99.0;
        double multiplier = 1.62 - sensNorm * 0.44;
        double minNormFloor = 0.36 - sensNorm * 0.16;
        double minNormDelta = 0.12 - sensNorm * 0.065;
        double minRawFlux = 0.020 - sensNorm * 0.012;
        double minAbsEnergy = 0.095 - sensNorm * 0.052;

        double normThreshold = Math.min(0.86, Math.max(minNormFloor, backgroundNorm * multiplier));
        double posNormFlux = Math.max(0.0, normEnergy - prevNorm);
        double posRawFlux = Math.max(0.0, energy - prevRaw);
        prevNorm = normEnergy;
        prevRaw = energy;

        double fluxMult = 2.3 - sensNorm * 0.55;
        double minFluxFloor = 0.068 - sensNorm * 0.036;
        double fluxThreshold = Math.max(minFluxFloor, fluxBg * fluxMult);

        boolean cooldownPassed = (nowMs - lastBeatAtMs) >= cooldownMs;
        boolean fluxOnset = posNormFlux >= fluxThreshold && normEnergy > backgroundNorm + minNormDelta * 0.62;
        boolean energyOnset =
            posNormFlux >= minRawFlux * 1.05 &&
            normEnergy > normThreshold &&
            (normEnergy - backgroundNorm) >= minNormDelta;

        boolean isBeat = cooldownPassed && energy >= minAbsEnergy && posRawFlux >= minRawFlux && (fluxOnset || energyOnset);

        double baseDecayMs = Math.max(95.0, 400.0 - (punch / 100.0) * 305.0);
        double effectiveDecayMs = baseDecayMs * (1.0 + (1.0 - vibeFactor) * 0.65);

        if (isBeat) {
            lastBeatAtMs = nowMs;
            double fluxStrength = Math.min(0.28, posNormFlux * 0.55);
            double punchBoost = Math.min(1.0, 0.78 + Math.max(0.0, normEnergy - normThreshold) * 0.9 + fluxStrength);
            envelope = Math.max(envelope, punchBoost);
        } else {
            envelope *= Math.exp(-dt / effectiveDecayMs);
            if (envelope < 0.008) envelope = 0.0;
        }

        double bgWin = isBeat ? BG_WINDOW_MS * 1.55 : BG_WINDOW_MS;
        backgroundNorm += (normEnergy - backgroundNorm) * (1.0 - Math.exp(-dt / bgWin));

        double fluxWin = isBeat ? FLUX_BG_WINDOW_MS * 1.7 : FLUX_BG_WINDOW_MS;
        fluxBg += (posNormFlux - fluxBg) * (1.0 - Math.exp(-dt / fluxWin));

        smoothedLevel += (loudSample - smoothedLevel) * (1.0 - Math.exp(-dt / 90.0));

        if (!Double.isFinite(rollingPeak)) rollingPeak = 0.35;
        if (!Double.isFinite(rollingValley)) rollingValley = 0.08;
        if (!Double.isFinite(backgroundNorm)) backgroundNorm = 0.25;
        if (!Double.isFinite(fluxBg)) fluxBg = 0.04;
        if (!Double.isFinite(macroRms)) macroRms = 0.20;
        if (!Double.isFinite(trackLoudPeak)) trackLoudPeak = MIN_LOUD_REFERENCE;
        if (!Double.isFinite(smoothedLevel)) smoothedLevel = 0.0;
        if (!Double.isFinite(envelope)) envelope = 0.0;

        return new Output(
            clampUnit(smoothedLevel),
            energy,
            clampUnit(normThreshold),
            clampUnit(envelope),
            vibeEnergy,
            vibeFactor,
            isBeat
        );
    }
}
