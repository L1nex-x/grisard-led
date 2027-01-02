import { combineBandsForFocus } from './systemAudio';
import type { BeatDetectorOutput, MusicFrequencyFocus } from './types';

export interface BeatDetectorConfig {
  /** Частота дискретизации AudioContext (обычно 44100 или 48000 Гц) */
  sampleRate?: number;
  /** Размер БПФ AnalyserNode (512 по умолчанию) */
  fftSize?: number;
  /** Минимальная пауза между ударами, мс (85–260 мс, по умолчанию 145) */
  cooldownMs?: number;
  /** Окно скользящего среднего фона, мс (~1200 мс) */
  backgroundWindowMs?: number;
  /** Резкость удара (0..100): задаёт скорость спада огибающей (400..95 мс) */
  punch?: number;
  /** Вайб громкости (0..100%, по умолчанию 70): контраст между тихим куплетом и дропом */
  vibeDepth?: number;
  /** Частотный акцент для processSpectrum */
  focus?: MusicFrequencyFocus;
}

const PAUSE_SILENCE_EPS = 0.04;
const PAUSE_RESET_MS = 1500;
const TRACK_END_RESET_MS = 5000;
const PEAK_DECAY_MS = 4800;
const VALLEY_RISE_MS = 3200;
const TRACK_PEAK_DECAY_MS = 40_000;
const MIN_LOUD_REFERENCE = 0.62;
const MACRO_RMS_ATTACK_MS = 420;
const MACRO_RMS_RELEASE_MS = 880;
const FLUX_BG_WINDOW_MS = 650;

