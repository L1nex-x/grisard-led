import { clampByte, clampPercent } from './channelOrder';
import { calibrateAtomicStreamFloat, hsvToFloatRgb } from './ledCalibration';
import type { FloatRgb, LedCalibrationConfig, RgbColor, TransitionSpeedMode } from './types';

export interface TransitionFrame {
  color: RgbColor;
  /** Дробный цвет до финального округления для атомарного BLE-кодека */
  colorFloat: FloatRgb;
  brightness: number;
  /** Дробная яркость 0..100 для бархатного затухания без ступенек */
  brightnessFloat: number;
  isFinal: boolean;
}

export interface PwmTransitionFrame {
  pwmFloat: FloatRgb;
  pwmBytes: RgbColor;
  isFinal: boolean;
}

export interface PwmTransitionCallbacks {
  onFrame: (frame: PwmTransitionFrame) => void;
  onComplete?: () => void;
}

export interface TransitionCallbacks {
  onFrame: (frame: TransitionFrame) => void;
  onComplete?: () => void;
}

export type TransitionKind = 'color' | 'brightness' | 'power-on' | 'power-off';

/** Высокочастотный шаг переходов (~50 Гц / 20 мс) для «масляной» плавности под High-Priority BLE */
export const MORPH_STEP_MS = 20;
const STEP_MS = MORPH_STEP_MS;

export function getTransitionDurationMs(
  speed: TransitionSpeedMode,
  kind: TransitionKind = 'color',
): number {
  if (speed === 'instant') return 0;
  if (speed === 'fast') {
    if (kind === 'brightness') return 150;
    if (kind === 'power-on') return 240;
    if (kind === 'power-off') return 260;
    return 220;
  }
  if (speed === 'smooth') {
    if (kind === 'brightness') return 320;
    if (kind === 'power-on') return 520;
    if (kind === 'power-off') return 620;
    return 600;
  }
  // 'silk' (по умолчанию в v1.9.0): бархатные переливы с нулевой производной на краях
  if (kind === 'brightness') return 480;
  if (kind === 'power-on') return 800;
  if (kind === 'power-off') return 1000;
  return 950;
}

/**
 * Ультра-гладкая C²-кривая Кена Перлина (smootherstep):
 *   f(t) = t³ · (t · (6t − 15) + 10)
 * — Нулевая скорость и нулевое ускорение на старте (t=0) и финише (t=1):
 *   полностью убирает микрорывок при начале и завершении смены оттенка или яркости!
 */
export function smootherstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * u * (u * (6 * u - 15) + 10);
}

function srgbToLin(v255: number): number {
  const s = Math.max(0, Math.min(255, v255)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linToSrgbFloat(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, s * 255));
}

