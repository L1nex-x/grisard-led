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
    label: 'Стандарт 5050 RGB',
    shortLabel: '5050 RGB',
    description: 'Гамма 2.15, баланс зелёного и защита оттенка на низкой яркости',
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

export const DEFAULT_TURN_ON_FLOOR_G = 4;
export const DEFAULT_TURN_ON_FLOOR_B = 5;
export const MIN_TURN_ON_FLOOR = 0;
export const MAX_TURN_ON_FLOOR = 15;

export const DEFAULT_CALIBRATION_CONFIG: LedCalibrationConfig = {
  profile: 'grisard-rgb',
  balance: { r: 100, g: 100, b: 100 },
  staticDimming: 'software',
  turnOnFloorG: DEFAULT_TURN_ON_FLOOR_G,
  turnOnFloorB: DEFAULT_TURN_ON_FLOOR_B,
};

/** Извлекает безопасные значения физических порогов зажигания диодов (0..15) */
export function resolveTurnOnFloors(config: LedCalibrationConfig): {
  floorR: number;
  floorG: number;
  floorB: number;
} {
  if (config.profile === 'raw') {
    return { floorR: 0, floorG: 0, floorB: 0 };
  }
  const rawG =
    typeof config.turnOnFloorG === 'number' && Number.isFinite(config.turnOnFloorG)
      ? config.turnOnFloorG
      : DEFAULT_TURN_ON_FLOOR_G;
  const rawB =
    typeof config.turnOnFloorB === 'number' && Number.isFinite(config.turnOnFloorB)
      ? config.turnOnFloorB
      : DEFAULT_TURN_ON_FLOOR_B;
  return {
    floorR: 1,
    floorG: Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(rawG))),
    floorB: Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(rawB))),
  };
}

/**
 * Порог низкой программной яркости (%), используемый для отсечения слабого 3-го паразитного канала.
 */
export const LOW_BRIGHTNESS_CHROMATIC_THRESHOLD = 28;

/**
 * Гладкая C∞-периодическая карта угла диска (0..360°) -> HSV Hue (0..360°) v1.8.0:
 *   H(θ) = θ - 22·sin(θ) - 5·sin(2θ)  (mod 360°)
 * — Нулевой разрыв производной на границе 359° -> 0° -> 1° (одинаковый нежный шаг ~0.44°/deg);
 * — Малиново-розовая дуга (300°..360°) и тёплая янтарная дуга (0°..95°) плавно расширены;
 * — Строго монотонна всюду: min H'(θ) = 1 - 22·π/180 - 10·π/180 ≈ 0.4415 > 0.
 * 1-к-1 синхронизирована с LedProtocolCodec.java и 72-стопным градиентом LightStage.tsx.
 */
const WARP_A1_DEG = 22.0;
const WARP_A2_DEG = 5.0;
const DEG_TO_RAD = Math.PI / 180;
const WARP_C1_RAD = WARP_A1_DEG * DEG_TO_RAD;
const WARP_C2_RAD = 2.0 * WARP_A2_DEG * DEG_TO_RAD;

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function warpedAngleToHue(angleDeg: number): number {
  const a = normalizeDeg(angleDeg);
  const rad = a * DEG_TO_RAD;
  const h = a - WARP_A1_DEG * Math.sin(rad) - WARP_A2_DEG * Math.sin(2 * rad);
  return normalizeDeg(h);
}

/** Точная обратная функция (метод Ньютона, 6 итераций, погрешность < 1e-9°, 0 аллокаций) */
export function hueToWarpedAngle(hueDeg: number): number {
  const target = normalizeDeg(hueDeg);
  let theta = target;
  for (let i = 0; i < 6; i += 1) {
    const rad = theta * DEG_TO_RAD;
    const f = theta - WARP_A1_DEG * Math.sin(rad) - WARP_A2_DEG * Math.sin(2 * rad) - target;
    const df = 1.0 - WARP_C1_RAD * Math.cos(rad) - WARP_C2_RAD * Math.cos(2 * rad);
    theta -= f / Math.max(0.2, df);
  }
  return normalizeDeg(theta);
}

/** 7 ключевых спектральных полюсов (красный, оранжевый, золото, зелёный, циан, синий, пурпурный) */
export const SPECTRUM_POLE_ANGLES: readonly number[] = [0, 28, 56, 120, 180, 236, 300].map((h) =>
  hueToWarpedAngle(h),
);

