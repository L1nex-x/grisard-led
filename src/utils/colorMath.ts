import type { RgbColor } from '../ble/types';
import type { AppAccentMode, AppTheme, AppThemeId, DomeIntensity } from '../storage/storage';
import { findNearestColorNameOklab } from './colorDictionary';

export interface HsvColor {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

export interface OklchColor {
  l: number;
  c: number;
  h: number;
}

export interface AccentTokens {
  accent: string;
  accentBright: string;
  accentSoft: string;
  accentOn: string;
}

export function normalizeHex(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  return null;
}

export function hexToRgb(hex: string): RgbColor {
  const norm = normalizeHex(hex) ?? '#F5A84C';
  const int = Number.parseInt(norm.slice(1), 16);
  return {
    r: (int >> 16) & 255,
    g: (int >> 8) & 255,
    b: int & 255,
  };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

export function hsvToRgb({ h, s, v }: HsvColor): RgbColor {
  const hh = ((h % 360) + 360) % 360;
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
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

export function rgbToHsv({ r, g, b }: RgbColor): HsvColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d > 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h: Math.round(h) % 360, s: Math.round(s), v: Math.round(v) };
}

/** Живое русское название оттенка по RGB (160 оттенков, перцептивный OKLab-поиск, 0 аллокаций) */
export function describeRgbColor(rgb: RgbColor): string {
  return findNearestColorNameOklab(rgb.r, rgb.g, rgb.b);
}

export const MIN_KELVIN = 2200;
export const MAX_KELVIN = 6500;

/**
 * Переводит цветовую температуру по Кельвину (2200K свеча .. 6500K дневной) в RGB,
 * адаптированный под светодиодные RGB-ленты (метод Tanner Helland + тонкая подстройка чистоты).
 */
export function kelvinToRgb(kelvin: number, warmthDepth = 0.65): RgbColor {
  const k = Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, kelvin));
  const temp = k / 100;

  let r: number;
  let g: number;
  let b: number;

  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * (temp - 60) ** -0.1332047592;
    g = 288.1221695283 * (temp - 60) ** -0.0755148492;
    b = 255;
  }

  const baseR = Math.max(0, Math.min(255, r));
  const baseG = Math.max(0, Math.min(255, g));
  const baseB = Math.max(0, Math.min(255, b));

  // По вертикали полотна «Белый» можно мягко сдвигать оттенок от чистого белого к насыщенному
  const depth = Math.max(0.25, Math.min(1, warmthDepth));
  return {
    r: Math.round(255 + (baseR - 255) * depth),
    g: Math.round(255 + (baseG - 255) * depth),
    b: Math.round(255 + (baseB - 255) * depth),
  };
}

/** Приблизительно восстанавливает температуру Кельвина по RGB для позиции линзы в режиме «Белый» */
export function rgbToKelvinApprox(rgb: RgbColor): number {
  const diff = (rgb.b - rgb.r) / 255; // -1 (очень тёплый) .. +0.25 (холодный)
  const norm = Math.max(0, Math.min(1, (diff + 0.68) / 0.78));
  return Math.round((MIN_KELVIN + norm * (MAX_KELVIN - MIN_KELVIN)) / 50) * 50;
}

export function describeKelvin(kelvin: number): string {
  const k = Math.round(kelvin / 100) * 100;
  if (k <= 2600) return `Свеча ${k}K`;
  if (k <= 3300) return `Тёплый ${k}K`;
  if (k <= 4600) return `Белый ${k}K`;
  return `Дневной ${k}K`;
}

/* ==================== OKLab / OKLCH перцептивная гармония (в духе «Формы») ==================== */