export function rgbToOklab(rgb: FloatRgb): [number, number, number] {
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

export function oklabToRgbFloat(L: number, a: number, b: number): FloatRgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return {
    r: linToSrgbFloat(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linToSrgbFloat(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linToSrgbFloat(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

/** Дробная перцептивная интерполяция в OKLab без промежуточного округления */
export function interpolateOklabFloat(from: FloatRgb, to: FloatRgb, t: number): FloatRgb {
  const u = Math.max(0, Math.min(1, t));
  if (u <= 0) return { r: from.r, g: from.g, b: from.b };
  if (u >= 1) return { r: to.r, g: to.g, b: to.b };
  const [L1, a1, b1] = rgbToOklab(from);
  const [L2, a2, b2] = rgbToOklab(to);
  return oklabToRgbFloat(L1 + (L2 - L1) * u, a1 + (a2 - a1) * u, b1 + (b2 - b1) * u);
}

/** Перцептивная интерполяция цвета в OKLab с округлением в байты (для UI и совместимости) */
export function interpolateOklabRgb(from: RgbColor, to: RgbColor, t: number): RgbColor {
  const f = interpolateOklabFloat(from, to, t);
  return { r: clampByte(f.r), g: clampByte(f.g), b: clampByte(f.b) };
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Замкнутый гладкий OKLab Catmull-Rom сплайн по кольцу цветов любой длины (2..N):
 * — При `colors.length >= 3` обеспечивает C¹-непрерывность скорости и направления цвета
 *   при прохождении каждого узлового цвета (включая границу замыкания `N-1 -> 0`) без «пауз» и изломов;
 * — При `colors.length === 2` использует бархатную косинусную интерполяцию в OKLab.
 */
export function sampleOklabCatmullRomFloat(
  colors: readonly FloatRgb[],
  activeIndex: number,
  t: number,
): FloatRgb {
  const len = colors.length;
  if (len === 0) return { r: 245, g: 146, b: 64 };
  if (len === 1) return { ...colors[0] };

  const u = Math.max(0, Math.min(1, t));
  const i1 = ((activeIndex % len) + len) % len;
  const i2 = (i1 + 1) % len;

  if (len === 2) {
    const smooth = 0.5 - 0.5 * Math.cos(u * Math.PI);
    return interpolateOklabFloat(colors[i1], colors[i2], smooth);
  }

  const i0 = (i1 - 1 + len) % len;
  const i3 = (i2 + 1) % len;

  const p0 = rgbToOklab(colors[i0]);
  const p1 = rgbToOklab(colors[i1]);
  const p2 = rgbToOklab(colors[i2]);
  const p3 = rgbToOklab(colors[i3]);

  const L = Math.max(0, Math.min(1, catmullRom1D(p0[0], p1[0], p2[0], p3[0], u)));
  const a = catmullRom1D(p0[1], p1[1], p2[1], p3[1], u);
  const b = catmullRom1D(p0[2], p1[2], p2[2], p3[2], u);

  return oklabToRgbFloat(L, a, b);
}

/** Мягкая кривая cubic ease-out */
export function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

/** Бархатная S-кривая ease-in-out для длинных переходов */
export function easeInOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
}

function rgbFloatToHueSat(rgb: FloatRgb): { h: number; s: number; v: number } {
  const r = Math.max(0, Math.min(255, rgb.r)) / 255;
  const g = Math.max(0, Math.min(255, rgb.g)) / 255;
  const b = Math.max(0, Math.min(255, rgb.b)) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max > 1e-6 ? d / max : 0;
  return { h, s, v: max };
}

/**
 * Вычисляет промежуточную контрольную точку Безье в откалиброванном PWM-пространстве
 * для переходов через противоположные оттенки (hueDiff > 105°, например Красный <-> Голубой),
 * чтобы лента проходила через живой насыщенный оттенок вместо тускло-серой середины!
 * 1-к-1 синхронизировано с LedProtocolCodec.java.
 */
export function computePwmBezierControl(
  startPwm: FloatRgb,
  endPwm: FloatRgb,
  startUiRgb: FloatRgb,
  endUiRgb: FloatRgb,
  startBr: number,
  endBr: number,
  config: LedCalibrationConfig,
): FloatRgb | null {
  if (startBr < 2 || endBr < 2) return null;
  const hs1 = rgbFloatToHueSat(startUiRgb);
  const hs2 = rgbFloatToHueSat(endUiRgb);
  if (hs1.s < 0.35 || hs2.s < 0.35 || hs1.v < 0.1 || hs2.v < 0.1) return null;

  let diff = hs2.h - hs1.h;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  if (Math.abs(diff) <= 105) return null;

  const midHue = (((hs1.h + diff * 0.5) % 360) + 360) % 360;
  const midSat = Math.min(100, Math.max(hs1.s, hs2.s) * 100);
  const midBr = Math.max(startBr, endBr);
  const midUi = hsvToFloatRgb(midHue, midSat, 100);
  const midPwm = calibrateAtomicStreamFloat(midUi, config, midBr);

  // Контрольная точка P_ctrl так, чтобы квадратичная Безье B(0.5) == midPwm
  return {
    r: Math.max(0, Math.min(255, 2 * midPwm.r - 0.5 * (startPwm.r + endPwm.r))),
    g: Math.max(0, Math.min(255, 2 * midPwm.g - 0.5 * (startPwm.g + endPwm.g))),
    b: Math.max(0, Math.min(255, 2 * midPwm.b - 0.5 * (startPwm.b + endPwm.b))),
  };
}

/**
 * «Масляная» интерполяция одного канала в откалиброванном PWM-пространстве (v1.9.1):
 * — Без повторного прогона `turnOnFloor` / `pureRedZone` на промежуточных кадрах -> 0 скачков `0 -> 8/9`!
 * — Для нижней зоны (`start < 1` или `end < 1`) добавляет мягкий гамма-варп, чтобы шаги 1..15
 *   выходили и затухали максимально деликатно.
 * 1-к-1 синхронизировано с LedProtocolCodec.java.
 */
function samplePwmChannel(
  startCh: number,
  ctrlCh: number | null,
  endCh: number,
  eased: number,
  risingFromDark: boolean,
  fadingToDark: boolean,
): number {
  let u = eased;
  if (risingFromDark || (startCh < 0.8 && endCh > 0.8 && ctrlCh === null)) {
    u = eased ** 1.18;
  } else if (fadingToDark || (endCh < 0.8 && startCh > 0.8 && ctrlCh === null)) {
    u = 1 - (1 - eased) ** 1.18;
  }

  if (ctrlCh !== null) {
    const inv = 1 - u;
    return Math.max(0, Math.min(255, inv * inv * startCh + 2 * inv * u * ctrlCh + u * u * endCh));
  }
  return Math.max(0, Math.min(255, startCh + (endCh - startCh) * u));
}

/**
 * Сэмплирует точку плавного перехода напрямую в откалиброванном PWM-пространстве (0..255 float).
 * На `rawT >= 1` возвращает строго `endPwm` без искажений (100% точность v1.8.5 в покое).
 */
export function samplePwmMorphPoint(
  startPwm: FloatRgb,
  ctrlPwm: FloatRgb | null,
  endPwm: FloatRgb,
  rawT: number,
  useSmootherstep = true,
): FloatRgb {
  if (rawT <= 0) return { ...startPwm };
  if (rawT >= 1) return { ...endPwm };
  const eased = useSmootherstep ? smootherstep(rawT) : easeOutCubic(rawT);
  const startPeak = Math.max(startPwm.r, startPwm.g, startPwm.b);
  const endPeak = Math.max(endPwm.r, endPwm.g, endPwm.b);
  const risingFromDark = startPeak < 12 && endPeak > startPeak + 6;
  const fadingToDark = endPeak < 12 && startPeak > endPeak + 6;

  return {
    r: samplePwmChannel(
      startPwm.r,
      ctrlPwm ? ctrlPwm.r : null,
      endPwm.r,
      eased,
      risingFromDark,
      fadingToDark,
    ),
    g: samplePwmChannel(
      startPwm.g,
      ctrlPwm ? ctrlPwm.g : null,
      endPwm.g,
      eased,
      risingFromDark,
      fadingToDark,
    ),
    b: samplePwmChannel(
      startPwm.b,
      ctrlPwm ? ctrlPwm.b : null,
      endPwm.b,
      eased,
      risingFromDark,
      fadingToDark,
    ),
  };
}

/**
 * 50 Гц PWM-Space Morpher v1.9.1:
 * интерполирует фактические откалиброванные PWM-значения `currentPwmFloat -> targetPwmFloat`
 * напрямую (с опциональной квадратичной Безье-дугой для противоположных оттенков),
 * полностью устраняя рывки `0 -> 8/9`, границу чистого красного и изломы Dominance Lock по пути!
 */
export class PwmTransitionEngine {
  private currentPwm: FloatRgb = { r: 245, g: 100, b: 20 };
  private timer: ReturnType<typeof setInterval> | null = null;
  private onCompleteCb: (() => void) | null = null;
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  getCurrentPwmFloat(): FloatRgb {
    return { ...this.currentPwm };
  }

  trackLivePwm(pwmFloat: FloatRgb): void {
    this.currentPwm = {
      r: Math.max(0, Math.min(255, pwmFloat.r)),
      g: Math.max(0, Math.min(255, pwmFloat.g)),
      b: Math.max(0, Math.min(255, pwmFloat.b)),
    };
  }

  snapPwm(pwmFloat: FloatRgb): void {
    this.cancel();
    this.trackLivePwm(pwmFloat);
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

  morphToPwm(
    targetPwm: FloatRgb,
    durationMs: number,
    callbacks: PwmTransitionCallbacks,
    ctrlPwm: FloatRgb | null = null,
  ): void {
    this.cancel();

    const endPwm: FloatRgb = {
      r: Math.max(0, Math.min(255, targetPwm.r)),
      g: Math.max(0, Math.min(255, targetPwm.g)),
      b: Math.max(0, Math.min(255, targetPwm.b)),
    };
    const startPwm = { ...this.currentPwm };

    const maxDelta = Math.max(
      Math.abs(endPwm.r - startPwm.r),
      Math.abs(endPwm.g - startPwm.g),
      Math.abs(endPwm.b - startPwm.b),
    );

    if (durationMs <= 0 || maxDelta <= 0.6) {
      this.currentPwm = { ...endPwm };
      callbacks.onFrame({
        pwmFloat: { ...endPwm },
        pwmBytes: {
          r: clampByte(endPwm.r),
          g: clampByte(endPwm.g),
          b: clampByte(endPwm.b),
        },
        isFinal: true,
      });
      callbacks.onComplete?.();
      return;
    }

    const startedAt = this.nowFn();
    this.onCompleteCb = callbacks.onComplete ?? null;
    const useSmootherstep = durationMs >= 120;

    const tick = () => {
      const elapsed = this.nowFn() - startedAt;
      const rawT = Math.min(1, Math.max(0, elapsed / durationMs));
      const nextFloat = samplePwmMorphPoint(startPwm, ctrlPwm, endPwm, rawT, useSmootherstep);
      this.currentPwm = nextFloat;
      const isFinal = rawT >= 1;

      callbacks.onFrame({
        pwmFloat: nextFloat,
        pwmBytes: {
          r: clampByte(nextFloat.r),
          g: clampByte(nextFloat.g),
          b: clampByte(nextFloat.b),
        },
        isFinal,
      });

      if (isFinal) {
        const done = this.onCompleteCb;
        this.cancel();
        done?.();
      }
    };

    this.timer = setInterval(tick, MORPH_STEP_MS);
  }
}

/**
 * Движок «жидких» программных переходов цвета и яркости по BLE v1.9.0 (Continuous State Morpher):
 * — Всегда хранит точный вещественный вектор последнего вывода `currentColor` + `currentBrightness`;
 * — ~33 Гц OKLab-интерполяция по C²-кривой `smootherstep(t)` без рывков на старте и финише;
 * — Быстрый бесшовный перехват с текущей промежуточной точки при новом тапе, драге или смене режима.
 */
export class ColorTransitionEngine {
  private currentColor: FloatRgb = { r: 235, g: 132, b: 52 };
  private currentBrightness = 82;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onCompleteCb: (() => void) | null = null;
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  getCurrentState(): { color: RgbColor; brightness: number } {
    return {
      color: {
        r: clampByte(this.currentColor.r),
        g: clampByte(this.currentColor.g),
        b: clampByte(this.currentColor.b),
      },
      brightness: clampPercent(this.currentBrightness, 0, 100),
    };
  }

  getCurrentFloatState(): { colorFloat: FloatRgb; brightnessFloat: number } {
    return {
      colorFloat: { ...this.currentColor },
      brightnessFloat: this.currentBrightness,
    };
  }

  /** Фиксирует последний фактически отправленный поток (Динамика, Музыка, драг) без отмены логики снаружи */
  trackLiveOutput(colorFloat: FloatRgb, brightnessFloat: number): void {
    this.currentColor = { r: colorFloat.r, g: colorFloat.g, b: colorFloat.b };
    this.currentBrightness = Math.max(0, Math.min(100, brightnessFloat));
  }

  snap(color: FloatRgb, brightness: number): void {
    this.cancel();
    this.currentColor = { r: color.r, g: color.g, b: color.b };
    this.currentBrightness = Math.max(0, Math.min(100, brightness));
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

  transitionTo(
    targetColor: FloatRgb,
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
    const endBr = Math.max(0, Math.min(100, targetBrightness));

    const startColor = { ...this.currentColor };
    const startBr = this.currentBrightness;

    const colorDelta = Math.max(
      Math.abs(endColor.r - startColor.r),
      Math.abs(endColor.g - startColor.g),
      Math.abs(endColor.b - startColor.b),
    );
    const brDelta = Math.abs(endBr - startBr);

    if (durationMs <= 0 || (colorDelta <= 1.2 && brDelta <= 0.4)) {
      this.currentColor = { ...endColor };
      this.currentBrightness = endBr;
      callbacks.onFrame({
        color: endColor,
        colorFloat: { ...endColor },
        brightness: clampPercent(endBr, 0, 100),
        brightnessFloat: endBr,
        isFinal: true,
      });
      callbacks.onComplete?.();
      return;
    }

    const startedAt = this.nowFn();
    this.onCompleteCb = callbacks.onComplete ?? null;
    const useSmootherstep = durationMs >= 140;

    const tick = () => {
      const elapsed = this.nowFn() - startedAt;
      const rawT = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = useSmootherstep ? smootherstep(rawT) : easeOutCubic(rawT);

      const frameFloat =
        rawT >= 1 ? { ...endColor } : interpolateOklabFloat(startColor, endColor, eased);
      const frameBrFloat = rawT >= 1 ? endBr : startBr + (endBr - startBr) * eased;

      this.currentColor = frameFloat;
      this.currentBrightness = frameBrFloat;

      const isFinal = rawT >= 1;
      callbacks.onFrame({
        color: {
          r: clampByte(frameFloat.r),
          g: clampByte(frameFloat.g),
          b: clampByte(frameFloat.b),
        },
        colorFloat: frameFloat,
        brightness: clampPercent(frameBrFloat, 0, 100),
        brightnessFloat: frameBrFloat,
        isFinal,
      });

      if (isFinal) {
        const done = this.onCompleteCb;
        this.cancel();
        done?.();
      }
    };

    this.timer = setInterval(tick, STEP_MS);
  }
}
