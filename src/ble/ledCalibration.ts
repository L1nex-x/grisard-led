import { clampByte } from './channelOrder';
import type { LedCalibrationConfig, LedCalibrationProfile, RgbColor } from './types';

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
    description: 'Гамма 2.2, коррекция переизбытка зелёного и защита нижнего ШИМ 5050 RGB',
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
 * В стандартном HSV вся тёплая зона (красный -> алый -> оранжевый -> янтарь -> золото)
 * сжата в узкие 48°, тогда как однообразный зелёный занимает 90°.
 * Мы расширяем тёплую зону до ~108° дуги и сжимаем избыточный зелёный,
 * сохраняя строгую монотонность и точное обратное отображение для позиции маркера.
 */
const HUE_WARP_STOPS: ReadonlyArray<readonly [angleDeg: number, hueDeg: number]> = [
  [0, 0], // Чистый красный (12 часов)
  [54, 24], // Алый -> глубокий оранжевый
  [108, 52], // Тёплый янтарь -> золотой жёлтый
  [152, 120], // Чистый зелёный (сжата лишняя салатовая зона)
  [196, 178], // Мята -> бирюза
  [252, 234], // Голубой -> глубокий синий
  [308, 286], // Индиго -> фиолетовый
  [360, 360], // Малина -> розовый -> красный
];

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/** Преобразует угол на круговой диаграмме (0° = верх/12ч) в перцептивный HSV Hue (0..360°) */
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

/** Обратное отображение: HSV Hue (0..360°) -> угол на калиброванном круге (0° = верх/12ч) */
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

/**
 * Полюса чистых цветов на калиброванном круге (углы в градусах, 0° = 12ч),
 * на которых срабатывает тонкий тактильный отклик при перетаскивании.
 */
export const SPECTRUM_POLE_ANGLES: readonly number[] = [0, 54, 108, 152, 196, 252, 308];

const PWM_DEADZONE_FLOOR = 14;

/**
 * Применяет перцептивную гамму и аккуратно обходит «мёртвую зону» нижнего ШИМ (1..13)
 * дешёвых 8-битных контроллеров ELK-BLEDOM / Triones, чтобы слабый канал не гас и не мерцал.
 */
function applyGammaAndPwmFloor(linear01: number, gamma: number, minPwm: number): number {
  const clamped = Math.max(0, Math.min(1, linear01));
  if (clamped <= 0.004) return 0;
  const curved = clamped ** gamma;
  // Очень слабый вклад (ниже 1.2% после гаммы) убираем в 0, чтобы чистый красный не давал зелёного паразитного свечения
  if (curved < 0.012) return 0;
  return Math.round(minPwm + curved * (255 - minPwm));
}

/**
 * Аппаратная калибровка экранного цвета под физические диоды Grisard Electric 20 м RGB:
 * 1) Пользовательский баланс R/G/B (50..100%);
 * 2) В профиле `grisard-rgb` / `discrete-2835`:
 *    — Компенсация переизбытка светоотдачи зелёного (+30% у 5050/2835 диодов) и холодного синего;
 *    — Дополнительное мягкое приглушение зелёного в жёлто-оранжевой и тёпло-белой областях,
 *      чтобы янтарь, оранжевый и тёплый белый на стене не зеленили и не уходили в циан;
 *    — Перцептивная гамма-кривая (γ = 2.2 / 2.35) + плавный нижний порог ШИМ (>= 14 для активного канала);
 * 3) В профиле `raw` — только пользовательский баланс R/G/B, 0 искажений.
 */
export function calibrateRgbForLed(rgb: RgbColor, config: LedCalibrationConfig): RgbColor {
  const balR = Math.max(0.5, Math.min(1, config.balance.r / 100));
  const balG = Math.max(0.5, Math.min(1, config.balance.g / 100));
  const balB = Math.max(0.5, Math.min(1, config.balance.b / 100));

  const rn = Math.max(0, Math.min(255, rgb.r)) / 255;
  const gn = Math.max(0, Math.min(255, rgb.g)) / 255;
  const bn = Math.max(0, Math.min(255, rgb.b)) / 255;

  if (config.profile === 'raw') {
    return {
      r: clampByte(rn * balR * 255),
      g: clampByte(gn * balG * 255),
      b: clampByte(bn * balB * 255),
    };
  }

  // Базовая аппаратная компенсация светоотдачи каналов 5050 / 2835 RGB без W-диода
  const isDiscrete = config.profile === 'discrete-2835';
  const baseGainR = 1.0;
  let baseGainG = isDiscrete ? 0.68 : 0.74;
  let baseGainB = isDiscrete ? 0.64 : 0.72;

  // В тёплой янтарно-оранжевой и тёпло-белой области (R доминирует, G заметный, B ниже R)
  // бюджетные зелёные диоды особенно сильно «зеленят» оттенок — мягко приглушаем G и B.
  const warmthFactor = rn > 0.45 && gn > 0.15 && rn >= gn ? Math.min(1, (rn - bn) * 1.15) : 0;
  if (warmthFactor > 0) {
    baseGainG *= 1 - warmthFactor * (isDiscrete ? 0.16 : 0.12);
    baseGainB *= 1 - warmthFactor * 0.1;
  }

  // Для 2835 с раздельными кристаллами слегка усиливаем контраст доминирующего канала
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

  const gamma = isDiscrete ? 2.3 : 2.15;
  const floor = isDiscrete ? 16 : PWM_DEADZONE_FLOOR;

  return {
    r: clampByte(applyGammaAndPwmFloor(rAdj * baseGainR * balR, gamma, floor)),
    g: clampByte(applyGammaAndPwmFloor(gAdj * baseGainG * balG, gamma, floor)),
    b: clampByte(applyGammaAndPwmFloor(bAdj * baseGainB * balB, gamma, floor)),
  };
}
