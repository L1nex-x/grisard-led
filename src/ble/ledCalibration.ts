import { clampByte, clampPercent } from './channelOrder';
import type { FloatRgb, LedCalibrationConfig, LedCalibrationProfile, RgbColor } from './types';

export interface CalibrationProfileMeta {
  id: LedCalibrationProfile;
  label: string;
  shortLabel: string;
  description: string;
}

export const CALIBRATION_PROFILES: readonly CalibrationProfileMeta[] = [
  {
    id: 'grisard-rgb',
    label: 'Grisard RGB (Авто)',
    shortLabel: 'Grisard',
    description: 'Гамма 2.15, коррекция зелёного и плавный выход из нижнего ШИМ 5050 RGB',
  },
  {
    id: 'discrete-2835',
    label: '2835 / Раздельные диоды',
    shortLabel: '2835',
    description: 'Усиленная коррекция смешения и аккуратные чистые комбинации R/G/B',
  },
  {
    id: 'raw',
    label: 'Чистый RAW',
    shortLabel: 'RAW',
    description: 'Отправка исходных RGB-байт без гаммы (учитывается только баланс R/G/B)',
  },
] as const;

export const DEFAULT_CALIBRATION_CONFIG: LedCalibrationConfig = {
  profile: 'grisard-rgb',
  balance: { r: 100, g: 100, b: 100 },
};

/**
 * Перцептивно расширенная карта угла цветового круга (0..360°) -> HSV Hue (0..360°):
 * тёплая зона (красный -> янтарь -> золото) занимает ~108° дуги.
 */
const HUE_WARP_STOPS: ReadonlyArray<readonly [angleDeg: number, hueDeg: number]> = [
  [0, 0],
  [54, 24],
  [108, 52],
  [152, 120],
  [196, 178],
  [252, 234],
  [308, 286],
  [360, 360],
];

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function warpedAngleToHue(angleDeg: number): number {
  const a = normalizeDeg(angleDeg);
  for (let i = 0; i < HUE_WARP_STOPS.length - 1; i += 1) {
    const [a0, h0] = HUE_WARP_STOPS[i];
    const [a1, h1] = HUE_WARP_STOPS[i + 1];
    if (a >= a0 && a <= a1) {
      const t = (a - a0) / Math.max(1e-6, a1 - a0);
      return normalizeDeg(h0 + t * (h1 - h0));
    }
  }
  return a;
}

export function hueToWarpedAngle(hueDeg: number): number {
  const h = normalizeDeg(hueDeg);
  for (let i = 0; i < HUE_WARP_STOPS.length - 1; i += 1) {
    const [a0, h0] = HUE_WARP_STOPS[i];
    const [a1, h1] = HUE_WARP_STOPS[i + 1];
    if (h >= h0 && h <= h1) {
      const t = (h - h0) / Math.max(1e-6, h1 - h0);
      return normalizeDeg(a0 + t * (a1 - a0));
    }
  }
  return h;
}

export const SPECTRUM_POLE_ANGLES: readonly number[] = [0, 54, 108, 152, 196, 252, 308];

const PWM_DEADZONE_FLOOR = 14;

/**
 * Статическая кривая для дискретных команд (100% обратная совместимость с калибровкой Grisard).
 */
function applyGammaAndPwmFloor(linear01: number, gamma: number, minPwm: number): number {
  const clamped = Math.max(0, Math.min(1, linear01));
  if (clamped <= 0.004) return 0;
  const curved = clamped ** gamma;
  if (curved < 0.012) return 0;
  return minPwm + curved * (255 - minPwm);
}

/**
 * Гладкая нижняя кривая выхода из ШИМ (smooth toe curve) для «жидких» потоковых переливов v1.7.0:
 * — Устраняет ступенчатый прыжок `0 -> 14` на медленных затуханиях и тёмных градиентах;
 * — При `curved <= 0.0015` уходит в чистый `0` (без паразитного свечения слабых каналов);
 * — На нижнем участке `0.0015..0.065` идёт непрерывный гладкий подъём (smoothstep) до точки сопряжения,
 *   затем плавная гамма-кривая до 255 без излома производной.
 */
export function applySmoothToeChannelFloat(linear01: number, gamma: number, toeKnee = 14): number {
  const clamped = Math.max(0, Math.min(1, linear01));
  if (clamped <= 0.003) return 0;
  const curved = clamped ** gamma;
  if (curved <= 0.0015) return 0;

  const kneeX = 0.065;
  const kneeY = toeKnee + kneeX * (255 - toeKnee);
  if (curved < kneeX) {
    const u = (curved - 0.0015) / (kneeX - 0.0015);
    // Гладкая S-кривая 3u² - 2u³ с мягким нижним стартом: монотонный выход 0 -> 1 -> 2 -> ... -> kneeY
    const smooth = u * u * (3 - 2 * u);
    return kneeY * (0.25 * u + 0.75 * smooth);
  }
  return toeKnee + curved * (255 - toeKnee);
}

