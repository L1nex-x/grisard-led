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

export const DEFAULT_TURN_ON_FLOOR_G = 12;
export const DEFAULT_TURN_ON_FLOOR_B = 13;
export const MIN_TURN_ON_FLOOR = 0;
export const MAX_TURN_ON_FLOOR = 28;

export const DEFAULT_CALIBRATION_CONFIG: LedCalibrationConfig = {
  profile: 'grisard-rgb',
  balance: { r: 100, g: 100, b: 100 },
  staticDimming: 'software',
  turnOnFloorG: DEFAULT_TURN_ON_FLOOR_G,
  turnOnFloorB: DEFAULT_TURN_ON_FLOOR_B,
};

/** Извлекает безопасные значения физических порогов зажигания диодов (0..28) */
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
  coralWeight: number;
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
      coralWeight: 0,
      isDiscrete: false,
      isRaw: true,
    };
  }

  const isDiscrete = config.profile === 'discrete-2835';
  const baseGainR = 1.0;
  let baseGainG = isDiscrete ? 0.68 : 0.74;
  let baseGainB = isDiscrete ? 0.64 : 0.72;

  // 1. Гладкий C∞-вес красно-вишнёво-малиновой дуги (300°..360°):
  //    защищает B от сжатия у Вишнёвого (255,0,24) и Кармина (255,0,44)
  const roseWeight =
    rn > 0.35 && rn > gn
      ? Math.max(0, Math.min(1, ((rn - gn) / Math.max(0.01, rn)) * Math.min(1, (rn - 0.35) / 0.35)))
      : 0;
  if (roseWeight > 0 && bn > 0.002) {
    const roseTargetB = isDiscrete ? 0.8 : 0.88;
    baseGainB += (roseTargetB - baseGainB) * roseWeight;
  }

  // 2. Гладкий вес красно-морковно-алой дуги (2°..38°, малый G при доминирующем R и малом B):
  //    не даёт гамме 2.15 сжигать G в ноль у Морковного (255,88,14) и Алого (255,26,0),
  //    плавно затухая к жёлтому (gn/rn >= 0.62), чтобы жёлтый и янтарь не зеленили!
  let coralWeight = 0;
  if (rn > 0.45 && gn > 0.002 && rn > bn) {
    const gRatio = gn / Math.max(0.01, rn);
    const bSuppression = Math.max(0, Math.min(1, (rn - bn) / Math.max(0.01, rn)));
    const lowGreenZone = Math.max(0, Math.min(1, (0.62 - gRatio) / 0.28));
    coralWeight = bSuppression * lowGreenZone * Math.min(1, (rn - 0.45) / 0.35);
  }

  const warmthFactor = rn > 0.45 && gn > 0.15 && rn >= gn ? Math.min(1, (rn - bn) * 1.15) : 0;
  if (warmthFactor > 0) {
    // На морковной дуге ослабляем урезание зелёного, сохраняя полное приглушение на жёлтом
    const greenTame = (isDiscrete ? 0.16 : 0.12) * (1 - coralWeight * 0.65);
    baseGainG *= 1 - warmthFactor * greenTame;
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
    coralWeight,
    isDiscrete,
    isRaw: false,
  };
}

/** Определяет активные каналы исходного цвета (Чистый красный -> строго G=0, B=0; Вишнёвый/Морковный -> оба активны) */
function resolveActiveChannels(
  rgbFloat: FloatRgb,
  isRaw: boolean,
): { rActive: boolean; gActive: boolean; bActive: boolean } {
  const maxIn = Math.max(rgbFloat.r, rgbFloat.g, rgbFloat.b);
  if (maxIn <= 0.5) return { rActive: false, gActive: false, bActive: false };
  if (isRaw) {
    return {
      rActive: rgbFloat.r > 0.5,
      gActive: rgbFloat.g > 0.5,
      bActive: rgbFloat.b > 0.5,
    };
  }

  // Единый гладкий порог на всём диапазоне 1%..100% (0 скачков на границе яркости):
  // отсекаем только СЛАБЫЙ 3-й примесный канал (<7% от ведущего при двух сильных),
  // например B=14 в Морковном (255,88,14) или R=12 в Бирюзовом (12,208,214) —
  // при этом единственный вторичный (B в Вишнёвом 255,0,24 или Кармине 255,0,44) всегда активен!
  const strongThreshold = maxIn * 0.18;
  const strongCount =
    (rgbFloat.r >= strongThreshold ? 1 : 0) +
    (rgbFloat.g >= strongThreshold ? 1 : 0) +
    (rgbFloat.b >= strongThreshold ? 1 : 0);
  const weakCutoff = strongCount >= 2 ? maxIn * 0.07 : 2.5;

  return {
    rActive: rgbFloat.r >= weakCutoff,
    gActive: rgbFloat.g >= weakCutoff,
    bActive: rgbFloat.b >= weakCutoff,
  };
}

