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
  /** Частотный акцент для processSpectrum */
  focus?: MusicFrequencyFocus;
}

const PAUSE_SILENCE_EPS = 0.04;
const PAUSE_RESET_MS = 1500;
const PEAK_DECAY_MS = 4800;
const VALLEY_RISE_MS = 3200;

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
 * Долгоиграющий самоадаптирующийся DSP-детектор бита Grisard LED v1.5.0:
 * — Авто-нормировка динамического диапазона (Rolling Peak 4.8 с + Rolling Valley 3.2 с) полностью
 *   устраняет «привыкание» на плотном сжатом басе (рэп/EDM): порог не уходит в насыщение даже
 *   спустя часы непрерывного воспроизведения;
 * — Быстрая реадаптация (1–2 с) при переходе от громкого дропа к тихому куплету и мгновенный
 *   подхват первого удара нового трека после паузы (> 1.5 с тишины);
 * — Полная защита от NaN/Infinity и скачков dt (clamp 4..100 мс);
 * — Регулируемые на лету: focus (Бит/Баланс/Голос/Спектр), punch (спад 95–400 мс), cooldownMs (85–260 мс).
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
  private decayMs: number;
  private focus: MusicFrequencyFocus;
  private sensitivity = 62;

  private initialized = false;
  private rollingPeak = 0.35;
  private rollingValley = 0.08;
  private backgroundNorm = 0.25;
  private prevNorm = 0;
  private prevRaw = 0;
  private smoothedLevel = 0;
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

  reset(): void {
    this.initialized = false;
    this.rollingPeak = 0.35;
    this.rollingValley = 0.08;
    this.backgroundNorm = 0.25;
    this.prevNorm = 0;
    this.prevRaw = 0;
    this.smoothedLevel = 0;
    this.envelope = 0;
    this.silenceAccumMs = 0;
    this.lastBeatAtMs = -Infinity;
    this.lastFrameAtMs = null;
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

    if (!this.initialized) {
      this.initialized = true;
      this.rollingPeak = Math.max(0.24, energy);
      this.rollingValley = energy;
      this.backgroundNorm = 0.25;
      this.prevNorm = 0.25;
      this.prevRaw = energy;
      this.smoothedLevel = Math.max(broadband, energy * 0.85);
      this.lastFrameAtMs = nowMs;
      return {
        level: this.smoothedLevel,
        bassEnergy: energy,
        threshold: 0.45,
        envelope: 0,
        isBeat: false,
      };
    }

    const rawDt = this.lastFrameAtMs === null ? 16.67 : nowMs - this.lastFrameAtMs;
    const dt = Number.isFinite(rawDt) ? Math.max(4, Math.min(100, rawDt)) : 16.67;
    this.lastFrameAtMs = nowMs;

    // 1. Обработка тихой паузы между треками (> 1.5 с тишины -> плавный сброс пика для мгновенного старта нового трека)
    if (energy < PAUSE_SILENCE_EPS && broadband < PAUSE_SILENCE_EPS * 1.25) {
      this.silenceAccumMs += dt;
      if (this.silenceAccumMs >= PAUSE_RESET_MS) {
        const relaxAlpha = 1 - Math.exp(-dt / 450);
        this.rollingPeak += (0.24 - this.rollingPeak) * relaxAlpha;
        this.rollingValley += (energy - this.rollingValley) * relaxAlpha;
        this.backgroundNorm += (0.15 - this.backgroundNorm) * relaxAlpha;
      }
    } else {
      this.silenceAccumMs = 0;
    }

    // 2. Авто-нормировка динамического диапазона (Rolling Peak + Rolling Valley)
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

    // Гарантируем здоровый динамический коридор даже на сверхсжатом треке (рэп/EDM)
    const span = Math.max(0.16, this.rollingPeak - this.rollingValley * 0.88);
    const normEnergy = clampUnit((energy - this.rollingValley * 0.65) / span);

    // 3. Адаптивный порог в нормализованном пространстве (верхний потолок 0.86 — НИКОГДА не глохнет!)
    const sensNorm = (this.sensitivity - 1) / 99;
    const multiplier = 1.62 - sensNorm * 0.44; // 1.62 (низк. чувств.) .. 1.18 (выс. чувств.)
    const minNormFloor = 0.36 - sensNorm * 0.16; // 0.36 .. 0.20
    const minNormDelta = 0.12 - sensNorm * 0.065; // 0.12 .. 0.055
    const minRawFlux = 0.022 - sensNorm * 0.013; // защищает от ровного шума любой громкости
    const minAbsEnergy = 0.1 - sensNorm * 0.055; // защищает от тихого шума комнаты

    const normThreshold = Math.min(0.86, Math.max(minNormFloor, this.backgroundNorm * multiplier));
    const normFlux = normEnergy - this.prevNorm;
    const rawFlux = energy - this.prevRaw;
    this.prevNorm = normEnergy;
    this.prevRaw = energy;

    const cooldownPassed = nowMs - this.lastBeatAtMs >= this.cooldownMs;
    const isBeat =
      cooldownPassed &&
      energy >= minAbsEnergy &&
      rawFlux >= minRawFlux &&
      normFlux >= minRawFlux * 1.1 &&
      normEnergy > normThreshold &&
      normEnergy - this.backgroundNorm >= minNormDelta;

    if (isBeat) {
      this.lastBeatAtMs = nowMs;
      const punchBoost = Math.min(1, 0.8 + (normEnergy - normThreshold) * 1.1);
      this.envelope = Math.max(this.envelope, punchBoost);
    } else {
      this.envelope *= Math.exp(-dt / this.decayMs);
      if (this.envelope < 0.008) this.envelope = 0;
    }

    // Обновление скользящего фона в нормализованном пространстве
    const bgWindow = isBeat ? this.backgroundWindowMs * 1.55 : this.backgroundWindowMs;
    const bgAlpha = 1 - Math.exp(-dt / bgWindow);
    this.backgroundNorm += (normEnergy - this.backgroundNorm) * bgAlpha;

    // Общий уровень для режима «Поток» и Canvas-горизонта (тоже устойчив к громкости трека)
    const lvlAlpha = 1 - Math.exp(-dt / 90);
    const targetLevel = Math.max(broadband, energy * 0.85);
    this.smoothedLevel += (targetLevel - this.smoothedLevel) * lvlAlpha;

    // Защита всех полей состояния от NaN/Infinity
    if (!Number.isFinite(this.rollingPeak)) this.rollingPeak = 0.35;
    if (!Number.isFinite(this.rollingValley)) this.rollingValley = 0.08;
    if (!Number.isFinite(this.backgroundNorm)) this.backgroundNorm = 0.25;
    if (!Number.isFinite(this.smoothedLevel)) this.smoothedLevel = 0;
    if (!Number.isFinite(this.envelope)) this.envelope = 0;

    return {
      level: clampUnit(this.smoothedLevel),
      bassEnergy: energy,
      threshold: clampUnit(normThreshold),
      envelope: clampUnit(this.envelope),
      isBeat,
    };
  }
}
