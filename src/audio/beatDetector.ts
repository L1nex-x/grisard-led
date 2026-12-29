import type { BeatDetectorOutput } from './types';

export interface BeatDetectorConfig {
  /** Частота дискретизации AudioContext (обычно 44100 или 48000 Гц) */
  sampleRate?: number;
  /** Размер БПФ AnalyserNode (512 по ТЗ) */
  fftSize?: number;
  /** Минимальная пауза между ударами, мс (130–160 мс защищает от двойных вспышек) */
  cooldownMs?: number;
  /** Окно скользящего среднего фона, мс (~1200 мс) */
  backgroundWindowMs?: number;
  /** Постоянная времени мягкого спада огибающей, мс */
  decayMs?: number;
}

/**
 * Детерминированный DSP-детектор бита (40–160 Гц суб-бас / бочка):
 * — Инициализация фона по первому кадру + положительный фронт (onset flux) полностью исключают ложные удары на ровном шуме;
 * — Скользящее среднее фона ~1.2 с (инвариантно к 60/90/120 Гц за счёт dt);
 * — Адаптивный порог от sensitivity (1..100) + cooldown 145 мс;
 * — Быстрая атака и плавный экспоненциальный спад огибающей.
 */
export class BeatDetector {
  private readonly sampleRate: number;
  private readonly fftSize: number;
  private readonly cooldownMs: number;
  private readonly backgroundWindowMs: number;
  private readonly decayMs: number;

  private readonly bassStartBin: number;
  private readonly bassEndBin: number;
  private readonly fullEndBin: number;

  private backgroundBass = 0.08;
  private initialized = false;
  private prevBass = 0;
  private smoothedLevel = 0;
  private envelope = 0;
  private lastBeatAtMs = -Infinity;
  private lastFrameAtMs: number | null = null;
  private sensitivity = 62;

  constructor(config: BeatDetectorConfig = {}) {
    this.sampleRate = config.sampleRate ?? 48000;
    this.fftSize = config.fftSize ?? 512;
    this.cooldownMs = config.cooldownMs ?? 145;
    this.backgroundWindowMs = config.backgroundWindowMs ?? 1200;
    this.decayMs = config.decayMs ?? 215;

    const binHz = this.sampleRate / this.fftSize;
    const maxBin = Math.floor(this.fftSize / 2) - 1;
    // Суб-бас и удар бочки: 40–160 Гц (с учётом дискретности fftSize=512 захватываем бины 1..2)
    this.bassStartBin = Math.max(1, Math.floor(40 / binHz));
    this.bassEndBin = Math.min(maxBin, Math.max(this.bassStartBin + 1, Math.ceil(160 / binHz)));
    // Широкополосный диапазон для режима «Поток» (40 Гц – 6 кГц)
    this.fullEndBin = Math.min(maxBin, Math.max(this.bassEndBin + 2, Math.ceil(6000 / binHz)));
  }

  setSensitivity(value: number): void {
    this.sensitivity = Math.max(1, Math.min(100, Math.round(value)));
  }

  reset(): void {
    this.backgroundBass = 0.08;
    this.initialized = false;
    this.prevBass = 0;
    this.smoothedLevel = 0;
    this.envelope = 0;
    this.lastBeatAtMs = -Infinity;
    this.lastFrameAtMs = null;
  }

  /**
   * Обрабатывает массив магнитуд из AnalyserNode.getByteFrequencyData (0..255).
   */
  processSpectrum(bins: ArrayLike<number>, nowMs: number): BeatDetectorOutput {
    let bassWeightedSum = 0;
    let bassWeightTotal = 0;
    for (let i = this.bassStartBin; i <= this.bassEndBin && i < bins.length; i += 1) {
      const weight = i === this.bassStartBin ? 1.4 : 1.0;
      bassWeightedSum += (bins[i] / 255) * weight;
      bassWeightTotal += weight;
    }
    const bassEnergy = bassWeightTotal > 0 ? bassWeightedSum / bassWeightTotal : 0;

    let fullSum = 0;
    let fullCount = 0;
    for (let i = this.bassStartBin; i <= this.fullEndBin && i < bins.length; i += 1) {
      fullSum += bins[i] / 255;
      fullCount += 1;
    }
    const rawLevel = fullCount > 0 ? fullSum / fullCount : bassEnergy;

    return this.processEnergies(bassEnergy, rawLevel, nowMs);
  }

  /**
   * Прямой вход для предварительно вычисленных энергий (используется и в реальном БПФ, и в Demo 124 BPM).
   */
  processEnergies(bassEnergyRaw: number, broadbandRaw: number, nowMs: number): BeatDetectorOutput {
    const bassEnergy = Math.max(0, Math.min(1, bassEnergyRaw));
    const broadband = Math.max(0, Math.min(1, broadbandRaw));

    if (!this.initialized) {
      this.initialized = true;
      this.backgroundBass = bassEnergy;
      this.prevBass = bassEnergy;
      this.smoothedLevel = Math.max(broadband, bassEnergy * 0.85);
      this.lastFrameAtMs = nowMs;
      return {
        level: this.smoothedLevel,
        bassEnergy,
        threshold: Math.min(0.95, Math.max(0.12, bassEnergy * 1.45)),
        envelope: 0,
        isBeat: false,
      };
    }

    const dt =
      this.lastFrameAtMs === null ? 16.67 : Math.max(1, Math.min(120, nowMs - this.lastFrameAtMs));
    this.lastFrameAtMs = nowMs;

    const sensNorm = (this.sensitivity - 1) / 99;
    const multiplier = 1.92 - sensNorm * 0.74;
    const minFloor = 0.16 - sensNorm * 0.105;
    const minDelta = 0.055 - sensNorm * 0.032;
    const minOnsetFlux = 0.024 - sensNorm * 0.014;

    const threshold = Math.min(0.95, Math.max(minFloor, this.backgroundBass * multiplier));
    const onsetFlux = bassEnergy - this.prevBass;
    this.prevBass = bassEnergy;

    const cooldownPassed = nowMs - this.lastBeatAtMs >= this.cooldownMs;
    const isBeat =
      cooldownPassed &&
      onsetFlux >= minOnsetFlux &&
      bassEnergy > threshold &&
      bassEnergy - this.backgroundBass >= minDelta;

    if (isBeat) {
      this.lastBeatAtMs = nowMs;
      const punch = Math.min(1, 0.78 + (bassEnergy - threshold) * 1.4);
      this.envelope = Math.max(this.envelope, punch);
    } else {
      this.envelope *= Math.exp(-dt / this.decayMs);
      if (this.envelope < 0.008) this.envelope = 0;
    }

    const bgWindow = isBeat ? this.backgroundWindowMs * 1.6 : this.backgroundWindowMs;
    const bgAlpha = 1 - Math.exp(-dt / bgWindow);
    this.backgroundBass += (bassEnergy - this.backgroundBass) * bgAlpha;

    const lvlAlpha = 1 - Math.exp(-dt / 95);
    const targetLevel = Math.max(broadband, bassEnergy * 0.85);
    this.smoothedLevel += (targetLevel - this.smoothedLevel) * lvlAlpha;

    return {
      level: Math.max(0, Math.min(1, this.smoothedLevel)),
      bassEnergy,
      threshold,
      envelope: Math.max(0, Math.min(1, this.envelope)),
      isBeat,
    };
  }
}