/**
 * Единая физическая модель Deadzone-Offset v1.8.2 (1-к-1 с LedProtocolCodec.java):
 *   effectivePwm_c = floor_c + L_c * brScale * (255 - floor_c)  для активных каналов,
 *   effectivePwm_c = 0                                          для неактивных (Чистый красный -> G=0, B=0!).
 * — Учитывает физический порог зажигания 20-метровой RGB-ленты (`turnOnFloorG`, `turnOnFloorB`);
 * — Смягчает гамму на обеих проблемных дугах (вишнёво-карминной и морковно-алой);
 * — Исключает свал Вишнёвого (49%..2%), Морковного (33%..2%) и Кармина (7%..1%) в чистый красный.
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

  const { rAdj, gAdj, bAdj, roseWeight, coralWeight, isDiscrete, isRaw } =
    computeAdjustedNormalized(rgbFloat, config);
  const maxAdj = Math.max(rAdj, gAdj, bAdj);
  if (maxAdj <= 0.002) {
    return { r: 0, g: 0, b: 0 };
  }

  if (isRaw) {
    const rf = rAdj * 255 * brFactor;
    const gf = gAdj * 255 * brFactor;
    const bf = bAdj * 255 * brFactor;
    const outR = clampByte(rf);
    const outG = clampByte(gf);
    const outB = clampByte(bf);
    if (outR === 0 && outG === 0 && outB === 0 && brightnessPct >= 1) {
      const m = Math.max(rf, gf, bf);
      return { r: rf === m ? 1 : 0, g: gf === m ? 1 : 0, b: bf === m ? 1 : 0 };
    }
    return { r: outR, g: outG, b: outB };
  }

  const { floorR, floorG, floorB } = resolveTurnOnFloors(config);
  const rawActive = resolveActiveChannels(rgbFloat, false);
  const rActive = rawActive.rActive && rAdj > 0.002;
  const gActive = rawActive.gActive && gAdj > 0.002;
  const bActive = rawActive.bActive && bAdj > 0.002;

  const baseGamma = isDiscrete ? 2.3 : 2.15;
  const lowGamma = isDiscrete ? 1.48 : 1.4;
  const lowT = Math.max(0, Math.min(1, (45 - brightnessPct) / 44));
  const smoothLow = lowT * lowT * (3 - 2 * lowT);
  const effGamma = baseGamma - (baseGamma - lowGamma) * smoothLow;

  // Выравнивание гаммы на обеих дугах: B на вишнёво-розовой (до 1.25) и G на морковно-алой (до 1.48)
  const gammaR = effGamma;
  const gammaG = Math.max(1.38, effGamma - coralWeight * (0.68 * (1 - 0.45 * smoothLow)));
  const gammaB = Math.max(1.22, effGamma - roseWeight * (0.88 * (1 - 0.45 * smoothLow)));

  const lightR0 = rActive ? Math.max(0, Math.min(1, rAdj)) ** gammaR : 0;
  const lightG0 = gActive ? Math.max(0, Math.min(1, gAdj)) ** gammaG : 0;
  const lightB0 = bActive ? Math.max(0, Math.min(1, bAdj)) ** gammaB : 0;

  // Плавная перцептивная кривая яркости по световому потоку (без провала на 1..5%)
  const brScale = brFactor ** 1.12;
  let rf = rActive ? floorR + lightR0 * brScale * (255 - floorR) : 0;
  const gf = gActive ? floorG + lightG0 * brScale * (255 - floorG) : 0;
  const bf = bActive ? floorB + lightB0 * brScale * (255 - floorB) : 0;

  // Подстраховка баланса R на сверхнизкой яркости (1..12%): если доминирует красный при активном G/B,
  // удерживаем минимальный полезный световой запас красного, чтобы оттенок не ушёл в синий/зелёный на допуске Vf
  if (rActive && (gActive || bActive) && lightR0 > Math.max(lightG0, lightB0) * 1.4) {
    const activeSecFloor = Math.max(gActive ? floorG : 0, bActive ? floorB : 0);
    const safeMinRed = Math.min(26, floorR + Math.max(5, activeSecFloor * 0.72));
    if (rf < safeMinRed) {
      rf = safeMinRed;
    }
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
    const maxCh = Math.max(rAdj, gAdj, bAdj);
    return {
      r: rAdj === maxCh ? 1 : 0,
      g: gAdj === maxCh ? 1 : 0,
      b: bAdj === maxCh ? 1 : 0,
    };
  }

  return { r: outR, g: outG, b: outB };
}

/**
 * Статическая калибровка RGB на 100% яркости (идентична Deadzone-Offset модели при br = 100%).
 */
export function calibrateRgbForLed(rgb: RgbColor, config: LedCalibrationConfig): RgbColor {
  if (config.profile === 'raw') {
    const { rAdj, gAdj, bAdj } = computeAdjustedNormalized(rgb, config);
    return {
      r: clampByte(rAdj * 255),
      g: clampByte(gAdj * 255),
      b: clampByte(bAdj * 255),
    };
  }
  return calibrateAtomicStreamBytes(rgb, config, 100);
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
