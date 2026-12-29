import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core';
import type { AudioStreamHealth, MusicFrequencyFocus } from './types';

export type NativeAudioTier = 'visualizer' | 'playbackCapture' | 'nativeMicrophone';
export type BackgroundKeepAliveMode = 'dynamic' | 'sleep' | 'sunrise' | 'timer';

export interface SystemAudioFrame {
  /** Суб-бас / бочка (35–140 Гц), 0..1 */
  bassEnergy: number;
  /** Голосовой / среднечастотный диапазон (180–2600 Гц), 0..1 */
  voiceEnergy: number;
  /** Верхний диапазон / хэты / тарелки (2600–8000 Гц), 0..1 */
  highEnergy: number;
  /** Широкополосный RMS уровень, 0..1 */
  broadband: number;
  tier: NativeAudioTier;
  silent: boolean;
  timestamp: number;
}

export interface SystemAudioStateEvent {
  running: boolean;
  reason?: string;
}

export interface AudioHealthEvent {
  status: AudioStreamHealth | string;
  restarts: number;
}

export interface BackgroundTickEvent {
  mode: BackgroundKeepAliveMode | string;
  timestamp: number;
}

export interface BackgroundStoppedEvent {
  reason: string;
}

export interface SystemAudioCapabilities {
  visualizerSupported: boolean;
  nativeMicrophoneSupported?: boolean;
  playbackCaptureSupported: boolean;
  backgroundServiceSupported?: boolean;
  apiLevel: number;
  ignoringBatteryOptimizations?: boolean;
  notificationsGranted?: boolean;
  backgroundRunning?: boolean;
}

