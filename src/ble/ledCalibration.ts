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

export const DEFAULT_CALIBRATION_CONFIG: LedCalibrationConfig = {
  profile: 'grisard-rgb',
  balance: { r: 100, g: 100, b: 100 },
  staticDimming: 'hardware',
};

/**
 * Порог низкой программной яркости (%), ниже которого в потоковых режимах и программном димминге
 * включается усиленная Chromaticity-Locked защита от гашения зелёного/синего диодов (Vf ~3.1В).
 * В статике ELK-BLEDOM с аппаратной яркостью (`staticDimming: 'hardware'`) НЕ применяется —
 * регистр 7E 00 01 BR работает непрерывно на всём диапазоне 1%..100%.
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

const PWM_DEADZONE_FLOOR = 14;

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
  let baseGainG = isDiscrete ? 0.68 : 0.74;
  let baseGainB = isDiscrete ? 0.64 : 0.72;

  // Гладкий C∞-вес красно-малиново-розовой дуги (300°..360°):
  // равен 1.0 при rn=1, gn=0 и плавно затухает к белому центру или оранжевому сектору (0 шва на 0°/360°)
  const roseWeight =
    rn > 0.35 && rn > gn
      ? Math.max(0, Math.min(1, ((rn - gn) / Math.max(0.01, rn)) * Math.min(1, (rn - 0.35) / 0.35)))
      : 0;

  // На красно-розовой дуге синий диод (Vf ~3.1В) на фоне доминантного красного требует мягкой компенсации,
  // чтобы малиновый, рубиновый и вишнёвый плавно доходили до самой точки 0° (без красного провала)
  if (roseWeight > 0 && bn > 0.002) {
    const roseTargetB = isDiscrete ? 0.8 : 0.88;
    baseGainB += (roseTargetB - baseGainB) * roseWeight;
  }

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
    roseWeight,
    isDiscrete,
    isRaw: false,
  };
}

/**
 * Статическая аппаратная калибровка экранного цвета под 5050/2835 RGB (0..255) v1.8.1:
 * — Без обрыва `17 -> 0`: использует гладкую toe-кривую;
 * — На красно-малиновой дуге (`roseWeight`) смягчает гамму синего канала (2.15 -> 1.43),
 *   выравнивая физический переход маджента -> розовый -> малина -> рубин -> вишня -> красный.
 */
export function calibrateRgbForLed(rgb: RgbColor, config: LedCalibrationConfig): RgbColor {
  const { rAdj, gAdj, bAdj, roseWeight, isDiscrete, isRaw } = computeAdjustedNormalized(
    rgb,
    config,
  );
  if (isRaw) {
    return {
      r: clampByte(rAdj * 255),
      g: clampByte(gAdj * 255),
      b: clampByte(bAdj * 255),
    };
  }
  const baseGamma = isDiscrete ? 2.3 : 2.15;
  const gammaB = baseGamma - roseWeight * 0.88;
  const knee = isDiscrete ? 16 : PWM_DEADZONE_FLOOR;
  return {
    r: clampByte(applySmoothToeChannelFloat(rAdj, baseGamma, knee)),
    g: clampByte(applySmoothToeChannelFloat(gAdj, baseGamma, knee)),
    b: clampByte(applySmoothToeChannelFloat(bAdj, gammaB, knee)),
  };
}

