import type { ChannelOrder, RgbColor } from './types';

export const CHANNEL_ORDERS: readonly ChannelOrder[] = [
  'RGB',
  'RBG',
  'GRB',
  'GBR',
  'BRG',
  'BGR',
] as const;

export function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function clampPercent(value: number, min = 1, max = 100): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Переставляет каналы R, G, B под физическую разводку контроллера ленты.
 * Например, при order = 'GRB' байты отправляются в порядке [G, R, B].
 */
export function reorderChannels(rgb: RgbColor, order: ChannelOrder): [number, number, number] {
  const r = clampByte(rgb.r);
  const g = clampByte(rgb.g);
  const b = clampByte(rgb.b);

  switch (order) {
    case 'RGB':
      return [r, g, b];
    case 'RBG':
      return [r, b, g];
    case 'GRB':
      return [g, r, b];
    case 'GBR':
      return [g, b, r];
    case 'BRG':
      return [b, r, g];
    case 'BGR':
      return [b, g, r];
  }
}

/**
 * Масштабирует RGB-каналы по яркости (1..100%) для контроллеров без отдельной команды яркости
 * (Triones / HappyLighting, Zengge / MagicHome). Сохраняет ненулевой канал при яркости >= 1%.
 */
export function scaleRgbByBrightness(rgb: RgbColor, brightnessPct: number): RgbColor {
  const factor = clampPercent(brightnessPct, 0, 100) / 100;
  const r = clampByte(rgb.r);
  const g = clampByte(rgb.g);
  const b = clampByte(rgb.b);

  if (factor <= 0) return { r: 0, g: 0, b: 0 };

  const scaled = {
    r: clampByte(r * factor),
    g: clampByte(g * factor),
    b: clampByte(b * factor),
  };

  if (scaled.r === 0 && scaled.g === 0 && scaled.b === 0 && (r > 0 || g > 0 || b > 0)) {
    const maxCh = Math.max(r, g, b);
    return {
      r: r === maxCh ? 1 : 0,
      g: g === maxCh ? 1 : 0,
      b: b === maxCh ? 1 : 0,
    };
  }

  return scaled;
}
