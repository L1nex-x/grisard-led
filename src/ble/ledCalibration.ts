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
    label: 'Ореол 20м (5050 RGB)',
    shortLabel: 'Ореол 20м',
    description:
      'Точные раздельные кривые под 20-метровую ленту Grisard: чистый алый, сочный вишнёвый и защита цвета на низкой яркости',
  },
  {
    id: 'discrete-2835',
    label: '2835 / Раздельные диоды',
    shortLabel: '2835',
    description:
      'Умеренное сглаживание раздельных кристаллов с сохранением вишнёвого и морковного на 10–100%',
  },
  {
    id: 'raw',
    label: 'Чистый RAW',
    shortLabel: 'RAW',
    description:
      'Прямые RGB-байты на 100% яркости (с балансом R/G/B и опциональной защитой низкой яркости по порогам G/B)',
  },
] as const;

export const DEFAULT_TURN_ON_FLOOR_G = 8;
export const DEFAULT_TURN_ON_FLOOR_B = 9;
export const MIN_TURN_ON_FLOOR = 0;
export const MAX_TURN_ON_FLOOR = 16;

export const DEFAULT_CALIBRATION_CONFIG: LedCalibrationConfig = {
  profile: 'grisard-rgb',
  balance: { r: 100, g: 100, b: 100 },
  staticDimming: 'software',
  turnOnFloorG: DEFAULT_TURN_ON_FLOOR_G,
  turnOnFloorB: DEFAULT_TURN_ON_FLOOR_B,
};

/** Извлекает безопасные значения физических порогов зажигания диодов (0..16) */
export function resolveTurnOnFloors(config: LedCalibrationConfig): {
  floorR: number;
  floorG: number;
  floorB: number;
} {
  const rawG =
    typeof config.turnOnFloorG === 'number' && Number.isFinite(config.turnOnFloorG)
      ? config.turnOnFloorG
      : DEFAULT_TURN_ON_FLOOR_G;
  const rawB =
    typeof config.turnOnFloorB === 'number' && Number.isFinite(config.turnOnFloorB)
      ? config.turnOnFloorB
      : DEFAULT_TURN_ON_FLOOR_B;
  const floorG = Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(rawG)));
  const floorB = Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(rawB)));
  const floorR = config.profile === 'raw' && floorG === 0 && floorB === 0 ? 0 : 1;
  return { floorR, floorG, floorB };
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

function mapChannelAboveFloor100(
  cNorm: number,
  gamma: number,
  gain: number,
  balance: number,
  floor: number,
  floorRamp: number,
): number {
  if (cNorm <= 0.002) return 0;
  const clamped = Math.max(0, Math.min(1, cNorm));
  const light = clamped ** gamma * gain * balance;
  const safeRamp = Math.max(0, Math.min(1, floorRamp));
  return Math.max(0, Math.min(255, floor * safeRamp + light * (255 - floor)));
}

function applyDominanceLock(
  domBase: number,
  secBase: number,
  domEff: number,
  secEff: number,
  maxMinRatio: number,
): number {
  if (secEff <= 0.05 || secBase >= domBase * 0.88) return domEff;
  const baseRatio = domBase / Math.max(1, secBase);
  const minFactor = Math.max(1.6, Math.min(maxMinRatio, baseRatio * 0.72));
  return Math.min(255, Math.max(domEff, secEff * minFactor));
}

/**
 * Откалиброванный дробный вектор на 100% яркости по реальным замерам Grisard 20м (v1.8.5, 1-к-1 с LedProtocolCodec.java):
 * — Единая зона «Чистый красный» (H ∈ [357.3°..2.7°], S ≥ 90%): строго (R, 0, 0) без малиновой/оранжевой засветки;
 * — Красный: gamma 1.15, gain 1.00;
 * — Зелёный: gamma 1.48 (1.54 в 2835) + плавный выход от границы чистого красного -> Алый строго красно-алый (G=11),
 *   а Морковный сохраняет сочный запас (G=42 на 100%, G=32 на 74%, G=20 на 40%);
 * — Синий: gamma 1.12 (1.16 в 2835), gain 0.94 в ягодной дуге (Вишнёвый 100%=(255,0,25), 40%=(90,0,15) без изменений!)
 *   + защита от малинового перекоса при разбелённом красном (B не превышает G, если на входе G >= B).
 */