/** Дробный HSV (0..360, 0..100, 0..100) -> FloatRgb (0..255 double) без промежуточного округления */
export function hsvToFloatRgb(h: number, s: number, v: number): FloatRgb {
  const hh = normalizeDeg(h);
  const ss = Math.max(0, Math.min(100, s)) / 100;
  const vv = Math.max(0, Math.min(100, v)) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hh < 60) [r1, g1, b1] = [c, x, 0];
  else if (hh < 120) [r1, g1, b1] = [x, c, 0];
  else if (hh < 180) [r1, g1, b1] = [0, c, x];
  else if (hh < 240) [r1, g1, b1] = [0, x, c];
  else if (hh < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: (r1 + m) * 255,
    g: (g1 + m) * 255,
    b: (b1 + m) * 255,
  };
}

/**
 * Гладкая нижняя кривая выхода из ШИМ (smooth toe curve v1.8.1):
 * — Исключает резкий обрыв `17 -> 0` (причину мёртвой зоны 338°..360° на RGB-круге в v1.8.0);
 * — Непрерывно и монотонно ведёт канал до 1 и 0 вплоть до самого края спектра.
 */
export function applySmoothToeChannelFloat(linear01: number, gamma: number, toeKnee = 14): number {
  const clamped = Math.max(0, Math.min(1, linear01));
  if (clamped <= 0.002) return 0;
  const curved = clamped ** gamma;
  if (curved <= 0.0005) return 0;

  const kneeX = 0.065;
  const kneeY = toeKnee + kneeX * (255 - toeKnee);
  if (curved < kneeX) {
    const u = (curved - 0.0005) / (kneeX - 0.0005);
    const smooth = u * u * (3 - 2 * u);
    return Math.max(1, kneeY * (0.55 * u + 0.45 * smooth));
  }
  return toeKnee + curved * (255 - toeKnee);
}

