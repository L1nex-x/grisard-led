import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { hexToRgb } from '../utils/colorMath';
import { bleManager } from './BleManager';
import { clampPercent } from './channelOrder';
import { interpolateOklabRgb } from './colorTransition';
import type { CustomDynamicPreset, DynamicTransitionStyle, RgbColor } from './types';

export const BUILTIN_DYNAMIC_PRESETS: readonly CustomDynamicPreset[] = [
  {
    id: 'sunset-amber',
    name: 'Закат',
    colors: ['#FF8833', '#E83B68', '#5540F2'],
    style: 'crossfade',
    stepSeconds: 4.5,
    builtIn: true,
  },
  {
    id: 'nordic-aurora',
    name: 'Сияние',
    colors: ['#24E6A8', '#14B5E0', '#6347FF'],
    style: 'crossfade',
    stepSeconds: 5.5,
    builtIn: true,
  },
  {
    id: 'fireplace',
    name: 'Камин',
    colors: ['#FF4618', '#FF8E2B', '#FFD27A'],
    style: 'breathe',
    stepSeconds: 3.2,
    builtIn: true,
  },
] as const;

export interface CustomDynamicSample {
  color: RgbColor;
  brightness: number;
  activeIndex: number;
  nextIndex: number;
  progress: number;
}

/**
 * Чистая детерминированная функция вычисления кадра кастомной «Динамики»:
 * — `crossfade`: бесшовное плавное перетекание в OKLab между цветами цепочки;
 * — `breathe`: синусоидальное дыхание яркости (14% -> base -> 14%), смена оттенка в нижней точке;
 * — `step`: чёткая ритмичная смена оттенков с мягкой 12% фазой сглаживания.
 */
export function sampleCustomDynamicFrame(
  colors: readonly RgbColor[],
  style: DynamicTransitionStyle,
  stepSeconds: number,
  elapsedMs: number,
  baseBrightness: number,
): CustomDynamicSample {
  const safeBr = clampPercent(baseBrightness, 1, 100);
  if (colors.length === 0) {
    return {
      color: { r: 235, g: 132, b: 52 },
      brightness: safeBr,
      activeIndex: 0,
      nextIndex: 0,
      progress: 0,
    };
  }
  if (colors.length === 1) {
    return {
      color: { ...colors[0] },
      brightness: safeBr,
      activeIndex: 0,
      nextIndex: 0,
      progress: 0,
    };
  }

  const stepMs = Math.max(800, Math.min(15_000, stepSeconds * 1000));
  const totalSteps = Math.max(0, elapsedMs) / stepMs;
  const activeIndex = Math.floor(totalSteps) % colors.length;
  const nextIndex = (activeIndex + 1) % colors.length;
  const progress = totalSteps - Math.floor(totalSteps);

  const from = colors[activeIndex];
  const to = colors[nextIndex];

  if (style === 'crossfade') {
    const smoothT = 0.5 - 0.5 * Math.cos(progress * Math.PI);
    return {
      color: interpolateOklabRgb(from, to, smoothT),
      brightness: safeBr,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  if (style === 'breathe') {
    const wave = Math.sin(progress * Math.PI);
    const floor = Math.max(8, Math.round(safeBr * 0.16));
    const br = clampPercent(floor + (safeBr - floor) * wave, 1, 100);
    return {
      color: { ...from },
      brightness: br,
      activeIndex,
      nextIndex,
      progress,
    };
  }

  const blend = progress > 0.88 ? (progress - 0.88) / 0.12 : 0;
  return {
    color: blend > 0 ? interpolateOklabRgb(from, to, blend) : { ...from },
    brightness: safeBr,
    activeIndex,
    nextIndex,
    progress,
  };
}

export interface DynamicEngineSnapshot {
  running: boolean;
  activeIndex: number;
  currentColor: RgbColor;
}

const MIN_TICK_STEP_MS = 42;

/**
 * Программный движок пользовательской «Динамики» (v1.4.0, независим от rAF):
 * — Работает на setInterval (65 мс) + нативном фоновом тикере LedBackgroundService (tickNow),
 *   поэтому продолжает плавно переливать ленту при свёрнутом приложении и выключенном экране;
 * — Уведомляет React только при смене индекса активного цвета (и только когда экран видим).
 */
export class CustomDynamicEngine {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private wakeLockSentinel: { release(): Promise<void> } | null = null;
  private bleReconnectUnsub: (() => void) | null = null;
  private startedAtMs = 0;
  private lastTickAtMs = 0;
  private useNativeBackground = true;

  private colors: RgbColor[] = BUILTIN_DYNAMIC_PRESETS[0].colors.map(hexToRgb);
  private style: DynamicTransitionStyle = 'crossfade';
  private stepSeconds = 4.5;
  private baseBrightness = 82;

  private snapshot: DynamicEngineSnapshot = {
    running: false,
    activeIndex: 0,
    currentColor: { r: 255, g: 136, b: 51 },
  };

  constructor() {
    this.bleReconnectUnsub = bleManager.onReconnected(() => {
      if (!this.snapshot.running) return;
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
    stepSeconds?: number;
    baseBrightness?: number;
  }): void {
    if (params.colors && params.colors.length >= 2) {
      this.colors = params.colors.map(hexToRgb);
    }
    if (params.style !== undefined) this.style = params.style;
    if (params.stepSeconds !== undefined) {
      this.stepSeconds = Math.max(0.8, Math.min(15, params.stepSeconds));
    }
    if (params.baseBrightness !== undefined) {
      this.baseBrightness = clampPercent(params.baseBrightness, 1, 100);
    }
  }

  start(): void {
    this.stop();
    bleManager.resetStreamDeadband();
    bleManager.setStreamActive(true);
    this.startedAtMs = Date.now();
    this.lastTickAtMs = this.startedAtMs;

    const first = sampleCustomDynamicFrame(
      this.colors,
      this.style,
      this.stepSeconds,
      0,
      this.baseBrightness,
    );
    bleManager.sendStreamFrame(first.color, first.brightness, true);

    this.snapshot = {
      running: true,
      activeIndex: first.activeIndex,
      currentColor: first.color,
    };
    this.notify();

    // На Android с активным LedBackgroundService (PARTIAL_WAKE_LOCK) не держим экран включённым
    if (!Capacitor.isNativePlatform() || !this.useNativeBackground) {
      void this.acquireWakeLock();
    }

    this.timer = setInterval(() => {
      this.tickNow(Date.now());
    }, 65);
  }

  /**
   * Выполняет один шаг генерации кадра и отправки в BLE.
   * Вызывается как локальным setInterval, так и нативным тикером LedBackgroundService в фоне.
   */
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
    );
    bleManager.sendStreamFrame(sample.color, sample.brightness, false);

    this.snapshot.currentColor = sample.color;
    if (sample.activeIndex !== this.snapshot.activeIndex) {
      this.snapshot = { ...this.snapshot, activeIndex: sample.activeIndex };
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