export function computeCalibratedBaseFloat(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
): FloatRgb {
  const balR = Math.max(0.5, Math.min(1, config.balance.r / 100));
  const balG = Math.max(0.5, Math.min(1, config.balance.g / 100));
  const balB = Math.max(0.5, Math.min(1, config.balance.b / 100));

  const rn = Math.max(0, Math.min(255, rgbFloat.r)) / 255;
  const gn = Math.max(0, Math.min(255, rgbFloat.g)) / 255;
  const bn = Math.max(0, Math.min(255, rgbFloat.b)) / 255;

  if (config.profile === 'raw') {
    return {
      r: Math.max(0, Math.min(255, rn * balR * 255)),
      g: Math.max(0, Math.min(255, gn * balG * 255)),
      b: Math.max(0, Math.min(255, bn * balB * 255)),
    };
  }

  const isDiscrete = config.profile === 'discrete-2835';
  let rAdj = rn;
  let gAdj = gn;
  let bAdj = bn;

  // Отсекаем слабую 3-ю паразитную примесь ТОЛЬКО когда есть минимум 2 сильных канала
  // (очищает B=14 в Морковном (255,88,14) и R=12 в Бирюзовом, но никогда не трогает Вишнёвый и Алый!)
  const maxIn = Math.max(rgbFloat.r, rgbFloat.g, rgbFloat.b);
  if (maxIn > 0.5) {
    const strongThreshold = maxIn * 0.18;
    const strongCount =
      (rgbFloat.r >= strongThreshold ? 1 : 0) +
      (rgbFloat.g >= strongThreshold ? 1 : 0) +
      (rgbFloat.b >= strongThreshold ? 1 : 0);
    if (strongCount >= 2) {
      const weakCutoff = maxIn * (isDiscrete ? 0.11 : 0.07);
      if (rgbFloat.r < weakCutoff) rAdj = 0;
      if (rgbFloat.g < weakCutoff) gAdj = 0;
      if (rgbFloat.b < weakCutoff) bAdj = 0;
    }
  }

  let gFloorRamp = Math.max(0, Math.min(1, gAdj / 0.04));
  let bFloorRamp = Math.max(0, Math.min(1, bAdj / 0.04));

  const isRedDom = rAdj >= 0.78 && rAdj > gAdj && rAdj > bAdj;
  let pureRedZone = false;
  if (isRedDom) {
    const minGB = Math.min(gAdj, bAdj);
    const sat = (rAdj - minGB) / rAdj;
    const gChroma = (gAdj - minGB) / rAdj;
    const bChroma = (bAdj - minGB) / rAdj;

    // 1) Единая зона «Чистый красный» (синхронна с colorDictionary.ts: H ∈ [357.3°..2.7°], S ≥ 90%) -> строго (R, 0, 0)
    if (sat >= 0.9 && bChroma <= 0.055 && gChroma <= 0.045) {
      pureRedZone = true;
      gAdj = 0;
      bAdj = 0;
      gFloorRamp = 0;
      bFloorRamp = 0;
    } else {
      // 2) Отсекаем паразитный синий <= 0.055 (357°..360° и Алый) с плавным выходом к Вишнёвому (0.094)
      const bRatio = bAdj / rAdj;
      if (bRatio <= 0.055) {
        bAdj = 0;
        bFloorRamp = 0;
      } else if (bRatio < 0.093) {
        const u = (bRatio - 0.055) / (0.093 - 0.055);
        bFloorRamp = u * u * (3 - 2 * u);
      }
      // 3) Отсекаем паразитный зелёный <= 0.045 (0°..2.7°) с плавным выходом к Алому (0.102 -> G=11) и Морковному (0.345 -> G=42)
      const gRatio = gAdj / rAdj;
      if (gRatio <= 0.045) {
        gAdj = 0;
        gFloorRamp = 0;
      } else if (gRatio < 0.14) {
        const u = (gRatio - 0.045) / (0.14 - 0.045);
        gFloorRamp = u * u * (3 - 2 * u);
      }
    }
  }

  const gammaR = 1.15;
  const gammaG = isDiscrete ? 1.54 : 1.48;
  const gammaB = isDiscrete ? 1.16 : 1.12;

  const redPresence = Math.max(0, Math.min(1, rAdj / 0.5));
  const greenPresence = Math.max(0, Math.min(1, (gAdj - 0.05) / 0.3));

  const gainR = 1.0;
  const gainG = 1.0 - redPresence * (isDiscrete ? 0.38 : 0.34);
  const baseBlueGain = 1.0 - redPresence * (isDiscrete ? 0.1 : 0.06);
  const gainB = baseBlueGain * (1.0 - redPresence * greenPresence * 0.42);

  const { floorR, floorG, floorB } = resolveTurnOnFloors(config);
  const rFloorRamp = Math.max(0, Math.min(1, rAdj / 0.04));

  const baseR = mapChannelAboveFloor100(rAdj, gammaR, gainR, balR, floorR, rFloorRamp);
  const baseG = mapChannelAboveFloor100(gAdj, gammaG, gainG, balG, floorG, gFloorRamp);
  let baseB = mapChannelAboveFloor100(bAdj, gammaB, gainB, balB, floorB, bFloorRamp);

  // Защита от малинового перекоса в нейтрально-разбелённых красных/коралловых (если на входе G >= B, B не превышает G)
  if (!pureRedZone && isRedDom && gAdj >= bAdj && baseG > 0.5 && baseB > baseG) {
    baseB = baseG;
  }

  return { r: baseR, g: baseG, b: baseB };
}