function clampUnit(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/** Преобразует параметр резкости punch (0..100) во время спада огибающей (400..95 мс) */
export function punchToDecayMs(punch: number): number {
  const p = Math.max(0, Math.min(100, Number.isFinite(punch) ? punch : 60));
  return Math.round(400 - (p / 100) * 305);
}

/**
 * Двухконтурный DSP-детектор бита и «Вайба» трека «Ореол» v1.9.0 (1:1 с NativeBeatDetector.java):
 * — Контур 1 (Макро-громкость / Вайб): сравнивает сглаженный RMS (`macroRms`, 0.4–0.9 с)
 *   с долгоживущим пиком трека (`trackLoudPeak`, спад 40 с + абсолютный порог 0.62) ->
 *   тихие куплеты и вступления светят мягко (<55%), а на дропах яркость раскрывается до 100%;
 * — Контур 2 (Positive Spectral Flux Onset): ловит самый передний фронт удара бочки с минимальной
 *   задержкой и нулём привыкания даже спустя часы на плотном сжатом басе (рэп/EDM).
 */
export class BeatDetector {
  private readonly sampleRate: number;
  private readonly fftSize: number;
  private readonly backgroundWindowMs: number;

  private readonly bassStartBin: number;
  private readonly bassEndBin: number;
  private readonly voiceStartBin: number;
  private readonly voiceEndBin: number;
  private readonly highStartBin: number;
  private readonly highEndBin: number;

  private cooldownMs: number;
  private punch: number;
  private vibeDepth: number;
  private decayMs: number;
  private focus: MusicFrequencyFocus;
  private sensitivity = 62;

  private initialized = false;
  private rollingPeak = 0.35;
  private rollingValley = 0.08;
  private backgroundNorm = 0.25;
  private fluxBg = 0.04;
  private prevNorm = 0;
  private prevRaw = 0;
  private smoothedLevel = 0;
  private macroRms = 0.2;
  private trackLoudPeak = MIN_LOUD_REFERENCE;
  private envelope = 0;
  private silenceAccumMs = 0;
  private lastBeatAtMs = -Infinity;
  private lastFrameAtMs: number | null = null;

  constructor(config: BeatDetectorConfig = {}) {
    this.sampleRate = config.sampleRate ?? 48000;
    this.fftSize = config.fftSize ?? 512;
    this.cooldownMs = this.clampCooldown(config.cooldownMs ?? 145);
    this.backgroundWindowMs = config.backgroundWindowMs ?? 1200;
    this.punch = Math.max(0, Math.min(100, config.punch ?? 60));
    this.vibeDepth = Math.max(0, Math.min(100, config.vibeDepth ?? 70));
    this.decayMs = punchToDecayMs(this.punch);
    this.focus = config.focus ?? 'balance';

    const binHz = this.sampleRate / this.fftSize;
    const maxBin = Math.floor(this.fftSize / 2) - 1;

    this.bassStartBin = Math.max(1, Math.floor(35 / binHz));
    this.bassEndBin = Math.min(maxBin, Math.max(this.bassStartBin + 1, Math.ceil(140 / binHz)));
    this.voiceStartBin = Math.min(maxBin, Math.max(this.bassEndBin + 1, Math.floor(180 / binHz)));
    this.voiceEndBin = Math.min(maxBin, Math.max(this.voiceStartBin + 1, Math.ceil(2600 / binHz)));
    this.highStartBin = Math.min(maxBin, Math.max(this.voiceEndBin + 1, Math.floor(2600 / binHz)));
    this.highEndBin = Math.min(maxBin, Math.max(this.highStartBin + 1, Math.ceil(8000 / binHz)));
  }

  private clampCooldown(ms: number): number {
    if (!Number.isFinite(ms)) return 145;
    return Math.max(85, Math.min(260, Math.round(ms)));
  }

  setSensitivity(value: number): void {
    if (!Number.isFinite(value)) return;
    this.sensitivity = Math.max(1, Math.min(100, Math.round(value)));
  }

  setPunch(value: number): void {
    if (!Number.isFinite(value)) return;
    this.punch = Math.max(0, Math.min(100, Math.round(value)));
    this.decayMs = punchToDecayMs(this.punch);
  }

  setVibeDepth(value: number): void {
    if (!Number.isFinite(value)) return;
    this.vibeDepth = Math.max(0, Math.min(100, Math.round(value)));
  }

  setCooldownMs(value: number): void {
    this.cooldownMs = this.clampCooldown(value);
  }

  setFocus(focus: MusicFrequencyFocus): void {
    this.focus = focus;
  }

  getDecayMs(): number {
    return this.decayMs;
  }

  getCooldownMs(): number {
    return this.cooldownMs;
  }

  getVibeDepth(): number {
    return this.vibeDepth;
  }

  reset(): void {
    this.initialized = false;
    this.rollingPeak = 0.35;
    this.rollingValley = 0.08;
    this.backgroundNorm = 0.25;
    this.fluxBg = 0.04;
    this.prevNorm = 0;
    this.prevRaw = 0;
    this.smoothedLevel = 0;
    this.macroRms = 0.2;
    this.trackLoudPeak = MIN_LOUD_REFERENCE;
    this.envelope = 0;
    this.silenceAccumMs = 0;
    this.lastBeatAtMs = -Infinity;
    this.lastFrameAtMs = null;
  }

  private computeVibeFromState(): { vibeEnergy: number; vibeFactor: number } {
    const ref = Math.max(MIN_LOUD_REFERENCE, this.trackLoudPeak);
    const vibeEnergy = clampUnit(this.macroRms / ref);
    const vibeCurve = 0.18 + 0.82 * vibeEnergy ** 1.35;
    const vd = this.vibeDepth / 100;
    const vibeFactor = Math.max(0.18, Math.min(1.0, 1.0 - vd * (1.0 - vibeCurve)));
    return { vibeEnergy, vibeFactor };
  }

  /**
   * Обрабатывает массив магнитуд Web Audio AnalyserNode.getByteFrequencyData (0..255),
   * раскладывая его на 3 частотные полосы (35–140 Гц, 180–2600 Гц, 2600–8000 Гц).
   */
  processSpectrum(bins: ArrayLike<number>, nowMs: number): BeatDetectorOutput {
    let bassSum = 0;
    let bassW = 0;
    for (let i = this.bassStartBin; i <= this.bassEndBin && i < bins.length; i += 1) {
      const w = i === this.bassStartBin ? 1.4 : 1.0;
      bassSum += (bins[i] / 255) * w;
      bassW += w;
    }
    const bassEnergy = bassW > 0 ? bassSum / bassW : 0;

    let voiceSum = 0;
    let voiceCount = 0;
    for (let i = this.voiceStartBin; i <= this.voiceEndBin && i < bins.length; i += 1) {
      voiceSum += bins[i] / 255;
      voiceCount += 1;
    }
    const voiceEnergy = voiceCount > 0 ? voiceSum / voiceCount : 0;

    let highSum = 0;
    let highCount = 0;
    for (let i = this.highStartBin; i <= this.highEndBin && i < bins.length; i += 1) {
      highSum += bins[i] / 255;
      highCount += 1;
    }
    const highEnergy = highCount > 0 ? highSum / highCount : 0;

    let fullSum = 0;
    let fullCount = 0;
    for (let i = this.bassStartBin; i <= this.highEndBin && i < bins.length; i += 1) {
      fullSum += bins[i] / 255;
      fullCount += 1;
    }
    const broadband = fullCount > 0 ? fullSum / fullCount : bassEnergy;

    const combined = combineBandsForFocus(
      { bassEnergy, voiceEnergy, highEnergy, broadband },
      this.focus,
      true,
    );
    return this.processEnergies(combined.driveEnergy, combined.broadband, nowMs);
  }

  /**
   * Прямой вход для предварительно вычисленных энергий (нативный Android FFT/PCM, Web Audio и Demo).
   */
  processEnergies(driveRaw: number, broadbandRaw: number, nowMsRaw: number): BeatDetectorOutput {
    const energy = clampUnit(driveRaw);
    const broadband = clampUnit(broadbandRaw);
    const nowMs = Number.isFinite(nowMsRaw) ? nowMsRaw : (this.lastFrameAtMs ?? 0) + 16.67;
    const loudSample = Math.max(broadband, energy * 0.88);

    if (!this.initialized) {
      this.initialized = true;
      this.rollingPeak = Math.max(0.24, energy);
      this.rollingValley = energy;
      this.backgroundNorm = 0.25;
      this.fluxBg = 0.04;
      this.prevNorm = 0.25;
      this.prevRaw = energy;
      this.smoothedLevel = loudSample;
      this.macroRms = loudSample;
      this.trackLoudPeak = Math.max(MIN_LOUD_REFERENCE, loudSample);
      this.lastFrameAtMs = nowMs;
      const { vibeEnergy, vibeFactor } = this.computeVibeFromState();
      return {
        level: this.smoothedLevel,
        bassEnergy: energy,
        threshold: 0.45,
        envelope: 0,
        vibeEnergy,
        vibeFactor,
        isBeat: false,
      };
    }

    const rawDt = this.lastFrameAtMs === null ? 16.67 : nowMs - this.lastFrameAtMs;
    const dt = Number.isFinite(rawDt) ? Math.max(4, Math.min(100, rawDt)) : 16.67;
    this.lastFrameAtMs = nowMs;

    // 1. Обработка тихой паузы между треками
    if (energy < PAUSE_SILENCE_EPS && broadband < PAUSE_SILENCE_EPS * 1.25) {
      this.silenceAccumMs += dt;
      if (this.silenceAccumMs >= PAUSE_RESET_MS) {
        const relaxAlpha = 1 - Math.exp(-dt / 450);
        this.rollingPeak += (0.24 - this.rollingPeak) * relaxAlpha;
        this.rollingValley += (energy - this.rollingValley) * relaxAlpha;
        this.backgroundNorm += (0.15 - this.backgroundNorm) * relaxAlpha;
        this.fluxBg += (0.025 - this.fluxBg) * relaxAlpha;
      }
      if (this.silenceAccumMs >= TRACK_END_RESET_MS) {
        const trackRelax = 1 - Math.exp(-dt / 1200);
        this.trackLoudPeak += (MIN_LOUD_REFERENCE - this.trackLoudPeak) * trackRelax;
      }
    } else {
      this.silenceAccumMs = 0;
    }

    // 2. Контур 1 — Макро-громкость / Вайб трека (медленный спад trackLoudPeak = 40 сек!)
    const macroTau = loudSample > this.macroRms ? MACRO_RMS_ATTACK_MS : MACRO_RMS_RELEASE_MS;
    this.macroRms += (loudSample - this.macroRms) * (1 - Math.exp(-dt / macroTau));

    if (loudSample > this.trackLoudPeak) {
      this.trackLoudPeak += (loudSample - this.trackLoudPeak) * (1 - Math.exp(-dt / 140));
    } else {
      this.trackLoudPeak = Math.max(
        MIN_LOUD_REFERENCE,
        this.trackLoudPeak * Math.exp(-dt / TRACK_PEAK_DECAY_MS),
      );
    }

    const { vibeEnergy, vibeFactor } = this.computeVibeFromState();

    // 3. Авто-нормировка короткого динамического диапазона (Rolling Peak + Valley -> 0 привыкания!)
    if (energy > this.rollingPeak) {
      const attackAlpha = 1 - Math.exp(-dt / 95);
      this.rollingPeak += (energy - this.rollingPeak) * attackAlpha;
    } else {
      this.rollingPeak = Math.max(0.2, this.rollingPeak * Math.exp(-dt / PEAK_DECAY_MS));
    }

    if (energy < this.rollingValley) {
      const dropAlpha = 1 - Math.exp(-dt / 180);
      this.rollingValley += (energy - this.rollingValley) * dropAlpha;
    } else {
      const riseAlpha = 1 - Math.exp(-dt / VALLEY_RISE_MS);
      this.rollingValley += (energy - this.rollingValley) * riseAlpha;
    }

    if (this.rollingValley > this.rollingPeak) {
      this.rollingValley = this.rollingPeak;
    }

    const span = Math.max(0.16, this.rollingPeak - this.rollingValley * 0.88);
    const normEnergy = clampUnit((energy - this.rollingValley * 0.65) / span);

    // 4. Контур 2 — Positive Spectral Flux Onset (ловит самый передний фронт удара бочки!)
    const sensNorm = (this.sensitivity - 1) / 99;
    const multiplier = 1.62 - sensNorm * 0.44;
    const minNormFloor = 0.36 - sensNorm * 0.16;
    const minNormDelta = 0.12 - sensNorm * 0.065;
    const minRawFlux = 0.02 - sensNorm * 0.012;
    const minAbsEnergy = 0.095 - sensNorm * 0.052;

    const normThreshold = Math.min(0.86, Math.max(minNormFloor, this.backgroundNorm * multiplier));
    const posNormFlux = Math.max(0, normEnergy - this.prevNorm);
    const posRawFlux = Math.max(0, energy - this.prevRaw);
    this.prevNorm = normEnergy;
    this.prevRaw = energy;

    const fluxMult = 2.3 - sensNorm * 0.55;
    const minFluxFloor = 0.068 - sensNorm * 0.036;
    const fluxThreshold = Math.max(minFluxFloor, this.fluxBg * fluxMult);

    const cooldownPassed = nowMs - this.lastBeatAtMs >= this.cooldownMs;
    const fluxOnset =
      posNormFlux >= fluxThreshold && normEnergy > this.backgroundNorm + minNormDelta * 0.62;
    const energyOnset =
      posNormFlux >= minRawFlux * 1.05 &&
      normEnergy > normThreshold &&
      normEnergy - this.backgroundNorm >= minNormDelta;

    const isBeat =
      cooldownPassed &&
      energy >= minAbsEnergy &&
      posRawFlux >= minRawFlux &&
      (fluxOnset || energyOnset);

    // На тихих частях трека спад вспышек автоматически становится мягче и бархатнее под вайб
    const effectiveDecayMs = this.decayMs * (1 + (1 - vibeFactor) * 0.65);

    if (isBeat) {
      this.lastBeatAtMs = nowMs;
      const fluxStrength = Math.min(0.28, posNormFlux * 0.55);
      const punchBoost = Math.min(
        1,
        0.78 + Math.max(0, normEnergy - normThreshold) * 0.9 + fluxStrength,
      );
      this.envelope = Math.max(this.envelope, punchBoost);
    } else {
      this.envelope *= Math.exp(-dt / effectiveDecayMs);
      if (this.envelope < 0.008) this.envelope = 0;
    }

    // Обновление скользящего фона энергии и локального фона положительного потока
    const bgWindow = isBeat ? this.backgroundWindowMs * 1.55 : this.backgroundWindowMs;
    this.backgroundNorm += (normEnergy - this.backgroundNorm) * (1 - Math.exp(-dt / bgWindow));

    const fluxWin = isBeat ? FLUX_BG_WINDOW_MS * 1.7 : FLUX_BG_WINDOW_MS;
    this.fluxBg += (posNormFlux - this.fluxBg) * (1 - Math.exp(-dt / fluxWin));

    const lvlAlpha = 1 - Math.exp(-dt / 90);
    this.smoothedLevel += (loudSample - this.smoothedLevel) * lvlAlpha;

    // Защита всех полей состояния от NaN/Infinity
    if (!Number.isFinite(this.rollingPeak)) this.rollingPeak = 0.35;
    if (!Number.isFinite(this.rollingValley)) this.rollingValley = 0.08;
    if (!Number.isFinite(this.backgroundNorm)) this.backgroundNorm = 0.25;
    if (!Number.isFinite(this.fluxBg)) this.fluxBg = 0.04;
    if (!Number.isFinite(this.macroRms)) this.macroRms = 0.2;
    if (!Number.isFinite(this.trackLoudPeak)) this.trackLoudPeak = MIN_LOUD_REFERENCE;
    if (!Number.isFinite(this.smoothedLevel)) this.smoothedLevel = 0;
    if (!Number.isFinite(this.envelope)) this.envelope = 0;

    return {
      level: clampUnit(this.smoothedLevel),
      bassEnergy: energy,
      threshold: clampUnit(normThreshold),
      envelope: clampUnit(this.envelope),
      vibeEnergy,
      vibeFactor,
      isBeat,
    };
  }
}
