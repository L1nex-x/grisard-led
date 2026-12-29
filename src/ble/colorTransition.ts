import { clampByte, clampPercent } from './channelOrder';
import type { RgbColor, TransitionSpeedMode } from './types';

export interface TransitionFrame {
  color: RgbColor;
  brightness: number;
  isFinal: boolean;
}

export interface TransitionCallbacks {
  onFrame: (frame: TransitionFrame) => void;
  onComplete?: () => void;
}

const STEP_MS = 45;

export function getTransitionDurationMs(speed: TransitionSpeedMode): number {
  switch (speed) {
    case 'instant':
      return 0;
    case 'fast':
      return 200;
    case 'smooth':
      return 400;
  }
}

function srgbToLin(v255: number): number {
  const s = Math.max(0, Math.min(255, v255)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return clampByte(s * 255);
}

function rgbToOklab(rgb: RgbColor): [number, number, number] {
  const r = srgbToLin(rgb.r);
  const g = srgbToLin(rgb.g);
  const b = srgbToLin(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb(L: number, a: number, b: number): RgbColor {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return {
    r: linToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

/** Перцептивная интерполяция цвета в OKLab (без серой «ямы» посередине между синим и оранжевым) */
export function interpolateOklabRgb(from: RgbColor, to: RgbColor, t: number): RgbColor {
  const u = Math.max(0, Math.min(1, t));
  if (u <= 0) return { ...from };
  if (u >= 1) return { ...to };
  const [L1, a1, b1] = rgbToOklab(from);
  const [L2, a2, b2] = rgbToOklab(to);
  return oklabToRgb(L1 + (L2 - L1) * u, a1 + (a2 - a1) * u, b1 + (b2 - b1) * u);
}

/** Мягкая кривая cubic ease-out: старт быстрый и живой, финиш бархатный */
export function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

/**
 * Движок плавных программных переходов цвета и яркости по BLE:
 * — Дискретные смены (тап по кругу, свотч, сцена) плавно перетекают в OKLab за 200–400 мс с шагом ~45 мс;
 * — Новый тап или драг немедленно перехватывает переход с текущей промежуточной точки без рывков;
 * — Поддерживает мягкое затухание перед выключением питания (~280 мс) и мягкое разгорание при включении.
 */
export class ColorTransitionEngine {
  private currentColor: RgbColor = { r: 235, g: 132, b: 52 };
  private currentBrightness = 82;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onCompleteCb: (() => void) | null = null;
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  getCurrentState(): { color: RgbColor; brightness: number } {
    return {
      color: { ...this.currentColor },
      brightness: this.currentBrightness,
    };
  }

  /** Немедленно фиксирует состояние (при перехвате драгом пальца) и прерывает активный переход */
  snap(color: RgbColor, brightness: number): void {
    this.cancel();
    this.currentColor = { ...color };
    this.currentBrightness = clampPercent(brightness, 1, 100);
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  cancel(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.onCompleteCb = null;
  }

  /**
   * Плавно переводит ленту из текущего цвета/яркости в целевой за `durationMs`.
   * Если `durationMs <= 0` или разница минимальна — отправляет 1 финальный кадр мгновенно.
   */
  transitionTo(
    targetColor: RgbColor,
    targetBrightness: number,
    durationMs: number,
    callbacks: TransitionCallbacks,
  ): void {
    this.cancel();

    const endColor: RgbColor = {
      r: clampByte(targetColor.r),
      g: clampByte(targetColor.g),
      b: clampByte(targetColor.b),
    };
    const endBr = clampPercent(targetBrightness, 1, 100);

    const startColor = { ...this.currentColor };
    const startBr = this.currentBrightness;

    const colorDelta = Math.max(
      Math.abs(endColor.r - startColor.r),
      Math.abs(endColor.g - startColor.g),
      Math.abs(endColor.b - startColor.b),
    );
    const brDelta = Math.abs(endBr - startBr);

    if (durationMs <= 0 || (colorDelta <= 3 && brDelta <= 1)) {
      this.currentColor = endColor;
      this.currentBrightness = endBr;
      callbacks.onFrame({ color: endColor, brightness: endBr, isFinal: true });
      callbacks.onComplete?.();
      return;
    }

    const startedAt = this.nowFn();
    this.onCompleteCb = callbacks.onComplete ?? null;

    const tick = () => {
      const elapsed = this.nowFn() - startedAt;
      const rawT = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = easeOutCubic(rawT);

      const frameColor = rawT >= 1 ? endColor : interpolateOklabRgb(startColor, endColor, eased);
      const frameBr = rawT >= 1 ? endBr : clampPercent(startBr + (endBr - startBr) * eased, 1, 100);

      this.currentColor = frameColor;
      this.currentBrightness = frameBr;

      const isFinal = rawT >= 1;
      callbacks.onFrame({ color: frameColor, brightness: frameBr, isFinal });

      if (isFinal) {
        const done = this.onCompleteCb;
        this.cancel();
        done?.();
      }
    };

    // Первый промежуточный кадр отправляем через 1 интервал (чтобы не тратить стартовый кадр на t=0)
    this.timer = setInterval(tick, STEP_MS);
  }
}