/**
 * Точный вещественный PWM-вектор (0..255 double) после физической калибровки v1.8.5
 * («Свет над порогом» G=8/B=9 + Dominance Lock + чистый красный G=0/B=0), ДО финального округления.
 * Используется PWM-space морфером v1.9.1 для интерполяции без скачков 0 -> 8/9 на границе зажигания,
 * гарантируя 100% побайтовое совпадение финального кадра с v1.8.5!
 */
export function calibrateAtomicStreamFloat(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
  brightnessPct: number,
): FloatRgb {
  const brFactor = Math.max(0, Math.min(1, brightnessPct / 100));
  if (brFactor <= 0.0001) {
    return { r: 0, g: 0, b: 0 };
  }

  const base = computeCalibratedBaseFloat(rgbFloat, config);
  const baseMax = Math.max(base.r, base.g, base.b);
  if (baseMax <= 0.05) {
    return { r: 0, g: 0, b: 0 };
  }

  if (config.profile === 'raw' && brightnessPct >= 99.9) {
    return {
      r: Math.max(0, Math.min(255, base.r)),
      g: Math.max(0, Math.min(255, base.g)),
      b: Math.max(0, Math.min(255, base.b)),
    };
  }

  const { floorR, floorG, floorB } = resolveTurnOnFloors(config);
  const scale = brFactor ** 1.15;

  const dimChannel = (baseVal: number, floor: number): number => {
    if (baseVal <= 0.05) return 0;
    if (floor <= 0) return baseVal * scale;
    const effFloor = Math.min(baseVal, floor);
    return effFloor + Math.max(0, baseVal - effFloor) * scale;
  };

  let er = dimChannel(base.r, floorR);
  let eg = dimChannel(base.g, floorG);
  let eb = dimChannel(base.b, floorB);

  // Dominance Lock: не даём светящемуся вторичному каналу на пороге перебить ведущий канал
  if (base.r === baseMax) {
    er = applyDominanceLock(base.r, base.g, er, eg, 2.35);
    er = applyDominanceLock(base.r, base.b, er, eb, 2.65);
  } else if (base.g === baseMax) {
    eg = applyDominanceLock(base.g, base.r, eg, er, 2.2);
    eg = applyDominanceLock(base.g, base.b, eg, eb, 2.2);
  } else if (base.b === baseMax) {
    eb = applyDominanceLock(base.b, base.r, eb, er, 2.2);
    eb = applyDominanceLock(base.b, base.g, eb, eg, 2.2);
  }

  return {
    r: Math.max(0, Math.min(255, er)),
    g: Math.max(0, Math.min(255, eg)),
    b: Math.max(0, Math.min(255, eb)),
  };
}

/**
 * Физически точный димминг «Свет над порогом» + Dominance Lock (v1.8.5, 1-к-1 с LedProtocolCodec.java):
 * — Активные каналы масштабируют именно излучаемый свет СВЕРХ физического порога зажигания диода (G=8, B=9);
 * — Выключенные каналы (base_c = 0) строго остаются 0 (Чистый красный всегда G=0, B=0);
 * — Dominance Lock удерживает ведущий канал строго впереди на 1–15% (исключая переворот красного в синий/зелёный);
 * — Профиль RAW на 100% возвращает точный `rgb * balance`, а на <100% опционально использует пороги G/B.
 */
export function calibrateAtomicStreamBytes(
  rgbFloat: FloatRgb,
  config: LedCalibrationConfig,
  brightnessPct: number,
): RgbColor {
  const pwm = calibrateAtomicStreamFloat(rgbFloat, config, brightnessPct);
  const outR = clampByte(pwm.r);
  const outG = clampByte(pwm.g);
  const outB = clampByte(pwm.b);

  if (
    outR === 0 &&
    outG === 0 &&
    outB === 0 &&
    brightnessPct >= 1 &&
    (rgbFloat.r > 1 || rgbFloat.g > 1 || rgbFloat.b > 1)
  ) {
    const base = computeCalibratedBaseFloat(rgbFloat, config);
    const baseMax = Math.max(base.r, base.g, base.b);
    if (baseMax > 0.05) {
      return {
        r: base.r === baseMax ? 1 : 0,
        g: base.g === baseMax ? 1 : 0,
        b: base.b === baseMax ? 1 : 0,
      };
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
    return { minMs: 36, baseMs: 40, maxMs: 52, adaptive: false };
  }
  if (mode === 'adaptive') {
    return { minMs: 18, baseMs: 20, maxMs: 46, adaptive: true };
  }
  // ultra (45–50 Гц по умолчанию с самозащитой до 46 мс под High-Priority BLE)
  return { minMs: 20, baseMs: 22, maxMs: 46, adaptive: true };
}

export { clampPercent };