function srgbToLinear(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(lin: number): number {
  const clamped = Math.max(0, Math.min(1, lin));
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function rgbToOklab(rgb: RgbColor): { L: number; a: number; b: number } {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabToLinearRgb(L: number, a: number, b: number): { r: number; g: number; b: number } {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return {
    r: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

function isInSrgbGamut(lin: { r: number; g: number; b: number }): boolean {
  const eps = 0.0005;
  return (
    lin.r >= -eps &&
    lin.r <= 1 + eps &&
    lin.g >= -eps &&
    lin.g <= 1 + eps &&
    lin.b >= -eps &&
    lin.b <= 1 + eps
  );
}

function rgbToOklch(rgb: RgbColor): OklchColor {
  const { L, a, b } = rgbToOklab(rgb);
  const c = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

function oklchToRgb(col: OklchColor): RgbColor {
  const L = Math.max(0, Math.min(1, col.l));
  const hRad = (((col.h % 360) + 360) % 360) * (Math.PI / 180);
  const cosH = Math.cos(hRad);
  const sinH = Math.sin(hRad);

  let low = 0;
  let high = Math.max(0, col.c);
  let best = oklabToLinearRgb(L, high * cosH, high * sinH);

  if (!isInSrgbGamut(best)) {
    for (let i = 0; i < 10; i += 1) {
      const mid = (low + high) / 2;
      const cand = oklabToLinearRgb(L, mid * cosH, mid * sinH);
      if (isInSrgbGamut(cand)) {
        low = mid;
        best = cand;
      } else {
        high = mid;
      }
    }
    best = oklabToLinearRgb(L, low * cosH, low * sinH);
  }

  return {
    r: linearToSrgb(best.r),
    g: linearToSrgb(best.g),
    b: linearToSrgb(best.b),
  };
}

function mixOklab(a: RgbColor, b: RgbColor, ratioB: number): RgbColor {
  const t = Math.max(0, Math.min(1, ratioB));
  const la = rgbToOklab(a);
  const lb = rgbToOklab(b);
  const lin = oklabToLinearRgb(
    la.L + (lb.L - la.L) * t,
    la.a + (lb.a - la.a) * t,
    la.b + (lb.b - la.b) * t,
  );
  return {
    r: linearToSrgb(lin.r),
    g: linearToSrgb(lin.g),
    b: linearToSrgb(lin.b),
  };
}

function getRelativeLuminance({ r, g, b }: RgbColor): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function getContrastRatio(a: RgbColor, b: RgbColor): number {
  const la = getRelativeLuminance(a);
  const lb = getRelativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function solveContrastLightness(
  seed: OklchColor,
  bgRgb: RgbColor,
  minRatio: number,
  preferLighter: boolean,
): OklchColor {
  const cur = { ...seed };
  if (getContrastRatio(oklchToRgb(cur), bgRgb) >= minRatio) return cur;
  const step = preferLighter ? 0.025 : -0.025;
  for (let i = 0; i < 24; i += 1) {
    cur.l = Math.max(0.24, Math.min(0.92, cur.l + step));
    if (getContrastRatio(oklchToRgb(cur), bgRgb) >= minRatio) return cur;
  }
  return cur;
}

function pickAccessibleInk(fillRgb: RgbColor): string {
  const darkInk: RgbColor = { r: 16, g: 18, b: 22 };
  const lightInk: RgbColor = { r: 250, g: 251, b: 253 };
  return getContrastRatio(fillRgb, darkInk) >= getContrastRatio(fillRgb, lightInk)
    ? '#101216'
    : '#fafbfd';
}

/**
 * Гармонизирует произвольный RGB-цвет ленты в приборный акцент интерфейса (OKLCH + WCAG AA+).
 * При выключенной ленте или ахроматическом белом свете держит тёплый аппаратный янтарь Braun.
 */
export function computeHarmonizedAccent(
  rgb: RgbColor,
  theme: AppTheme,
  powerOn: boolean,
): AccentTokens {
  const isDark = theme === 'dark';
  const surfaceRgb = hexToRgb(isDark ? '#121418' : '#e4e1d8');
  const raisedRgb = hexToRgb(isDark ? '#1b1e24' : '#f9f8f4');

  const rawOklch = rgbToOklch(rgb);
  // Для почти ахроматичных цветов (белый/холодный белый) или выключенной ленты держим тёплый янтарь
  const useFallback = !powerOn || rawOklch.c < 0.035;
  const sourceOklch: OklchColor = useFallback
    ? { l: isDark ? 0.72 : 0.52, c: 0.135, h: 62 }
    : rawOklch;

  const accentOklch: OklchColor = isDark
    ? {
        l: Math.max(0.64, Math.min(0.77, sourceOklch.l)),
        c: Math.min(0.155, Math.max(0.08, sourceOklch.c * 0.82)),
        h: sourceOklch.h,
      }
    : {
        l: Math.max(
          0.42,
          Math.min(0.54, sourceOklch.l > 0.56 ? sourceOklch.l - 0.16 : sourceOklch.l),
        ),
        c: Math.min(0.15, Math.max(0.08, sourceOklch.c * 0.84)),
        h: sourceOklch.h,
      };

  const accentRgb = oklchToRgb(accentOklch);
  const softRgb = mixOklab(surfaceRgb, accentRgb, isDark ? 0.2 : 0.16);

  const brightSeed: OklchColor = isDark
    ? { l: Math.min(0.86, accentOklch.l + 0.09), c: accentOklch.c * 0.9, h: accentOklch.h }
    : { l: Math.max(0.34, accentOklch.l - 0.09), c: accentOklch.c * 1.0, h: accentOklch.h };

  const brightOnSurf = solveContrastLightness(brightSeed, surfaceRgb, 4.7, isDark);
  const brightFinal = solveContrastLightness(brightOnSurf, raisedRgb, 4.6, isDark);

  return {
    accent: rgbToHex(accentRgb),
    accentBright: rgbToHex(oklchToRgb(brightFinal)),
    accentSoft: rgbToHex(softRgb),
    accentOn: pickAccessibleInk(accentRgb),
  };
}

export interface ThemePaletteDef {
  id: AppThemeId;
  label: string;
  isLight: boolean;
  canvas: string;
  surface: string;
  surface2: string;
  pressed: string;
  well: string;
  statusBar: string;
  previewDot: string;
}

/** 6 авторских палитр персонализации «Ореол» v1.9.0 */
export const THEME_PALETTES: Record<AppThemeId, ThemePaletteDef> = {
  obsidian: {
    id: 'obsidian',
    label: 'Обсидиан',
    isLight: false,
    canvas: '#0c0d11',
    surface: '#161820',
    surface2: '#1f222c',
    pressed: '#282c38',
    well: '#090a0e',
    statusBar: '#0c0d11',
    previewDot: '#f48449',
  },
  ceramic: {
    id: 'ceramic',
    label: 'Керамика',
    isLight: true,
    canvas: '#f4f2ec',
    surface: '#fbfaf7',
    surface2: '#e9e5dc',
    pressed: '#ded9ce',
    well: '#e5e1d7',
    statusBar: '#f4f2ec',
    previewDot: '#cf6d34',
  },
  oled: {
    id: 'oled',
    label: 'Ночной OLED',
    isLight: false,
    canvas: '#000000',
    surface: '#0a0a0d',
    surface2: '#131318',
    pressed: '#1c1c23',
    well: '#050507',
    statusBar: '#000000',
    previewDot: '#7d6b5f',
  },
  graphite: {
    id: 'graphite',
    label: 'Графит',
    isLight: false,
    canvas: '#18191d',
    surface: '#22242a',
    surface2: '#2c2f37',
    pressed: '#363a44',
    well: '#121317',
    statusBar: '#18191d',
    previewDot: '#d4a36a',
  },
  midnight: {
    id: 'midnight',
    label: 'Полночь',
    isLight: false,
    canvas: '#0b0f1c',
    surface: '#131a2e',
    surface2: '#1c2642',
    pressed: '#253254',
    well: '#080b15',
    statusBar: '#0b0f1c',
    previewDot: '#6ca6ff',
  },
  'warm-silk': {
    id: 'warm-silk',
    label: 'Тёплый шёлк',
    isLight: true,
    canvas: '#f3eae0',
    surface: '#fbf5ee',
    surface2: '#e7dacb',
    pressed: '#dccbba',
    well: '#e3d6c6',
    statusBar: '#f3eae0',
    previewDot: '#c96f3a',
  },
};

const FIXED_ACCENT_SEEDS: Record<Exclude<AppAccentMode, 'live' | 'mono'>, RgbColor> = {
  amber: { r: 242, g: 148, b: 64 },
  ice: { r: 92, g: 168, b: 255 },
  jade: { r: 58, g: 196, b: 136 },
  rose: { r: 232, g: 108, b: 140 },
};

function computeAccentForMode(
  accentMode: AppAccentMode,
  rgb: RgbColor,
  baseTheme: AppTheme,
  powerOn: boolean,
): AccentTokens {
  if (accentMode === 'mono') {
    if (baseTheme === 'dark') {
      return {
        accent: '#d8d7d2',
        accentBright: '#f4f3ef',
        accentSoft: '#25272e',
        accentOn: '#101216',
      };
    }
    return {
      accent: '#2c2a26',
      accentBright: '#1a1815',
      accentSoft: '#e4e0d8',
      accentOn: '#faf9f6',
    };
  }
  if (accentMode === 'live') {
    return computeHarmonizedAccent(rgb, baseTheme, powerOn);
  }
  return computeHarmonizedAccent(FIXED_ACCENT_SEEDS[accentMode], baseTheme, true);
}

let lastAppliedRootKey = '';

export interface RootThemeOptions {
  themeId?: AppThemeId;
  accentMode?: AppAccentMode;
  domeIntensity?: DomeIntensity;
}

/**
 * Применяет одну из 6 тем, выбранный акцент (Живой / 5 ручных) и световой купол на :root (0 blur).
 * Кэширует ключ состояния, чтобы не триггерить лишний style recalc всего DOM при переключении вкладок.
 */
export function applyRootThemeAndAccent(
  theme: AppTheme,
  rgb: RgbColor,
  powerOn: boolean,
  oledNightMode = false,
  options: RootThemeOptions = {},
): void {
  if (typeof document === 'undefined') return;
  const resolvedThemeId: AppThemeId =
    options.themeId ?? (oledNightMode ? 'oled' : theme === 'light' ? 'ceramic' : 'obsidian');
  const accentMode: AppAccentMode = options.accentMode ?? 'live';
  const domeIntensity: DomeIntensity = options.domeIntensity ?? 'subtle';

  const key = `${resolvedThemeId}|${accentMode}|${domeIntensity}|${powerOn ? 1 : 0}|${
    accentMode === 'live' ? `${rgb.r},${rgb.g},${rgb.b}` : 'fixed'
  }`;
  if (key === lastAppliedRootKey) return;
  lastAppliedRootKey = key;

  const root = document.documentElement;
  const palette = THEME_PALETTES[resolvedThemeId] ?? THEME_PALETTES.obsidian;
  const isOled = resolvedThemeId === 'oled';
  const isLight = palette.isLight;
  const effectiveTheme: AppTheme = isLight ? 'light' : 'dark';

  root.dataset.theme = effectiveTheme;
  root.dataset.themeId = resolvedThemeId;
  root.dataset.oled = isOled ? 'true' : 'false';
  root.dataset.accent = accentMode;

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute('content', effectiveTheme);
  }

  const tokens = computeAccentForMode(accentMode, rgb, effectiveTheme, powerOn);
  const accentRgb = hexToRgb(tokens.accent);

  if (isOled) {
    // Ночной OLED: чистый #000000 и мягкий притушённый акцент без засветки
    root.style.setProperty('--bg-canvas', '#000000');
    root.style.setProperty('--bg-surface', '#0a0a0d');
    root.style.setProperty('--bg-surface-2', '#131318');
    root.style.setProperty('--bg-surface-pressed', '#1c1c23');
    root.style.setProperty('--bg-well', '#050507');
    root.style.setProperty('--dome-top', 'rgba(0, 0, 0, 0)');
    root.style.setProperty('--dome-mid', 'rgba(0, 0, 0, 0)');
    const mutedAccent = mixOklab(hexToRgb('#131318'), accentRgb, 0.56);
    const mutedBright = mixOklab(hexToRgb('#24242c'), hexToRgb(tokens.accentBright), 0.72);
    const mutedSoft = mixOklab(hexToRgb('#070709'), accentRgb, 0.16);
    root.style.setProperty('--accent', rgbToHex(mutedAccent));
    root.style.setProperty('--accent-bright', rgbToHex(mutedBright));
    root.style.setProperty('--accent-soft', rgbToHex(mutedSoft));
    root.style.setProperty('--accent-on', '#08080a');
  } else {
    const isDark = !isLight;
    const baseCanvas = hexToRgb(palette.canvas);
    const baseSurface = hexToRgb(palette.surface);
    const baseSurface2 = hexToRgb(palette.surface2);
    const basePressed = hexToRgb(palette.pressed);
    const baseWell = hexToRgb(palette.well);

    // Тончайшее OKLab-дыхание материала (для монохрома — нейтральное без цветного оттенка)
    const tintAllowed = powerOn && accentMode !== 'mono';
    const tintMult = resolvedThemeId === 'graphite' || resolvedThemeId === 'midnight' ? 0.65 : 1;
    const canvasMix = tintAllowed ? (isDark ? 0.042 : 0.024) * tintMult : 0;
    const surfMix = tintAllowed ? (isDark ? 0.052 : 0.02) * tintMult : 0;
    const surf2Mix = tintAllowed ? (isDark ? 0.048 : 0.028) * tintMult : 0;

    root.style.setProperty('--bg-canvas', rgbToHex(mixOklab(baseCanvas, accentRgb, canvasMix)));
    root.style.setProperty('--bg-surface', rgbToHex(mixOklab(baseSurface, accentRgb, surfMix)));
    root.style.setProperty('--bg-surface-2', rgbToHex(mixOklab(baseSurface2, accentRgb, surf2Mix)));
    root.style.setProperty(
      '--bg-surface-pressed',
      rgbToHex(mixOklab(basePressed, accentRgb, surf2Mix)),
    );
    root.style.setProperty('--bg-well', rgbToHex(mixOklab(baseWell, accentRgb, canvasMix)));

    if (powerOn && domeIntensity !== 'off') {
      const domeA1 = domeIntensity === 'rich' ? (isDark ? 0.34 : 0.34) : isDark ? 0.2 : 0.22;
      const domeA2 = domeIntensity === 'rich' ? (isDark ? 0.095 : 0.085) : isDark ? 0.045 : 0.04;
      const domeColor = accentMode === 'live' ? accentRgb : hexToRgb(tokens.accent);
      root.style.setProperty(
        '--dome-top',
        `rgba(${domeColor.r}, ${domeColor.g}, ${domeColor.b}, ${domeA1})`,
      );
      root.style.setProperty(
        '--dome-mid',
        `rgba(${domeColor.r}, ${domeColor.g}, ${domeColor.b}, ${domeA2})`,
      );
    } else {
      root.style.setProperty('--dome-top', 'rgba(0, 0, 0, 0)');
      root.style.setProperty('--dome-mid', 'rgba(0, 0, 0, 0)');
    }

    root.style.setProperty('--accent', tokens.accent);
    root.style.setProperty('--accent-bright', tokens.accentBright);
    root.style.setProperty('--accent-soft', tokens.accentSoft);
    root.style.setProperty('--accent-on', tokens.accentOn);
  }

  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    const appliedCanvas = root.style.getPropertyValue('--bg-canvas').trim();
    themeColorMeta.setAttribute('content', appliedCanvas || palette.statusBar);
  }
}
