import { kelvinToRgb } from '../utils/colorMath';
import { clampPercent } from './channelOrder';
import { interpolateOklabRgb } from './colorTransition';
import type { CircadianKind, RgbColor } from './types';

export interface CircadianFrame {
  color: RgbColor;
  brightness: number;
  done: boolean;
}

const SLEEP_AMBER = kelvinToRgb(2600, 0.85);
const SLEEP_SUNSET: RgbColor = { r: 255, g: 108, b: 28 };
const SLEEP_EMBER: RgbColor = { r: 255, g: 46, b: 6 };

const SUNRISE_EMBER: RgbColor = { r: 255, g: 56, b: 12 };
const SUNRISE_GOLD = kelvinToRgb(2800, 0.8);
const SUNRISE_MORNING = kelvinToRgb(4300, 0.6);

/**
 * Циркадная физическая кривая «Засыпание» (Закат ко сну) и «Мягкий рассвет»:
 * — Засыпание: тёплый янтарь (2600K) -> глубокий закат -> угольно-красный -> 1% -> выключение;
 * — Рассвет: глубокий красный (1%) -> тёплое золото -> утренний дневной свет (4300K, 85%).
 */
export function sampleCircadianFrame(
  kind: CircadianKind,
  progress01: number,
  startBrightness: number,
): CircadianFrame {
  const p = Math.max(0, Math.min(1, progress01));
  const baseBr = clampPercent(startBrightness, 5, 100);

  if (kind === 'sleep') {
    let color: RgbColor;
    if (p < 0.45) {
      color = interpolateOklabRgb(SLEEP_AMBER, SLEEP_SUNSET, p / 0.45);
    } else {
      color = interpolateOklabRgb(SLEEP_SUNSET, SLEEP_EMBER, (p - 0.45) / 0.55);
    }
    // Яркость мягко снижается по перцептивной кривой до 1%
    const br = clampPercent(Math.round(baseBr * (1 - p) ** 1.25), 1, 100);
    return { color, brightness: br, done: p >= 1 };
  }

  // 'sunrise'
  let color: RgbColor;
  if (p < 0.45) {
    color = interpolateOklabRgb(SUNRISE_EMBER, SUNRISE_GOLD, p / 0.45);
  } else {
    color = interpolateOklabRgb(SUNRISE_GOLD, SUNRISE_MORNING, (p - 0.45) / 0.55);
  }
  const targetMorning = Math.max(75, Math.min(92, baseBr));
  const br = clampPercent(Math.round(1 + (targetMorning - 1) * p ** 1.15), 1, 100);
  return { color, brightness: br, done: p >= 1 };
}