export interface SystemAudioPluginInterface {
  getCapabilities(): Promise<SystemAudioCapabilities>;
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean }>;
  requestIgnoreBatteryOptimizations(): Promise<{ ignoring: boolean; opened: boolean }>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  restartAudioCapture(): Promise<{ restarted: boolean }>;
  startVisualizer(options?: { backgroundEnabled?: boolean }): Promise<{
    started: boolean;
    tier: NativeAudioTier;
    captureSize?: number;
    background?: boolean;
  }>;
  startMicrophone(options?: { backgroundEnabled?: boolean }): Promise<{
    started: boolean;
    tier: NativeAudioTier;
    background?: boolean;
  }>;
  startPlaybackCapture(): Promise<{
    started: boolean;
    tier: NativeAudioTier;
    background?: boolean;
  }>;
  startBackgroundKeepAlive(options: {
    mode: BackgroundKeepAliveMode;
    label?: string;
    tickIntervalMs?: number;
  }): Promise<{ started: boolean; mode?: string; reason?: string }>;
  stopBackgroundKeepAlive(): Promise<{ stopped: boolean }>;
  stopCapture(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'audioFrame',
    listenerFunc: (frame: unknown) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioHealth',
    listenerFunc: (event: AudioHealthEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioState',
    listenerFunc: (state: SystemAudioStateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'backgroundTick',
    listenerFunc: (event: BackgroundTickEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'backgroundStopped',
    listenerFunc: (event: BackgroundStoppedEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export const SystemAudio = registerPlugin<SystemAudioPluginInterface>('SystemAudio');

export function isNativeSystemAudioSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

function clampUnit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function parseTier(raw: unknown): NativeAudioTier {
  if (raw === 'playbackCapture') return 'playbackCapture';
  if (raw === 'nativeMicrophone') return 'nativeMicrophone';
  return 'visualizer';
}

/**
 * Валидирует и нормализует входящий 4-полосный FFT/PCM фрейм от нативного SystemAudioPlugin.
 * Возвращает null при повреждённых данных, чтобы DSP-движок никогда не получил NaN.
 */
export function parseSystemAudioFrame(raw: unknown): SystemAudioFrame | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const bassEnergy = clampUnit(obj.bassEnergy);
  const broadband = clampUnit(obj.broadband);
  if (bassEnergy === null || broadband === null) return null;

  const voiceEnergy = clampUnit(obj.voiceEnergy) ?? 0;
  const highEnergy = clampUnit(obj.highEnergy) ?? 0;

  const tier = parseTier(obj.tier);
  const silent = Boolean(obj.silent);
  const timestamp =
    typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
      ? obj.timestamp
      : Date.now();

  return {
    bassEnergy,
    voiceEnergy,
    highEnergy,
    broadband,
    tier,
    silent,
    timestamp,
  };
}

export interface FrequencyBands {
  bassEnergy: number;
  voiceEnergy: number;
  highEnergy: number;
  broadband: number;
}

/**
 * Вычисляет целевую энергию драйвера бита и общий уровень громкости по выбранному фокусу частот:
 * — `beat`: жёсткий приоритет суб-баса/бочки (35–140 Гц), вокал и верха подавлены;
 * — `balance`: универсальный ритм (суб-бас + нижняя середина; для микрофона учитывает голос);
 * — `voice`: акцент на вокале и речи (180–2600 Гц);
 * — `spectrum`: реакция на всю энергию трека (бас + середина + верха 2600–8000 Гц).
 */
export function combineBandsForFocus(
  bands: FrequencyBands,
  focus: MusicFrequencyFocus,
  isNativeMic = false,
): { driveEnergy: number; broadband: number } {
  const bass = Math.max(0, Math.min(1, Number.isFinite(bands.bassEnergy) ? bands.bassEnergy : 0));
  const voice = Math.max(
    0,
    Math.min(1, Number.isFinite(bands.voiceEnergy) ? bands.voiceEnergy : 0),
  );
  const high = Math.max(0, Math.min(1, Number.isFinite(bands.highEnergy) ? bands.highEnergy : 0));
  const broad = Math.max(0, Math.min(1, Number.isFinite(bands.broadband) ? bands.broadband : 0));

  switch (focus) {
    case 'beat': {
      // Изолируем суб-бас/бочку: приглушаем чистый вокал и тарелки, чтобы не было ложных вспышек
      const isolatedBass = Math.max(0, bass - voice * 0.16 - high * 0.08);
      return {
        driveEnergy: Math.min(1, isolatedBass),
        broadband: Math.min(1, Math.max(isolatedBass, broad * 0.72)),
      };
    }
    case 'voice': {
      const vocalDrive = Math.min(1, voice * 0.98 + bass * 0.14);
      return {
        driveEnergy: vocalDrive,
        broadband: Math.min(1, Math.max(voice * 0.96, broad * 0.75)),
      };
    }
    case 'spectrum': {
      const fullDrive = Math.max(bass * 0.94, voice * 0.84, high * 0.92);
      return {
        driveEnergy: Math.min(1, fullDrive),
        broadband: Math.min(1, Math.max(broad, fullDrive * 0.9)),
      };
    }
    default: {
      // 'balance': на нативном микрофоне усиливаем речевой диапазон, на цифровом потоке — суб-бас + мягкая середина
      if (isNativeMic) {
        return {
          driveEnergy: Math.min(1, Math.max(bass, voice * 0.92)),
          broadband: Math.min(1, Math.max(broad, voice * 0.95)),
        };
      }
      return {
        driveEnergy: Math.min(1, Math.max(bass, bass * 0.74 + voice * 0.34)),
        broadband: Math.min(1, Math.max(broad, voice * 0.58, high * 0.42)),
      };
    }
  }
}

/** Обратно совместимая обёртка для нативного SystemAudioFrame с выбором частотного акцента */
export function combineAudioFrameEnergies(
  frame: SystemAudioFrame,
  focus: MusicFrequencyFocus = 'balance',
): { driveEnergy: number; broadband: number } {
  return combineBandsForFocus(frame, focus, frame.tier === 'nativeMicrophone');
}
