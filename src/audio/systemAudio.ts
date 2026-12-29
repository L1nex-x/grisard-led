import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core';

export type NativeAudioTier = 'visualizer' | 'playbackCapture';

export interface SystemAudioFrame {
  bassEnergy: number;
  broadband: number;
  tier: NativeAudioTier;
  silent: boolean;
  timestamp: number;
}

export interface SystemAudioStateEvent {
  running: boolean;
  reason?: string;
}

export interface SystemAudioCapabilities {
  visualizerSupported: boolean;
  playbackCaptureSupported: boolean;
  apiLevel: number;
}

export interface SystemAudioPluginInterface {
  getCapabilities(): Promise<SystemAudioCapabilities>;
  startVisualizer(): Promise<{ started: boolean; tier: NativeAudioTier; captureSize?: number }>;
  startPlaybackCapture(): Promise<{ started: boolean; tier: NativeAudioTier }>;
  stopCapture(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'audioFrame',
    listenerFunc: (frame: unknown) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioState',
    listenerFunc: (state: SystemAudioStateEvent) => void,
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

  const tier: NativeAudioTier = obj.tier === 'playbackCapture' ? 'playbackCapture' : 'visualizer';
  const silent = Boolean(obj.silent);
  const timestamp =
    typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
      ? obj.timestamp
      : Date.now();

  return {
    bassEnergy,
    broadband,
    tier,
    silent,
    timestamp,
  };
}
