import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core';

export type NativeAudioTier = 'visualizer' | 'playbackCapture' | 'nativeMicrophone';
export type BackgroundKeepAliveMode = 'dynamic' | 'sleep' | 'sunrise' | 'timer';

export interface SystemAudioFrame {
  /** Суб-бас / бочка (40–160 Гц), 0..1 */
  bassEnergy: number;
  /** Голосовой / среднечастотный диапазон (160–2500 Гц), 0..1 */
  voiceEnergy: number;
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
  startVisualizer(options?: { backgroundEnabled?: boolean }): Promise<{
    started: boolean;
    tier: NativeAudioTier;
    captureSize?: number;
    background?: boolean;
  }>;
  startMicrophone(options?: {
    backgroundEnabled?: boolean;
  }): Promise<{ started: boolean; tier: NativeAudioTier; background?: boolean }>;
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
 * Валидирует и нормализует входящий FFT/PCM фрейм от нативного SystemAudioPlugin.
 * Возвращает null при повреждённых данных, чтобы DSP-движок никогда не получил NaN.
 */
export function parseSystemAudioFrame(raw: unknown): SystemAudioFrame | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const bassEnergy = clampUnit(obj.bassEnergy);
  const broadband = clampUnit(obj.broadband);
  if (bassEnergy === null || broadband === null) return null;

  const voiceParsed = clampUnit(obj.voiceEnergy);
  const voiceEnergy = voiceParsed ?? 0;

  const tier = parseTier(obj.tier);
  const silent = Boolean(obj.silent);
  const timestamp =
    typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
      ? obj.timestamp
      : Date.now();

  return {
    bassEnergy,
    voiceEnergy,
    broadband,
    tier,
    silent,
    timestamp,
  };
}

/**
 * Преобразует многополосный нативный фрейм в пару энергий для BeatDetector:
 * — Для нативного микрофона (`nativeMicrophone`) объединяет суб-бас (40–160 Гц) и голосовой диапазон
 *   (160–2500 Гц), чтобы лента живо реагировала и на голос в комнате, и на музыку из колонок;
 * — Для системного звука (`visualizer` / `playbackCapture`) сохраняет чистый удар по суб-басу.
 */
export function combineAudioFrameEnergies(frame: SystemAudioFrame): {
  driveEnergy: number;
  broadband: number;
} {
  if (frame.tier === 'nativeMicrophone') {
    return {
      driveEnergy: Math.min(1, Math.max(frame.bassEnergy, frame.voiceEnergy * 0.92)),
      broadband: Math.min(1, Math.max(frame.broadband, frame.voiceEnergy * 0.95)),
    };
  }
  return {
    driveEnergy: frame.bassEnergy,
    broadband: Math.min(1, Math.max(frame.broadband, frame.voiceEnergy * 0.55)),
  };
}
