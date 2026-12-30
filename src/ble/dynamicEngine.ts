import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { describeRgbColor, hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from '../utils/colorMath';
import { bleManager } from './BleManager';
import { clampByte, clampPercent } from './channelOrder';
import { interpolateOklabFloat, sampleOklabCatmullRomFloat } from './colorTransition';
import { hsvToFloatRgb, warpedAngleToHue } from './ledCalibration';
import { isNativeLedAvailable, NativeLed } from './nativeLed';
import type {
  CustomDynamicPreset,
  DynamicTransitionStyle,
  FloatRgb,
  RgbColor,
  SpectrumSubMode,
} from './types';

export interface DynamicStyleMeta {
  id: DynamicTransitionStyle;
  label: string;
  hint: string;
}

export const DYNAMIC_STYLES: readonly DynamicStyleMeta[] = [
  { id: 'crossfade', label: 'Перелив', hint: 'OKLab-сплайн без пауз' },
  { id: 'spectrum', label: 'Весь RGB', hint: 'Бесшовный 360° проход спектра' },
  { id: 'breathe', label: 'Дыхание', hint: 'Волна яркости со сменой внизу' },
  { id: 'pulse', label: 'Пульс', hint: 'Вспышка и бархатный спад' },
  { id: 'fire', label: 'Огонь', hint: 'Живое мерцание камина и свечи' },
  { id: 'sparkle', label: 'Искра', hint: 'Спокойный фон с акцентами' },
  { id: 'step', label: 'Смена', hint: 'Чёткий переход по шагам' },
  { id: 'strobe', label: 'Строб', hint: 'Контрастные вспышки в темпе' },
] as const;

export const VALID_DYNAMIC_STYLES: readonly DynamicTransitionStyle[] = DYNAMIC_STYLES.map(
  (s) => s.id,
);

/** Максимальная длительность одного шага (30 с) и витка «Весь RGB» (5..180 с) */
export const MAX_DYNAMIC_STEP_SECONDS = 30;
export const MIN_DYNAMIC_STEP_SECONDS = 0.3;
export const MIN_SPECTRUM_CYCLE_SECONDS = 5;
export const MAX_SPECTRUM_CYCLE_SECONDS = 180;

export const FULL_SPECTRUM_PRESET: CustomDynamicPreset = {
  id: 'full-rgb',
  name: 'Весь RGB',
  colors: ['#FF2E4D', '#FF9B26', '#E8F530', '#18E08A', '#18B8FF', '#8A48FF'],
  style: 'spectrum',
  spectrumMode: 'gamut',
  stepSeconds: 28,
  depth: 85,
  brightness: 82,
  builtIn: true,
};

/** 6 выверенных шаблонов для Студии Динамики */
export const BUILTIN_DYNAMIC_PRESETS: readonly CustomDynamicPreset[] = [
  {
    id: 'fireplace',
    name: 'Камин',
    colors: ['#FF3B14', '#FF7A1F', '#FFBE55'],
    style: 'fire',
    stepSeconds: 2.4,
    depth: 78,
    brightness: 74,
    builtIn: true,
  },
  {
    id: 'nordic-aurora',
    name: 'Северное сияние',
    colors: ['#12E09E', '#14A6E8', '#6E48FF', '#29D9C2'],
    style: 'crossfade',
    stepSeconds: 5.2,
    depth: 78,
    brightness: 82,
    builtIn: true,
  },
  {
    id: 'neon-tokyo',
    name: 'Неон-Токио',
    colors: ['#FF2A7A', '#7B3CFF', '#00D2FF'],
    style: 'pulse',
    stepSeconds: 2.6,
    depth: 82,
    brightness: 88,
    builtIn: true,
  },
  {
    id: 'sunset-amber',
    name: 'Закат на море',
    colors: ['#FF6B2B', '#FF3E6C', '#6B3DE8', '#FFAD52'],
    style: 'crossfade',
    stepSeconds: 4.8,
    depth: 74,
    brightness: 78,
    builtIn: true,
  },
  {
    id: 'cyberpunk',
    name: 'Киберпанк',
    colors: ['#1E3CFF', '#FF1E8E', '#00F0FF', '#FFE14D'],
    style: 'sparkle',
    stepSeconds: 1.8,
    depth: 84,
    brightness: 86,
    builtIn: true,
  },
  {
    id: 'night-lounge',
    name: 'Ночной лаунж',
    colors: ['#FF8F3C', '#D94C58', '#8C4AE8'],
    style: 'breathe',
    stepSeconds: 4.6,
    depth: 62,
    brightness: 54,
    builtIn: true,
  },
] as const;

/** Генерирует гармоничную LED-палитру (4 оттенка) от базового цвета для кнопки «Гармония» */
export function generateHarmonicPalette(baseRgb: RgbColor, variant = 0): string[] {
  const hsv = rgbToHsv(baseRgb);
  const sat = Math.max(72, Math.min(100, hsv.s < 25 ? 88 : hsv.s));
  const offsetsList: readonly (readonly number[])[] = [
    [0, 32, -28, 175], // тёпло-аналоговая с контрастным акцентом
    [0, 120, 240, 40], // триада
    [0, 155, 205, 25], // расщеплённый комплемент
    [0, 55, 110, 165, 220], // плавный 5-ступенчатый спектр
  ];
  const offsets = offsetsList[Math.abs(variant) % offsetsList.length];
  return offsets.map((deg) => {
    const h = (((hsv.h + deg) % 360) + 360) % 360;
    return rgbToHex(hsvToRgb({ h, s: sat, v: 100 }));
  });
}

/** Расширяет текущую цепочку ещё на 4 гармоничных оттенка без ограничения длины */
export function appendHarmonicSteps(currentHexes: readonly string[], variant = 0): string[] {
  const seedHex = currentHexes[currentHexes.length - 1] ?? '#FF7A1F';
  const hsv = rgbToHsv(hexToRgb(seedHex));
  const sat = Math.max(74, Math.min(100, hsv.s < 25 ? 88 : hsv.s));
  const shift = 28 + (Math.abs(variant) % 3) * 18;
  const added = [1, 2, 3, 4].map((step) => {
    const h = (((hsv.h + step * shift) % 360) + 360) % 360;
    return rgbToHex(hsvToRgb({ h, s: sat, v: 100 }));
  });
  return [...currentHexes, ...added];
}

export interface CustomDynamicSample {
  color: RgbColor;
  /** Дробный цвет (0..255 float) до самого последнего округления */
  colorFloat: FloatRgb;
  brightness: number;
  /** Дробная яркость (0..100 float) */
  brightnessFloat: number;
  activeIndex: number;
  nextIndex: number;
  progress: number;
}

function toRoundedRgb(f: FloatRgb): RgbColor {
  return { r: clampByte(f.r), g: clampByte(f.g), b: clampByte(f.b) };
}

/**
 * Чистая O(1) функция вычисления кадра для всех 7 алгоритмов Динамики (поддерживает 2..∞ цветов,
 * 1-в-1 математика с LedProtocolCodec.java v1.7.0):
 * — В `crossfade` (Перелив) на 3+ цветах использует замкнутый OKLab Catmull-Rom сплайн без изломов и пауз;
 * — Хранит дробную точность `colorFloat` и `brightnessFloat` до финального байта BLE-пакета.
 */
/**
 * Несоизмеримые частоты золотого сечения (φ ≈ 1.61803398875) для 2D/3D-спирали полного цветового охвата:
 * траектория годами не повторяет одни и те же точки и проходит десятки тысяч уникальных RGB-триплетов!
 * 1-к-1 синхронизировано с LedProtocolCodec.java.
 */
const GAMUT_SAT_FREQ = 0.38196601125; // 1 / φ²
const GAMUT_HUE_MOD_FREQ = 0.2360679775; // 1 / φ³
const GAMUT_VAL_MOD_FREQ = 0.14589803375; // 1 / φ⁴

export function sampleCustomDynamicFrame(
  colors: readonly RgbColor[],
  style: DynamicTransitionStyle,
  stepSeconds: number,
  elapsedMs: number,
  baseBrightness: number,
  depthPct = 70,
  spectrumMode: SpectrumSubMode = 'gamut',
): CustomDynamicSample {
  const safeBr = Math.max(1, Math.min(100, baseBrightness));

  // Режим «Весь RGB» v1.8.2 (1-к-1 с LedProtocolCodec.java):
  // — `gamut` (Макс. цветов, по умолчанию): бесконечная 3-осевая золотая спираль полного охвата (сочный край + пастели + центр);
  // — `ring`  (Чистый круг): плавный 360°-периметр с максимальным разрешением ШИМ.
  if (style === 'spectrum') {
    const cycleSec = Math.max(
      MIN_SPECTRUM_CYCLE_SECONDS,
      Math.min(MAX_SPECTRUM_CYCLE_SECONDS, stepSeconds),
    );
    const t = Math.max(0, elapsedMs) / (cycleSec * 1000);
    const rawPhase = t % 1;
    const phase01 = rawPhase < 0 ? rawPhase + 1 : rawPhase;
    const safeDepth = clampPercent(depthPct, 0, 100);

    let colorFloat: FloatRgb;
    if (spectrumMode === 'ring') {
      const hue = warpedAngleToHue(phase01 * 360);
      const sat = 25 + (safeDepth / 100) * 75;
      colorFloat = hsvToFloatRgb(hue, sat, 100);
    } else {
      // Ось 1: перцептивно выровненный оттенок 0..360° + плавный иррациональный микро-сдвиг
      const twoPi = 2 * Math.PI;
      const microHueWave = 7.5 * Math.sin(twoPi * t * GAMUT_HUE_MOD_FREQ + 0.7);
      const angleDeg = (((t * 360 + microHueWave) % 360) + 360) % 360;
      const hue = warpedAngleToHue(angleDeg);

      // Ось 2: несоизмеримое дыхание насыщенности от 100% края к пастельному/белому центру
      const satWave1 = 0.5 - 0.5 * Math.cos(twoPi * t * GAMUT_SAT_FREQ);
      const satWave2 = 0.5 + 0.5 * Math.sin(twoPi * t * GAMUT_HUE_MOD_FREQ);
      const pastelReach = (safeDepth / 100) * 0.88;
      const satDrop = pastelReach * satWave1 * (0.58 + 0.42 * satWave2);
      const sat = Math.max(10, Math.min(100, 100 * (1 - satDrop)));

      // Ось 3: тонкий сдвиг теплоты/акцента V ∈ [90..100%] для ещё большего числа уникальных триплетов
      const val = 95 + 5 * Math.cos(twoPi * t * GAMUT_VAL_MOD_FREQ);
      colorFloat = hsvToFloatRgb(hue, sat, val);
    }

    const stepIdx = Math.floor(phase01 * 12) % 12;
    return {
      color: toRoundedRgb(colorFloat),
      colorFloat,
      brightness: clampPercent(safeBr, 1, 100),
      brightnessFloat: safeBr,
      activeIndex: stepIdx,
      nextIndex: (stepIdx + 1) % 12,
      progress: (phase01 * 12) % 1,
    };
  }

  if (colors.length === 0) {
    const def = { r: 245, g: 146, b: 64 };
    return {
      color: def,
      colorFloat: def,
      brightness: clampPercent(safeBr, 1, 100),
      brightnessFloat: safeBr,
      activeIndex: 0,
      nextIndex: 0,
      progress: 0,
    };
  }
  if (colors.length === 1) {
    const one = { ...colors[0] };
    return {
      color: one,
      colorFloat: one,
      brightness: clampPercent(safeBr, 1, 100),
      brightnessFloat: safeBr,
      activeIndex: 0,
      nextIndex: 0,
      progress: 0,
    };
  }

  const depth = clampPercent(depthPct, 0, 100) / 100;
  const clampedStepSec = Math.max(
    MIN_DYNAMIC_STEP_SECONDS,
    Math.min(MAX_DYNAMIC_STEP_SECONDS, stepSeconds),
  );
  const stepMs = clampedStepSec * 1000;
  const totalSteps = Math.max(0, elapsedMs) / stepMs;
  const activeIndex = Math.floor(totalSteps) % colors.length;
  const nextIndex = (activeIndex + 1) % colors.length;
  const progress = totalSteps - Math.floor(totalSteps);

  const from = colors[activeIndex];
  const to = colors[nextIndex];

  if (style === 'breathe') {
    const wave = Math.sin(progress * Math.PI);
    const minFrac = 0.06 + (1 - depth) * 0.55;
    const floor = Math.max(2, safeBr * minFrac);
    const brFloat = Math.max(1, Math.min(100, floor + (safeBr - floor) * wave));
    return {
      color: { ...from },
      colorFloat: { ...from },
      brightness: clampPercent(brFloat, 1, 100),
      brightnessFloat: brFloat,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  if (style === 'pulse') {
    const env =
      progress < 0.14 ? progress / 0.14 : Math.exp(-(progress - 0.14) * (3.2 + depth * 3.0));
    const minFrac = Math.max(0, 0.55 - depth * 0.52);
    const floor = safeBr * minFrac;
    const brFloat = Math.max(0, Math.min(100, floor + (safeBr - floor) * env));
    return {
      color: { ...from },
      colorFloat: { ...from },
      brightness: clampPercent(brFloat, 0, 100),
      brightnessFloat: brFloat,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  if (style === 'fire') {
    const tSec = (elapsedMs / 1000) * (3.2 / Math.max(0.6, clampedStepSec));
    const n1 = Math.sin(tSec * 2.13) * 0.42;
    const n2 = Math.sin(tSec * 5.71 + 1.3) * 0.28;
    const n3 = Math.sin(tSec * 11.3 + 2.7) * 0.18;
    const n4 = Math.sin(tSec * 19.4 + 0.4) * 0.12;
    const flame = Math.max(0, Math.min(1, 0.52 + (n1 + n2 + n3 + n4) * 0.48));
    const colorFloat = interpolateOklabFloat(from, to, flame);
    const minFrac = 0.28 + (1 - depth) * 0.42;
    const brFloat = Math.max(4, Math.min(100, safeBr * (minFrac + (1 - minFrac) * flame)));
    return {
      color: toRoundedRgb(colorFloat),
      colorFloat,
      brightness: clampPercent(brFloat, 4, 100),
      brightnessFloat: brFloat,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  if (style === 'sparkle') {
    const baseColor = colors[0];
    const accentIdx = colors.length > 1 ? 1 + (activeIndex % (colors.length - 1)) : 0;
    const sparkColor = colors[accentIdx];
    const sparkEnv = progress < 0.22 ? Math.sin((progress / 0.22) * Math.PI) : 0;
    const colorFloat = interpolateOklabFloat(
      baseColor,
      sparkColor,
      sparkEnv * (0.55 + depth * 0.45),
    );
    const baseFrac = 0.48 + (1 - depth) * 0.34;
    const brFloat = Math.max(6, Math.min(100, safeBr * (baseFrac + (1 - baseFrac) * sparkEnv)));
    return {
      color: toRoundedRgb(colorFloat),
      colorFloat,
      brightness: clampPercent(brFloat, 6, 100),
      brightnessFloat: brFloat,
      activeIndex: accentIdx,
      nextIndex,
      progress,
    };
  }

  if (style === 'strobe') {
    const duty = 0.18 + (1 - depth) * 0.28;
    const lit = progress < duty;
    const floor = depth > 0.7 ? 0 : Math.max(0, safeBr * (1 - depth) * 0.35);
    const brFloat = lit ? safeBr : floor;
    return {
      color: { ...from },
      colorFloat: { ...from },
      brightness: clampPercent(brFloat, 0, 100),
      brightnessFloat: brFloat,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  if (style === 'step') {
    const blendWindow = 0.04 + (1 - depth) * 0.22;
    const blend = progress > 1 - blendWindow ? (progress - (1 - blendWindow)) / blendWindow : 0;
    const colorFloat = blend > 0 ? interpolateOklabFloat(from, to, blend) : { ...from };
    return {
      color: toRoundedRgb(colorFloat),
      colorFloat,
      brightness: clampPercent(safeBr, 1, 100),
      brightnessFloat: safeBr,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  // 'crossfade' v1.7.0: замкнутый OKLab Catmull-Rom сплайн с равномерной скоростью без изломов!
  // При depth < 100 добавляется мягкая задержка у узлового цвета; при depth >= 70 — непрерывный поток.
  const hold = Math.max(0, (0.7 - depth) * 0.45);
  const normP = progress <= hold ? 0 : (progress - hold) / Math.max(0.05, 1 - hold);
  // Для 3+ цветов Catmull-Rom даёт непрерывную касательную; при сильном hold мягко сглаживаем вход
  const splineT = hold > 0.01 ? 0.5 - 0.5 * Math.cos(normP * Math.PI) : normP;
  const colorFloat = sampleOklabCatmullRomFloat(colors, activeIndex, splineT);
  return {
    color: toRoundedRgb(colorFloat),
    colorFloat,
    brightness: clampPercent(safeBr, 1, 100),
    brightnessFloat: safeBr,
    activeIndex,
    nextIndex,
    progress,
  };
}

export interface DynamicEngineSnapshot {
  running: boolean;
  activeIndex: number;
  currentColor: RgbColor;
  currentBrightness: number;
}

const MIN_TICK_STEP_MS = 26;

/**
 * Программный и нативный движок Динамики v1.7.0 (30–35 Гц + неограниченное число цветов):
 * — На Android запускает адаптивный 30–35 Гц Java-движок внутри LedBackgroundService;
 * — На ПК / в Demo работает локально с шагом ~32 мс (~31 Гц) и атомарными RGB-пакетами.
 */
export class CustomDynamicEngine {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private nativeFrameHandle: PluginListenerHandle | null = null;
  private wakeLockSentinel: { release(): Promise<void> } | null = null;
  private bleReconnectUnsub: (() => void) | null = null;
  private startedAtMs = 0;
  private lastTickAtMs = 0;
  private useNativeBackground = true;

  private colorHexes: string[] = [...BUILTIN_DYNAMIC_PRESETS[0].colors];
  private colors: RgbColor[] = BUILTIN_DYNAMIC_PRESETS[0].colors.map(hexToRgb);
  private style: DynamicTransitionStyle = BUILTIN_DYNAMIC_PRESETS[0].style;
  private spectrumMode: SpectrumSubMode = 'gamut';
  private stepSeconds = BUILTIN_DYNAMIC_PRESETS[0].stepSeconds;
  private depth = BUILTIN_DYNAMIC_PRESETS[0].depth ?? 72;
  private baseBrightness = 82;
  private label = BUILTIN_DYNAMIC_PRESETS[0].name;
  private lastColorName = '';
  private lastNameCheckAtMs = 0;

  private snapshot: DynamicEngineSnapshot = {
    running: false,
    activeIndex: 0,
    currentColor: hexToRgb(BUILTIN_DYNAMIC_PRESETS[0].colors[0]),
    currentBrightness: 82,
  };

  constructor() {
    this.bleReconnectUnsub = bleManager.onReconnected(() => {
      if (!this.snapshot.running || isNativeLedAvailable()) return;
      bleManager.resetStreamDeadband();
      bleManager.setStreamActive(true);
      this.tickNow(Date.now());
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DynamicEngineSnapshot => this.snapshot;

  setUseNativeBackground(enabled: boolean): void {
    this.useNativeBackground = enabled;
  }

  updateParams(params: {
    colors?: string[];
    style?: DynamicTransitionStyle;
    spectrumMode?: SpectrumSubMode;
    stepSeconds?: number;
    depth?: number;
    baseBrightness?: number;
    label?: string;
  }): void {
    if (params.colors && params.colors.length >= 2) {
      // Без верхнего ограничения длины цепочки!
      this.colorHexes = [...params.colors];
      this.colors = this.colorHexes.map(hexToRgb);
    }
    if (params.style !== undefined) this.style = params.style;
    if (params.spectrumMode !== undefined) this.spectrumMode = params.spectrumMode;
    if (params.stepSeconds !== undefined) {
      this.stepSeconds = Math.max(
        MIN_DYNAMIC_STEP_SECONDS,
        Math.min(MAX_SPECTRUM_CYCLE_SECONDS, params.stepSeconds),
      );
    }
    if (params.depth !== undefined) {
      this.depth = clampPercent(params.depth, 0, 100);
    }
    if (params.baseBrightness !== undefined) {
      this.baseBrightness = clampPercent(params.baseBrightness, 1, 100);
    }
    if (params.label !== undefined) {
      this.label = params.label;
    }

    if (this.snapshot.running && isNativeLedAvailable() && !bleManager.getSnapshot().isDemo) {
      void NativeLed.updateNativeDynamicParams({
        colors: this.colorHexes,
        style: this.style,
        spectrumMode: this.spectrumMode,
        stepSeconds: this.stepSeconds,
        depth: this.depth,
        brightness: this.baseBrightness,
        label: this.label,
      }).catch(() => {});
    }
  }

  start(): void {
    this.stop();
    this.startedAtMs = Date.now();
    this.lastTickAtMs = this.startedAtMs;

    const first = sampleCustomDynamicFrame(
      this.colors,
      this.style,
      this.stepSeconds,
      0,
      this.baseBrightness,
      this.depth,
      this.spectrumMode,
    );
    this.lastColorName = describeRgbColor(first.color);

    this.snapshot = {
      running: true,
      activeIndex: first.activeIndex,
      currentColor: first.color,
      currentBrightness: first.brightness,
    };
    this.notify();

    if (isNativeLedAvailable() && !bleManager.getSnapshot().isDemo) {
      void this.startNativeAndroidDynamic();
      return;
    }

    bleManager.resetStreamDeadband();
    bleManager.setStreamActive(true);
    bleManager.sendStreamFrame(first.colorFloat, first.brightnessFloat, true);

    if (!Capacitor.isNativePlatform() || !this.useNativeBackground) {
      void this.acquireWakeLock();
    }

    this.timer = setInterval(() => {
      this.tickNow(Date.now());
    }, 32);
  }

  private async startNativeAndroidDynamic(): Promise<void> {
    try {
      this.nativeFrameHandle = await NativeLed.addListener('dynamicFrame', (ev) => {
        if (!this.snapshot.running) return;
        const nextColor = { r: ev.r, g: ev.g, b: ev.b };
        this.snapshot.currentColor = nextColor;
        this.snapshot.currentBrightness = ev.brightness;
        const nextName =
          this.style === 'spectrum' ? describeRgbColor(nextColor) : this.lastColorName;
        const nameChanged = this.style === 'spectrum' && nextName !== this.lastColorName;
        if (ev.activeIndex !== this.snapshot.activeIndex || nameChanged) {
          this.lastColorName = nextName;
          this.snapshot = {
            ...this.snapshot,
            activeIndex: ev.activeIndex,
            currentColor: nextColor,
          };
          if (typeof document === 'undefined' || !document.hidden) {
            this.notify();
          }
        }
      });

      await NativeLed.startNativeDynamic({
        colors: this.colorHexes,
        style: this.style,
        spectrumMode: this.spectrumMode,
        stepSeconds: this.stepSeconds,
        depth: this.depth,
        brightness: this.baseBrightness,
        label: this.label,
      });
    } catch {
      bleManager.resetStreamDeadband();
      bleManager.setStreamActive(true);
      this.timer = setInterval(() => {
        this.tickNow(Date.now());
      }, 32);
    }
  }

  tickNow(nowMs = Date.now()): boolean {
    if (!this.snapshot.running) return false;
    if (nowMs - this.lastTickAtMs < MIN_TICK_STEP_MS) return false;
    this.lastTickAtMs = nowMs;

    const sample = sampleCustomDynamicFrame(
      this.colors,
      this.style,
      this.stepSeconds,
      nowMs - this.startedAtMs,
      this.baseBrightness,
      this.depth,
      this.spectrumMode,
    );
    bleManager.sendStreamFrame(sample.colorFloat, sample.brightnessFloat, false);

    this.snapshot.currentColor = sample.color;
    this.snapshot.currentBrightness = sample.brightness;
    // В «Весь RGB» проверяем смену русского названия не чаще раза в 180 мс (экономит CPU и убирает ре-рендерный спам)
    let nameChanged = false;
    let nextName = this.lastColorName;
    if (this.style === 'spectrum' && nowMs - this.lastNameCheckAtMs >= 180) {
      this.lastNameCheckAtMs = nowMs;
      nextName = describeRgbColor(sample.color);
      nameChanged = nextName !== this.lastColorName;
    }
    if (sample.activeIndex !== this.snapshot.activeIndex || nameChanged) {
      this.lastColorName = nextName;
      this.snapshot = {
        ...this.snapshot,
        activeIndex: sample.activeIndex,
        currentColor: sample.color,
      };
      if (typeof document === 'undefined' || !document.hidden) {
        this.notify();
      }
    }
    return true;
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.nativeFrameHandle) {
      void this.nativeFrameHandle.remove().catch(() => {});
      this.nativeFrameHandle = null;
    }
    if (isNativeLedAvailable()) {
      void NativeLed.stopNativeDynamic().catch(() => {});
    }
    bleManager.setStreamActive(false);
    void this.releaseWakeLock();
    if (this.snapshot.running) {
      this.snapshot = { ...this.snapshot, running: false };
      this.notify();
    }
  }

  dispose(): void {
    this.stop();
    if (this.bleReconnectUnsub) {
      this.bleReconnectUnsub();
      this.bleReconnectUnsub = null;
    }
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private async acquireWakeLock(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      try {
        await KeepAwake.keepAwake();
        return;
      } catch {
        // fallback
      }
    }
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      try {
        const nav = navigator as Navigator & {
          wakeLock: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
        };
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
      } catch {
        // ignore
      }
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      try {
        await KeepAwake.allowSleep();
      } catch {
        // ignore
      }
    }
    if (this.wakeLockSentinel) {
      try {
        await this.wakeLockSentinel.release();
      } catch {
        // ignore
      }
      this.wakeLockSentinel = null;
    }
  }
}

export const customDynamicEngine = new CustomDynamicEngine();
