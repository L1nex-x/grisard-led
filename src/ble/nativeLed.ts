import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core';
import type {
  ChannelOrder,
  ChipSpectrumStyle,
  CircadianKind,
  DynamicTransitionStyle,
  LedCalibrationProfile,
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SpectrumSubMode,
  StreamSmoothnessMode,
} from './types';

export interface NativeBleStateEvent {
  status: 'disconnected' | 'scanning' | 'connecting' | 'reconnecting' | 'connected';
  deviceId?: string;
  deviceName?: string;
  protocol: ProtocolId;
  rssi?: number;
  isScanning: boolean;
  reconnectAttempt: number;
  recoveriesCount: number;
  writeTimeouts: number;
  adaptiveIntervalMs?: number;
  lastError?: string;
}

export interface NativeScanDeviceEvent {
  deviceId: string;
  name: string;
  rssi: number;
  detectedProtocol?: ProtocolId;
  isKnownLed: boolean;
}

export interface NativeAudioTelemetryEvent {
  level: number;
  bass: number;
  threshold: number;
  envelope: number;
  vibeEnergy?: number;
  vibeFactor?: number;
  isBeat: boolean;
  r: number;
  g: number;
  b: number;
  brightness: number;
  musicMode: 'pulse' | 'rhythm' | 'boost' | 'flow';
  tier: string;
  silent: boolean;
}

export interface NativeDynamicFrameEvent {
  r: number;
  g: number;
  b: number;
  brightness: number;
  activeIndex: number;
}

export interface NativeCircadianFrameEvent {
  kind: CircadianKind;
  progress: number;
  remainingMinutes: number;
  r: number;
  g: number;
  b: number;
  brightness: number;
  completed: boolean;
}

export interface NativeLiveDynamicSnapshot {
  running: boolean;
  style: DynamicTransitionStyle;
  spectrumMode: SpectrumSubMode;
  chipStyle?: ChipSpectrumStyle;
  stepSeconds: number;
  depth: number;
  brightness: number;
  label: string;
  colors?: string[];
}

export interface NativeDiagnosticsResult extends NativeBleStateEvent {
  activeEngine: 'none' | 'music' | 'dynamic' | 'circadian' | 'alarm';
  backgroundRunning: boolean;
  audioTier: string;
  audioHealth: string;
  audioRestarts: number;
  ignoringBatteryOptimizations: boolean;
  notificationsGranted: boolean;
  canScheduleExactAlarms: boolean;
  playbackCaptureSupported: boolean;
  apiLevel: number;
  power: boolean;
  liveDynamic?: NativeLiveDynamicSnapshot;
}