/**
 * Дробный программный тракт v1.8.1 (Динамика, Музыка, плавные переходы, Triones/Zengge и режим «Программная»):
 * — На низкой яркости (< 30%) смягчает гамму (<= 1.32) и использует мягкую кривую `br^1.08`;
 * — Учитывает физическую разницу прямого напряжения диодов на 20-метровой RGB-ленте
 *   (R ~1.9В -> min 3, G/B ~3.1В -> min 10/11), пропорционально удерживая R:G:B выше порога гашения.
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

  const { rAdj, gAdj, bAdj, roseWeight, isDiscrete, isRaw } = computeAdjustedNormalized(
    rgbFloat,
    config,
  );
  const maxAdj = Math.max(rAdj, gAdj, bAdj);
  if (maxAdj <= 0.003) {
    return { r: 0, g: 0, b: 0 };
  }

  let rf: number;
  let gf: number;
  let bf: number;

  if (isRaw) {
    rf = rAdj * 255 * brFactor;
    gf = gAdj * 255 * brFactor;
    bf = bAdj * 255 * brFactor;
  } else {
    const baseGamma = isDiscrete ? 2.3 : 2.15;
    const lowGamma = isDiscrete ? 1.38 : 1.3;
    const knee = isDiscrete ? 16 : PWM_DEADZONE_FLOOR;

    // Плавное смягчение гаммы ниже 30% яркости — сохраняет точность вторичных каналов G и B
    const lowT = Math.max(0, Math.min(1, (30 - brightnessPct) / 29));
    const smoothLow = lowT * lowT * (3 - 2 * lowT);
    const effGamma = baseGamma - (baseGamma - lowGamma) * smoothLow;
    const effGammaB = Math.max(1.22, effGamma - roseWeight * (0.88 * (1 - 0.55 * smoothLow)));

    // Мягкая перцептивная кривая яркости (без провала G/B ниже порога зажигания на 5..27%)
    const perceptualBr = brFactor ** 1.08;
    rf = applySmoothToeChannelFloat(rAdj, effGamma, knee) * perceptualBr;
    gf = applySmoothToeChannelFloat(gAdj, effGamma, knee) * perceptualBr;
    bf = applySmoothToeChannelFloat(bAdj, effGammaB, knee) * perceptualBr;
  }

  // Chromaticity-Locked Low-End Protection: на низкой программной яркости (< 28%) активные каналы
  // исходного цвета (доля >= 8% от ведущего) удерживаются выше реального порога зажигания 20м RGB-ленты!
  if (brightnessPct >= 1 && brightnessPct < LOW_BRIGHTNESS_CHROMATIC_THRESHOLD) {
    const maxIn = Math.max(rgbFloat.r, rgbFloat.g, rgbFloat.b);
    const activeCutoff = maxIn * 0.08;
    const rActive = rgbFloat.r >= activeCutoff;
    const gActive = rgbFloat.g >= activeCutoff;
    const bActive = rgbFloat.b >= activeCutoff;

    // Неактивные примесные каналы (<8% от ведущего) обнуляем до пропорционального подъёма,
    // чтобы паразитный R=1 не пачкал чистый бирюзовый/синий/зелёный на 1..5% яркости
    if (!isRaw) {
      if (!rActive) rf = 0;
      if (!gActive) gf = 0;
      if (!bActive) bf = 0;
    }

    // Реальный физический порог зажигания 20-метровой 5050 RGB-ленты: R (~1.9В) = 3, G/B (~3.1В) = 10/11
    const minR = isRaw ? 1.0 : 3.0;
    const minG = isRaw ? 1.0 : 10.0;
    const minB = isRaw ? 1.0 : 11.0;

    // Пропорциональный подъём всего вектора R:G:B для сохранения оттенка
    let neededScale = 1.0;
    if (rActive && rf > 0.0001 && rf < minR) neededScale = Math.max(neededScale, minR / rf);
    if (gActive && gf > 0.0001 && gf < minG) neededScale = Math.max(neededScale, minG / gf);
    if (bActive && bf > 0.0001 && bf < minB) neededScale = Math.max(neededScale, minB / bf);

    const curPeak = Math.max(rf, gf, bf);
    const maxPeakBudget = Math.max(curPeak, 38.0 + brFactor * 165.0);
    if (neededScale > 1.0 && curPeak > 0.0001) {
      const safeScale = Math.min(neededScale, maxPeakBudget / curPeak);
      rf *= safeScale;
      gf *= safeScale;
      bf *= safeScale;
    }

    // Финальный хроматический пол для активных каналов (G/B не гаснут на 20-метровой ленте)
    if (rActive && rf < minR) rf = minR;
    if (gActive && gf < minG) gf = minG;
    if (bActive && bf < minB) bf = minB;
  }

  const outR = clampByte(rf);
  const outG = clampByte(gf);
  const outB = clampByte(bf);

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
  return { minMs: 32, baseMs: 32, maxMs: 52, adaptive: true };
}

export { clampPercent };
