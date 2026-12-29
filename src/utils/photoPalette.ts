import type { RgbColor } from '../ble/types';
import { describeRgbColor, hsvToRgb, rgbToHex, rgbToHsv } from './colorMath';

export interface ExtractedSwatch {
  rgb: RgbColor;
  hex: string;
  name: string;
}

/**
 * Офлайн-экстрактор 5 главных световых цветов из массива пикселей RGBA (чистый JS, < 12 мс).
 * Отбрасывает чёрные/грязно-серые тени (которые невоспроизводимы на RGB-ленте) и
 * нормализует насыщенные оттенки к яркости V = 100%, чтобы лента передавала настроение кадра.
 */
export function extractDominantLightColors(
  rgba: Uint8ClampedArray,
  maxColors = 5,
): ExtractedSwatch[] {
  const samples: RgbColor[] = [];
  const totalPixels = rgba.length / 4;
  const stride = Math.max(1, Math.floor(totalPixels / 1200));

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    const a = rgba[i + 3];
    if (a < 128) continue;

    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const hsv = rgbToHsv({ r, g, b });
    // Пропускаем слишком тёмные тени, но оставляем тёплый/холодный свет
    if (hsv.v < 18) continue;
    // Для LED-ленты поднимаем яркость до 100% (насыщенность и тон сохраняем)
    const lifted = hsvToRgb({
      h: hsv.h,
      s: hsv.s < 16 ? Math.min(28, hsv.s + 8) : Math.min(100, Math.round(hsv.s * 1.12)),
      v: 100,
    });
    samples.push(lifted);
  }

  if (samples.length === 0) {
    return [
      { rgb: { r: 255, g: 162, b: 74 }, hex: '#FFA24A', name: 'Янтарный' },
      { rgb: { r: 255, g: 82, b: 112 }, hex: '#FF5270', name: 'Розовый' },
      { rgb: { r: 78, g: 138, b: 255 }, hex: '#4E8AFF', name: 'Голубой' },
    ];
  }

  // Детерминированная инициализация k-means++ (самые удалённые по RGB-расстоянию точки)
  const k = Math.min(maxColors, samples.length);
  const centroids: RgbColor[] = [{ ...samples[0] }];

  while (centroids.length < k) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      let minDist = Number.POSITIVE_INFINITY;
      for (const c of centroids) {
        const d = (s.r - c.r) ** 2 + (s.g - c.g) ** 2 + (s.b - c.b) ** 2;
        if (d < minDist) minDist = d;
      }
      if (minDist > bestDist) {
        bestDist = minDist;
        bestIdx = i;
      }
    }
    centroids.push({ ...samples[bestIdx] });
  }

  // 7 итераций k-means — достаточно для сходимости 5 кластеров за < 5 мс
  const sumsR = new Float64Array(k);
  const sumsG = new Float64Array(k);
  const sumsB = new Float64Array(k);
  const counts = new Uint32Array(k);

  for (let iter = 0; iter < 7; iter += 1) {
    sumsR.fill(0);
    sumsG.fill(0);
    sumsB.fill(0);
    counts.fill(0);

    for (const s of samples) {
      let bestC = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let cIdx = 0; cIdx < k; cIdx += 1) {
        const c = centroids[cIdx];
        const d = (s.r - c.r) ** 2 + (s.g - c.g) ** 2 + (s.b - c.b) ** 2;
        if (d < bestD) {
          bestD = d;
          bestC = cIdx;
        }
      }
      sumsR[bestC] += s.r;
      sumsG[bestC] += s.g;
      sumsB[bestC] += s.b;
      counts[bestC] += 1;
    }

    for (let cIdx = 0; cIdx < k; cIdx += 1) {
      if (counts[cIdx] > 0) {
        centroids[cIdx] = {
          r: Math.round(sumsR[cIdx] / counts[cIdx]),
          g: Math.round(sumsG[cIdx] / counts[cIdx]),
          b: Math.round(sumsB[cIdx] / counts[cIdx]),
        };
      }
    }
  }

  // Сортируем по весу кластера и убираем почти дубликаты
  const ranked = centroids
    .map((rgb, idx) => ({ rgb, count: counts[idx] }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);

  const unique: ExtractedSwatch[] = [];
  for (const item of ranked) {
    const tooClose = unique.some(
      (u) => Math.hypot(u.rgb.r - item.rgb.r, u.rgb.g - item.rgb.g, u.rgb.b - item.rgb.b) < 34,
    );
    if (tooClose) continue;
    // Приводим финальный оттенок к полному излучающему свету V = 100%
    const hsv = rgbToHsv(item.rgb);
    const pure = hsvToRgb({ h: hsv.h, s: hsv.s, v: 100 });
    unique.push({
      rgb: pure,
      hex: rgbToHex(pure),
      name: describeRgbColor(pure),
    });
    if (unique.length >= maxColors) break;
  }

  return unique;
}

/** Извлекает палитру прямо из выбранного пользователем локального файла изображения (0 сети) */
export async function extractPaletteFromImageFile(file: File): Promise<ExtractedSwatch[]> {
  const bitmap =
    typeof createImageBitmap === 'function'
      ? await createImageBitmap(file)
      : await loadHtmlImage(file);

  const targetW = 72;
  const aspect = bitmap.height / Math.max(1, bitmap.width);
  const targetH = Math.max(32, Math.min(96, Math.round(targetW * aspect)));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  if ('close' in bitmap && typeof bitmap.close === 'function') {
    bitmap.close();
  }

  const data = ctx.getImageData(0, 0, targetW, targetH).data;
  return extractDominantLightColors(data, 5);
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

/** Встроенные атмосферные «референс-кадры» для мгновенного превью «Цвета по фото» без загрузки файла */
export interface BuiltInPhotoScene {
  id: string;
  label: string;
  gradientCss: string;
  colors: string[];
}

export const BUILTIN_PHOTO_SCENES: readonly BuiltInPhotoScene[] = [
  {
    id: 'kyoto-dusk',
    label: 'Киото',
    gradientCss: 'linear-gradient(135deg, #FF6B35 0%, #D93B6A 48%, #3B2878 100%)',
    colors: ['#FF7B38', '#FF4D6D', '#B6389E', '#4F35A6', '#FFD085'],
  },
  {
    id: 'nordic-aurora',
    label: 'Сияние',
    gradientCss: 'linear-gradient(135deg, #1BE3A6 0%, #17A2D4 52%, #5A3EE8 100%)',
    colors: ['#26E8AA', '#14B8E0', '#2E6BFF', '#7246FF', '#99F5D8'],
  },
  {
    id: 'warm-loft',
    label: 'Лофт',
    gradientCss: 'linear-gradient(135deg, #FFE0A8 0%, #F29E4C 55%, #C94D28 100%)',
    colors: ['#FFE2B0', '#FFA84C', '#F26B2E', '#D93E2A', '#FFF1D6'],
  },
] as const;