function computeAdjustedNormalized(
  rgb: FloatRgb,
  config: LedCalibrationConfig,
): {
  rAdj: number;
  gAdj: number;
  bAdj: number;
  roseWeight: number;
  isDiscrete: boolean;
  isRaw: boolean;
} {
  const balR = Math.max(0.5, Math.min(1, config.balance.r / 100));
  const balG = Math.max(0.5, Math.min(1, config.balance.g / 100));
  const balB = Math.max(0.5, Math.min(1, config.balance.b / 100));

  const rn = Math.max(0, Math.min(255, rgb.r)) / 255;
  const gn = Math.max(0, Math.min(255, rgb.g)) / 255;
  const bn = Math.max(0, Math.min(255, rgb.b)) / 255;

  if (config.profile === 'raw') {
    return {
      rAdj: rn * balR,
      gAdj: gn * balG,
      bAdj: bn * balB,
      roseWeight: 0,
      isDiscrete: false,
      isRaw: true,
    };
  }

  const isDiscrete = config.profile === 'discrete-2835';
  const baseGainR = 1.0;
  let baseGainG = isDiscrete ? 0.66 : 0.72;
  let baseGainB = isDiscrete ? 0.62 : 0.68;

  // Деликатная компенсация красно-розово-малиновой дуги (300°..360°) без перебора синего
  const roseWeight =
    rn > 0.35 && rn > gn
      ? Math.max(0, Math.min(1, ((rn - gn) / Math.max(0.01, rn)) * Math.min(1, (rn - 0.35) / 0.35)))
      : 0;

  // Тёплая зона (красный/оранжевый/янтарь/тёплый белый): приглушаем паразитный зелёный и синий
  const warmthFactor = rn > 0.45 && gn > 0.12 && rn >= gn ? Math.min(1, (rn - bn) * 1.15) : 0;
  if (warmthFactor > 0) {
    baseGainG *= 1 - warmthFactor * (isDiscrete ? 0.18 : 0.14);
    baseGainB *= 1 - warmthFactor * 0.12;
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

  // При двух сильных каналах отсекаем микроскопическую 3-ю примесь (<7% от ведущего),
  // например B=14 в Морковном (255,88,14) или R=12 в Бирюзовом (12,208,214)
  const maxIn = Math.max(rgb.r, rgb.g, rgb.b);
  if (maxIn > 0.5) {
    const strongThreshold = maxIn * 0.18;
    const strongCount =
      (rgb.r >= strongThreshold ? 1 : 0) +
      (rgb.g >= strongThreshold ? 1 : 0) +
      (rgb.b >= strongThreshold ? 1 : 0);
    if (strongCount >= 2) {
      const weakCutoff = maxIn * 0.07;
      if (rgb.r < weakCutoff) rAdj = 0;
      if (rgb.g < weakCutoff) gAdj = 0;
      if (rgb.b < weakCutoff) bAdj = 0;
    }
  }

  return {
    rAdj: rAdj * baseGainR * balR,
    gAdj: gAdj * baseGainG * balG,
    bAdj: bAdj * baseGainB * balB,
    roseWeight,
    isDiscrete,
    isRaw: false,
  };
}

/**
 * Идеальный откалиброванный дробный вектор на 100% яркости (1-к-1 с LedProtocolCodec.java v1.8.3).
 * Без плоской добавки +floor и без задирания G/B на оттенках красного!
 */
export function computeCalibratedBaseFloat(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
): FloatRgb {
  const { rAdj, gAdj, bAdj, roseWeight, isDiscrete, isRaw } = computeAdjustedNormalized(
    rgbFloat,
    config,
  );
  if (isRaw) {
    return {
      r: Math.max(0, Math.min(255, rAdj * 255)),
      g: Math.max(0, Math.min(255, gAdj * 255)),
      b: Math.max(0, Math.min(255, bAdj * 255)),
    };
  }
  const baseGamma = isDiscrete ? 2.25 : 2.15;
  const gammaB = baseGamma - 0.55 * roseWeight;
  return {
    r: rAdj > 0.002 ? Math.max(0, Math.min(1, rAdj)) ** baseGamma * 255 : 0,
    g: gAdj > 0.002 ? Math.max(0, Math.min(1, gAdj)) ** baseGamma * 255 : 0,
    b: bAdj > 0.002 ? Math.max(0, Math.min(1, bAdj)) ** gammaB * 255 : 0,
  };
}

/**
 * Пропорциональная калибровка с ЖЁСТКИМ ИНВАРИАНТОМ пропорции R:G:B (v1.8.3, 1-к-1 с LedProtocolCodec.java):
 * — Никакой плоской добавки `+floor` к одному каналу — при необходимости весь вектор (R,G,B)
 *   поднимается целиком на общий скаляр `lift`, сохраняя точное отношение R:G:B;
 * — Если канал не значимый (base_c < 18 или base_c / baseMax < 0.08), остаётся строго пропорциональным;
 * — Финальный Post-Round Ratio Guard гарантирует `out_c / outMax <= (base_c / baseMax) * 1.15`,
 *   поэтому оттенки красного НИКОГДА не превращаются в зелёный или синий ни на какой яркости 1–100%!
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

  const base = computeCalibratedBaseFloat(rgbFloat, config);
  const baseMax = Math.max(base.r, base.g, base.b);
  if (baseMax <= 0.05) {
    return { r: 0, g: 0, b: 0 };
  }

  if (config.profile === 'raw') {
    const rf = base.r * brFactor;
    const gf = base.g * brFactor;
    const bf = base.b * brFactor;
    const outR = clampByte(rf);
    const outG = clampByte(gf);
    const outB = clampByte(bf);
    if (outR === 0 && outG === 0 && outB === 0 && brightnessPct >= 1) {
      const m = Math.max(rf, gf, bf);
      return { r: rf === m ? 1 : 0, g: gf === m ? 1 : 0, b: bf === m ? 1 : 0 };
    }
    return { r: outR, g: outG, b: outB };
  }

  const { floorG, floorB } = resolveTurnOnFloors(config);
  const scale = brFactor ** 1.2;
  const rawR = base.r * scale;
  const rawG = base.g * scale;
  const rawB = base.b * scale;
  const rawMax = Math.max(rawR, rawG, rawB);

  // Пропорциональный подъём ВСЕГО вектора целиком только для значимых вторичных каналов (base >= 18 и >= 8%)
  let neededLift = 1.0;
  if (floorG > 0 && base.g >= 18 && base.g / baseMax >= 0.08 && rawG > 0 && rawG < floorG) {
    neededLift = Math.max(neededLift, floorG / rawG);
  }
  if (floorB > 0 && base.b >= 18 && base.b / baseMax >= 0.08 && rawB > 0 && rawB < floorB) {
    neededLift = Math.max(neededLift, floorB / rawB);
  }

  let lift = 1.0;
  if (neededLift > 1.0 && rawMax > 0.001) {
    const noClipMaxLift = 255.0 / rawMax;
    const softPeakCap = Math.min(255.0, Math.max(rawMax * 2.5, 18.0 + brightnessPct * 2.4));
    lift = Math.max(1.0, Math.min(neededLift, noClipMaxLift, softPeakCap / rawMax));
  }

  let outR = clampByte(rawR * lift);
  let outG = clampByte(rawG * lift);
  let outB = clampByte(rawB * lift);

  if (
    outR === 0 &&
    outG === 0 &&
    outB === 0 &&
    brightnessPct >= 1 &&
    (rgbFloat.r > 1 || rgbFloat.g > 1 || rgbFloat.b > 1)
  ) {
    return {
      r: base.r === baseMax ? 1 : 0,
      g: base.g === baseMax ? 1 : 0,
      b: base.b === baseMax ? 1 : 0,
    };
  }

  // Жёсткий Post-Round Ratio Guard: ни один недоминирующий канал не может превысить базовую долю > 1.15x
  const outMax = Math.max(outR, outG, outB);
  if (outMax > 0) {
    if (base.r < baseMax && outR > 0) {
      const capR = Math.floor(outMax * (base.r / baseMax) * 1.15 + 1e-9);
      if (outR > capR) outR = Math.max(0, capR);
    }
    if (base.g < baseMax && outG > 0) {
      const capG = Math.floor(outMax * (base.g / baseMax) * 1.15 + 1e-9);
      if (outG > capG) outG = Math.max(0, capG);
    }
    if (base.b < baseMax && outB > 0) {
      const capB = Math.floor(outMax * (base.b / baseMax) * 1.15 + 1e-9);
      if (outB > capB) outB = Math.max(0, capB);
    }
  }

  return { r: outR, g: outG, b: outB };
}

/**
 * Статическая калибровка RGB на 100% яркости (идентична computeCalibratedBaseFloat).
 */
export function calibrateRgbForLed(rgb: RgbColor, config: LedCalibrationConfig): RgbColor {
  return calibrateAtomicStreamBytes(rgb, config, 100);
}

/**
 * Вычисляет реальные байты (R, G, B, BR), уходящие на ленту прямо сейчас (для живой телеметрии в DeviceSheet).
 */
export function computeEffectiveBlePreview(
  rgb: RgbColor,
  config: LedCalibrationConfig,
  brightnessPct: number,
): { sentRgb: RgbColor; hardwareBrightness: number; effectiveRgb: RgbColor } {
  if ((config.staticDimming ?? 'software') === 'hardware') {
    return computeHardwarePrecompensatedCommand(rgb, config, brightnessPct);
  }
  const eff = calibrateAtomicStreamBytes(rgb, config, brightnessPct);
  return { sentRgb: eff, hardwareBrightness: 100, effectiveRgb: eff };
}

/**
 * Предкомпенсация для аппаратного регистра яркости ELK-BLEDOM (`7E 00 01 BR`):
 * контроллер считает `effective_c = floor(sent_c * BR / 100)`.
 * Подбирает `sent_c = min(255, ceil(eff_c / (brUsed / 100)))` и минимально достаточный `brUsed >= br`,
 * чтобы `floor(sent_c * brUsed / 100) >= eff_c` БЕЗ обрезки и БЕЗ гашения G/B ниже порога зажигания!
 */
export function computeHardwarePrecompensatedCommand(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
  brightnessPct: number,
): { sentRgb: RgbColor; hardwareBrightness: number; effectiveRgb: RgbColor } {
  const targetBr = clampPercent(brightnessPct, 1, 100);
  const eff = calibrateAtomicStreamBytes(rgbFloat, config, targetBr);
  const peakEff = Math.max(eff.r, eff.g, eff.b);
  if (peakEff === 0) {
    return { sentRgb: { r: 0, g: 0, b: 0 }, hardwareBrightness: targetBr, effectiveRgb: eff };
  }

  // Минимальный BR (%), при котором peakEff / (BR / 100) <= 255 без клиппинга
  const minBrNoClip = Math.min(100, Math.max(1, Math.ceil((peakEff * 100) / 255)));
  const hardwareBrightness = Math.max(targetBr, minBrNoClip);
  const ratio = hardwareBrightness / 100;

  const precomp = (ch: number): number => {
    if (ch <= 0) return 0;
    let s = Math.min(255, Math.ceil(ch / ratio));
    // Защита от floor(s * BR / 100) < ch из-за целочисленного деления внутри контроллера
    while (s < 255 && Math.floor((s * hardwareBrightness) / 100) < ch) {
      s += 1;
    }
    return s;
  };

  return {
    sentRgb: { r: precomp(eff.r), g: precomp(eff.g), b: precomp(eff.b) },
    hardwareBrightness,
    effectiveRgb: eff,
  };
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
  return { minMs: 32, baseMs: 32, maxMs: 52, adaptive: true };
}

export { clampPercent };