function computeAdjustedNormalized(
  rgb: FloatRgb,
  config: LedCalibrationConfig,
): { rAdj: number; gAdj: number; bAdj: number; isDiscrete: boolean; isRaw: boolean } {
  const balR = Math.max(0.5, Math.min(1, config.balance.r / 100));
  const balG = Math.max(0.5, Math.min(1, config.balance.g / 100));
  const balB = Math.max(0.5, Math.min(1, config.balance.b / 100));

  const rn = Math.max(0, Math.min(255, rgb.r)) / 255;
  const gn = Math.max(0, Math.min(255, rgb.g)) / 255;
  const bn = Math.max(0, Math.min(255, rgb.b)) / 255;

  if (config.profile === 'raw') {
    return { rAdj: rn * balR, gAdj: gn * balG, bAdj: bn * balB, isDiscrete: false, isRaw: true };
  }

  const isDiscrete = config.profile === 'discrete-2835';
  const baseGainR = 1.0;
  let baseGainG = isDiscrete ? 0.68 : 0.74;
  let baseGainB = isDiscrete ? 0.64 : 0.72;

  const warmthFactor = rn > 0.45 && gn > 0.15 && rn >= gn ? Math.min(1, (rn - bn) * 1.15) : 0;
  if (warmthFactor > 0) {
    baseGainG *= 1 - warmthFactor * (isDiscrete ? 0.16 : 0.12);
    baseGainB *= 1 - warmthFactor * 0.1;
  }

  let rAdj = rn;
  let gAdj = gn;
  let bAdj = bn;
  if (isDiscrete) {
    const maxC = Math.max(rAdj, gAdj, bAdj);
    const minC = Math.min(rAdj, gAdj, bAdj);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    if (sat > 0.55) {
      if (rAdj < maxC * 0.14) rAdj = 0;
      if (gAdj < maxC * 0.14) gAdj = 0;
      if (bAdj < maxC * 0.14) bAdj = 0;
    }
  }

  return {
    rAdj: rAdj * baseGainR * balR,
    gAdj: gAdj * baseGainG * balG,
    bAdj: bAdj * baseGainB * balB,
    isDiscrete,
    isRaw: false,
  };
}

/**
 * Статическая аппаратная калибровка экранного цвета под Grisard Electric 20 м RGB (0..255).
 */
export function calibrateRgbForLed(rgb: RgbColor, config: LedCalibrationConfig): RgbColor {
  const { rAdj, gAdj, bAdj, isDiscrete, isRaw } = computeAdjustedNormalized(rgb, config);
  if (isRaw) {
    return {
      r: clampByte(rAdj * 255),
      g: clampByte(gAdj * 255),
      b: clampByte(bAdj * 255),
    };
  }
  const gamma = isDiscrete ? 2.3 : 2.15;
  const floor = isDiscrete ? 16 : PWM_DEADZONE_FLOOR;
  return {
    r: clampByte(applyGammaAndPwmFloor(rAdj, gamma, floor)),
    g: clampByte(applyGammaAndPwmFloor(gAdj, gamma, floor)),
    b: clampByte(applyGammaAndPwmFloor(bAdj, gamma, floor)),
  };
}

/**
 * Дробный потоковый тракт v1.7.0 (float -> float до самого последнего байта):
 * Считает калибровку, smooth toe-кривую и масштабирование яркости (0..100%) с полной точностью double,
 * и выполняет единственное округление в самом конце перед записью в атомарный BLE-пакет.
 */
export function calibrateAtomicStreamBytes(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
  brightnessPct: number,
): RgbColor {
  const brFactor = Math.max(0, Math.min(1, brightnessPct / 100));
  if (brFactor <= 0.0001) {
    return { r: 0, g: 0, b: 0 };
  }

  const { rAdj, gAdj, bAdj, isDiscrete, isRaw } = computeAdjustedNormalized(rgbFloat, config);

  let rf: number;
  let gf: number;
  let bf: number;

  if (isRaw) {
    rf = rAdj * 255 * brFactor;
    gf = gAdj * 255 * brFactor;
    bf = bAdj * 255 * brFactor;
  } else {
    const gamma = isDiscrete ? 2.3 : 2.15;
    const knee = isDiscrete ? 16 : PWM_DEADZONE_FLOOR;
    // Перцептивно плавное масштабирование яркости в линейном домене перед финальным округлением
    const perceptualBr = brFactor ** 1.35;
    rf = applySmoothToeChannelFloat(rAdj, gamma, knee) * perceptualBr;
    gf = applySmoothToeChannelFloat(gAdj, gamma, knee) * perceptualBr;
    bf = applySmoothToeChannelFloat(bAdj, gamma, knee) * perceptualBr;
  }

  const outR = clampByte(rf);
  const outG = clampByte(gf);
  const outB = clampByte(bf);

  // Если запрошена ненулевая яркость и исходный цвет не чёрный — не даём ленте полностью погаснуть
  if (
    outR === 0 &&
    outG === 0 &&
    outB === 0 &&
    brightnessPct >= 1 &&
    (rgbFloat.r > 1 || rgbFloat.g > 1 || rgbFloat.b > 1)
  ) {
    const maxCh = Math.max(rf, gf, bf);
    return {
      r: rf === maxCh ? 1 : 0,
      g: gf === maxCh ? 1 : 0,
      b: bf === maxCh ? 1 : 0,
    };
  }

  return { r: outR, g: outG, b: outB };
}

export function getStreamPacingBounds(mode: 'standard' | 'ultra' | 'adaptive'): {
  minMs: number;
  baseMs: number;
  maxMs: number;
  adaptive: boolean;
} {
  if (mode === 'standard') {
    return { minMs: 50, baseMs: 50, maxMs: 56, adaptive: false };
  }
  if (mode === 'adaptive') {
    return { minMs: 28, baseMs: 28, maxMs: 54, adaptive: true };
  }
  // 'ultra' по умолчанию: 30 Гц (32 мс) с мягкой самозащитой до 52 мс при лаге GATT
  return { minMs: 32, baseMs: 32, maxMs: 52, adaptive: true };
}

export { clampPercent };