export interface NativeLedPluginInterface {
  getDiagnostics(): Promise<NativeDiagnosticsResult>;
  setUiVisibility(opts: { visible: boolean }): Promise<void>;
  requestBlePermissions(): Promise<{ granted: boolean }>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  canScheduleExactAlarms(): Promise<{ granted: boolean }>;
  openExactAlarmSettings(): Promise<{ granted: boolean; opened: boolean }>;
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean }>;
  requestIgnoreBatteryOptimizations(): Promise<{ ignoring: boolean; opened: boolean }>;

  updateConfig(opts: {
    protocolOverride: ProtocolSelection;
    channelOrder: ChannelOrder;
    calProfile: LedCalibrationProfile;
    balR: number;
    balG: number;
    balB: number;
    streamSmoothness?: StreamSmoothnessMode;
    staticDimming?: 'hardware' | 'software';
    turnOnFloorG?: number;
    turnOnFloorB?: number;
    customStripName?: string;
  }): Promise<void>;
  startScan(opts?: { durationMs?: number }): Promise<void>;
  stopScan(): Promise<void>;
  connect(opts: {
    deviceId: string;
    deviceName?: string;
    preferredProtocol?: ProtocolId;
    silent?: boolean;
  }): Promise<{ started: boolean }>;
  disconnect(): Promise<void>;

  sendPower(opts: { on: boolean }): Promise<void>;
  morphPower(opts: {
    on: boolean;
    r: number;
    g: number;
    b: number;
    brightness: number;
    durationMs: number;
  }): Promise<void>;
  sendColor(opts: { r: number; g: number; b: number; brightness: number }): Promise<void>;
  morphColor(opts: {
    r: number;
    g: number;
    b: number;
    brightness: number;
    durationMs: number;
    alsoUpdateBrightness?: boolean;
  }): Promise<void>;
  sendDragFrame(opts: { r: number; g: number; b: number; brightness: number }): Promise<void>;
  sendAtomicRgb(opts: {
    r: number;
    g: number;
    b: number;
    brightness: number;
    isFinal?: boolean;
  }): Promise<void>;
  sendBrightness(opts: { r: number; g: number; b: number; brightness: number }): Promise<void>;
  sendHardwareMode(opts: {
    mode: string;
    speed: number;
    r: number;
    g: number;
    b: number;
    brightness: number;
  }): Promise<void>;
  sendHardwareSpeed(opts: { mode: string; speed: number }): Promise<void>;
  sendChipSpectrum(opts: {
    chipStyle: ChipSpectrumStyle;
    speed: number;
    brightness: number;
  }): Promise<void>;
  updateChipSpeed(opts: { chipStyle: ChipSpectrumStyle; speed: number }): Promise<void>;
  updateChipBrightness(opts: { brightness: number }): Promise<void>;

  startNativeMusic(opts: {
    source: 'visualizer' | 'microphone' | 'playbackCapture';
    musicMode: 'pulse' | 'rhythm' | 'boost' | 'flow';
    sensitivity: number;
    focus: 'beat' | 'balance' | 'voice' | 'spectrum';
    punch: number;
    floor: number;
    cooldownMs: number;
    vibeDepth?: number;
    baseColor: RgbColor;
    baseBrightness: number;
    palette: RgbColor[];
    baseKind?: 'color' | 'dynamic';
    dynamicColors?: string[];
    dynamicStyle?: DynamicTransitionStyle;
    dynamicStepSeconds?: number;
    dynamicDepth?: number;
    spectrumMode?: SpectrumSubMode;
    backdropLabel?: string;
  }): Promise<{ started: boolean; tier: string }>;
  updateNativeMusicParams(opts: {
    musicMode?: 'pulse' | 'rhythm' | 'boost' | 'flow';
    sensitivity?: number;
    focus?: 'beat' | 'balance' | 'voice' | 'spectrum';
    punch?: number;
    floor?: number;
    cooldownMs?: number;
    vibeDepth?: number;
    baseBrightness?: number;
    palette?: RgbColor[];
    baseKind?: 'color' | 'dynamic';
    dynamicColors?: string[];
    dynamicStyle?: DynamicTransitionStyle;
    dynamicStepSeconds?: number;
    dynamicDepth?: number;
    spectrumMode?: SpectrumSubMode;
    backdropLabel?: string;
  }): Promise<void>;
  setNativeMusicColorImmediate(opts: {
    r: number;
    g: number;
    b: number;
    forcePulse: boolean;
  }): Promise<void>;
  stopNativeMusic(): Promise<void>;
  restartNativeAudio(): Promise<{ restarted: boolean }>;

  startNativeDynamic(opts: {
    colors: string[];
    style: DynamicTransitionStyle;
    stepSeconds: number;
    depth: number;
    brightness: number;
    spectrumMode?: SpectrumSubMode;
    chipStyle?: ChipSpectrumStyle;
    label?: string;
  }): Promise<{ started: boolean }>;
  updateNativeDynamicParams(opts: {
    colors?: string[];
    style?: DynamicTransitionStyle;
    stepSeconds?: number;
    depth?: number;
    brightness?: number;
    spectrumMode?: SpectrumSubMode;
    chipStyle?: ChipSpectrumStyle;
    label?: string;
  }): Promise<void>;
  stopNativeDynamic(): Promise<void>;

  startNativeCircadian(opts: {
    kind: CircadianKind;
    durationMinutes: number;
    startBrightness: number;
  }): Promise<{ started: boolean }>;
  stopNativeCircadian(): Promise<void>;

  setSleepTimer(opts: {
    endAtMs: number;
    softFade: boolean;
    mode?: string;
    clockLabel?: string | null;
  }): Promise<{ scheduled: boolean; exact: boolean }>;
  cancelSleepTimer(): Promise<void>;
  setSchedules(opts: { schedulesJson: string }): Promise<{ exact: boolean }>;

  addListener(
    eventName: 'bleState',
    listenerFunc: (event: NativeBleStateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'scanDevice',
    listenerFunc: (event: NativeScanDeviceEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioTelemetry',
    listenerFunc: (event: NativeAudioTelemetryEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioHealth',
    listenerFunc: (event: { status: string; restarts: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioState',
    listenerFunc: (event: { running: boolean; reason?: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'dynamicFrame',
    listenerFunc: (event: NativeDynamicFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'circadianFrame',
    listenerFunc: (event: NativeCircadianFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativePowerChanged',
    listenerFunc: (event: { on: boolean; source: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'alarmCompleted',
    listenerFunc: (event: { kind: string; power: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'backgroundStopped',
    listenerFunc: (event: { reason: string }) => void,
  ): Promise<PluginListenerHandle>;
}

export const NativeLed = registerPlugin<NativeLedPluginInterface>('NativeLed');

/** true на реальном Android APK (единый нативный стек v1.6.0 в LedBackgroundService) */
export function isNativeLedAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
