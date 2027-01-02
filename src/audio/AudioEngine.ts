import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
import { clampByte, clampPercent } from '../ble/channelOrder';
import { interpolateOklabFloat } from '../ble/colorTransition';
import { sampleCustomDynamicFrame } from '../ble/dynamicEngine';
import { hsvToFloatRgb, warpedAngleToHue } from '../ble/ledCalibration';
import { isNativeLedAvailable, NativeLed } from '../ble/nativeLed';
import type { DynamicTransitionStyle, FloatRgb, RgbColor, SpectrumSubMode } from '../ble/types';
import { hexToRgb } from '../utils/colorMath';
import { BeatDetector } from './beatDetector';
import { sampleDemoBeatEnergies } from './demoBeatSynth';
import {
  combineAudioFrameEnergies,
  combineBandsForFocus,
  isNativeSystemAudioSupported,
  type NativeAudioTier,
  parseSystemAudioFrame,
  SystemAudio,
  type SystemAudioFrame,
} from './systemAudio';
import {
  type AudioCaptureChannel,
  type AudioEngineSnapshot,
  type AudioLiveFrame,
  type AudioSourceKind,
  type AudioStreamHealth,
  type BeatDetectorOutput,
  DEFAULT_MUSIC_TUNING,
  MUSIC_PALETTES,
  type MusicBackdrop,
  type MusicBaseMode,
  type MusicPaletteId,
  type MusicSubMode,
  type MusicTuningConfig,
} from './types';

export interface MusicDynamicLayerConfig {
  colorsHex: string[];
  colorsRgb: RgbColor[];
  style: DynamicTransitionStyle;
  spectrumMode?: SpectrumSubMode;
  stepSeconds: number;
  depth: number;
  brightness: number;
  label: string;
}

interface MusicRuntimeParams {
  baseColor: RgbColor;
  baseBrightness: number;
  customPaletteColors: RgbColor[];
  backdrop: MusicBackdrop | null;
  dynamicLayer: MusicDynamicLayerConfig;
}

declare global {
  interface Window {
    __GRISARD_AUDIO__?: {
      getSnapshot: () => AudioEngineSnapshot;
      getLastFrame: () => AudioLiveFrame | null;
    };
  }
}

const BACKGROUND_FALLBACK_INTERVAL_MS = 30;

function sanitizeTuning(
  next: Partial<MusicTuningConfig>,
  base: MusicTuningConfig,
): MusicTuningConfig {
  const focus =
    next.focus === 'beat' ||
    next.focus === 'balance' ||
    next.focus === 'voice' ||
    next.focus === 'spectrum'
      ? next.focus
      : base.focus;
  const punch =
    typeof next.punch === 'number' && Number.isFinite(next.punch)
      ? Math.max(0, Math.min(100, Math.round(next.punch)))
      : base.punch;
  const floor =
    typeof next.floor === 'number' && Number.isFinite(next.floor)
      ? Math.max(0, Math.min(60, Math.round(next.floor)))
      : base.floor;
  const cooldownMs =
    typeof next.cooldownMs === 'number' && Number.isFinite(next.cooldownMs)
      ? Math.max(85, Math.min(260, Math.round(next.cooldownMs)))
      : base.cooldownMs;
  const vibeDepth =
    typeof next.vibeDepth === 'number' && Number.isFinite(next.vibeDepth)
      ? Math.max(0, Math.min(100, Math.round(next.vibeDepth)))
      : base.vibeDepth;
  return { focus, punch, floor, cooldownMs, vibeDepth };
}

/**
 * Аудио-движок Grisard LED v1.7.0:
 * — Накладывает 4 режима аудио-реакции (`Пульс`, `Шаг на бите`, `Разгон`, `Поток`) прямо поверх
 *   унаследованного режима (`Цвет`, `Сцена` или кастомной `Динамики` любой длины 2..∞ цветов!);
 * — На Android крутит комбинированный движок `Музыка + Динамика` 100% нативно в LedBackgroundService;
 * — На ПК / в Demo шлёт атомарные 1-пакетные кадры (~31–35 Гц) с плавным 170 мс OKLab-переливом на бите;
 * — Синхронный `setBaseColorImmediate` фиксирует цвет RGB-круга в 100% тапов без отката битом.
 */
export class AudioEngine {
  private stateListeners = new Set<() => void>();
  private frameListeners = new Set<(frame: AudioLiveFrame) => void>();

  private detector = new BeatDetector({
    fftSize: 512,
    cooldownMs: DEFAULT_MUSIC_TUNING.cooldownMs,
    punch: DEFAULT_MUSIC_TUNING.punch,
    vibeDepth: DEFAULT_MUSIC_TUNING.vibeDepth,
    focus: DEFAULT_MUSIC_TUNING.focus,
    backgroundWindowMs: 1200,
  });
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private freqBuffer: Uint8Array<ArrayBuffer> | null = null;
  private wakeLockSentinel: { release(): Promise<void> } | null = null;

  private nativeTelemetryHandle: PluginListenerHandle | null = null;
  private nativeStateHandle: PluginListenerHandle | null = null;
  private nativeHealthHandle: PluginListenerHandle | null = null;
  private bleReconnectUnsub: (() => void) | null = null;

  private rafId = 0;
  private bgIntervalId: ReturnType<typeof setInterval> | null = null;
  private activeWebChannel: AudioCaptureChannel | null = null;
  private visibilityListenerBound = false;
  private notificationPromptAttempted = false;
  private backgroundModeEnabled = true;
  private runningNativeAutonomous = false;

  private startedAtMs = 0;
  private paletteIndex = 0;
  private rhythmFrom: FloatRgb = { r: 245, g: 168, b: 76 };
  private rhythmTo: FloatRgb = { r: 245, g: 168, b: 76 };
  private rhythmBlendStartMs = 0;
  private dynamicPhaseMs = 0;
  private lastPhaseTickMs = 0;
  private lastFrame: AudioLiveFrame | null = null;

  private params: MusicRuntimeParams = {
    baseColor: { r: 245, g: 168, b: 76 },
    baseBrightness: 82,
    customPaletteColors: [],
    backdrop: null,
    dynamicLayer: {
      colorsHex: ['#FF3B14', '#FF7A1F', '#FFBE55'],
      colorsRgb: [
        { r: 255, g: 59, b: 20 },
        { r: 255, g: 122, b: 31 },
        { r: 255, g: 190, b: 85 },
      ],
      style: 'crossfade',
      stepSeconds: 4.0,
      depth: 74,
      brightness: 82,
      label: 'Камин',
    },
  };

  private snapshot: AudioEngineSnapshot = {
    running: false,
    source: 'device',
    channel: isNativeSystemAudioSupported() ? 'visualizer' : 'demo',
    permission: 'idle',
    error: null,
    silenceHint: false,
    subMode: 'pulse',
    baseMode: 'inherit',
    backdropLabel: 'Цвет',
    palette: 'vinyl',
    sensitivity: 62,
    tuning: { ...DEFAULT_MUSIC_TUNING },
    beatsDetected: 0,
    packetsSent: 0,
    packetsSkippedByDeadband: 0,
    backgroundActive: false,
    streamStatus: 'idle',
    audioRestarts: 0,
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.__GRISARD_AUDIO__ = {
        getSnapshot: () => this.snapshot,
        getLastFrame: () => this.lastFrame,
      };
      this.bindVisibilitySwitch();
    }

    this.bleReconnectUnsub = bleManager.onReconnected(() => {
      if (!this.snapshot.running || this.runningNativeAutonomous) return;
      bleManager.resetMusicDeadband();
      bleManager.setStreamActive(true);
      bleManager.sendMusicColorImmediate(this.params.baseColor, this.params.baseBrightness, false);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  getSnapshot = (): AudioEngineSnapshot => this.snapshot;

  subscribeFrame(listener: (frame: AudioLiveFrame) => void): () => void {
    this.frameListeners.add(listener);
    if (this.lastFrame) listener(this.lastFrame);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  setBackgroundModeEnabled(enabled: boolean): void {
    this.backgroundModeEnabled = enabled;
  }

  /** Вычисляет эффективный тип базы (`dynamic` или `color`) + активную цепочку цветов */
  private resolveEffectiveBase(): {
    kind: 'color' | 'dynamic';
    color: RgbColor;
    brightness: number;
    dynColorsHex: string[];
    dynColorsRgb: RgbColor[];
    dynStyle: DynamicTransitionStyle;
    dynSpectrumMode: SpectrumSubMode;
    dynStepSeconds: number;
    dynDepth: number;
    label: string;
  } {
    const mode = this.snapshot.baseMode;
    const bd = this.params.backdrop;
    const dl = this.params.dynamicLayer;

    if (mode === 'dynamic') {
      const sm: SpectrumSubMode = dl.spectrumMode === 'ring' ? 'ring' : 'gamut';
      const label =
        dl.style === 'spectrum'
          ? sm === 'ring'
            ? 'Весь RGB · Круг'
            : 'Весь RGB · Макс.'
          : `${dl.label} · ${dl.colorsHex.length} цв.`;
      return {
        kind: 'dynamic',
        color: dl.colorsRgb[0] ?? this.params.baseColor,
        brightness: dl.brightness || this.params.baseBrightness,
        dynColorsHex: dl.colorsHex,
        dynColorsRgb: dl.colorsRgb,
        dynStyle: dl.style,
        dynSpectrumMode: sm,
        dynStepSeconds: dl.stepSeconds,
        dynDepth: dl.depth,
        label,
      };
    }

    if (mode === 'inherit' && bd) {
      if (
        bd.kind === 'dynamic' &&
        (bd.dynamicStyle === 'spectrum' || (bd.dynamicColors && bd.dynamicColors.length >= 2))
      ) {
        const dynHex = bd.dynamicColors ?? dl.colorsHex;
        const rgbList = dynHex.map(hexToRgb);
        return {
          kind: 'dynamic',
          color: rgbList[0] ?? bd.color,
          brightness: bd.dynamicBrightness ?? bd.brightness ?? this.params.baseBrightness,
          dynColorsHex: dynHex,
          dynColorsRgb: rgbList,
          dynStyle: bd.dynamicStyle ?? 'crossfade',
          dynSpectrumMode: bd.dynamicSpectrumMode ?? dl.spectrumMode ?? 'gamut',
          dynStepSeconds: bd.dynamicStepSeconds ?? 4.0,
          dynDepth: bd.dynamicDepth ?? 74,
          label: bd.label,
        };
      }
      return {
        kind: 'color',
        color: bd.color,
        brightness: bd.brightness ?? this.params.baseBrightness,
        dynColorsHex: dl.colorsHex,
        dynColorsRgb: dl.colorsRgb,
        dynStyle: dl.style,
        dynSpectrumMode: dl.spectrumMode ?? 'gamut',
        dynStepSeconds: dl.stepSeconds,
        dynDepth: dl.depth,
        label: bd.label,
      };
    }

    return {
      kind: 'color',
      color: this.params.baseColor,
      brightness: this.params.baseBrightness,
      dynColorsHex: dl.colorsHex,
      dynColorsRgb: dl.colorsRgb,
      dynStyle: dl.style,
      dynSpectrumMode: dl.spectrumMode ?? 'gamut',
      dynStepSeconds: dl.stepSeconds,
      dynDepth: dl.depth,
      label: 'Свой цвет',
    };
  }

  private pushNativeBaseSync(): void {
    if (!this.runningNativeAutonomous || !this.snapshot.running) return;
    const eff = this.resolveEffectiveBase();
    void NativeLed.updateNativeMusicParams({
      musicMode: this.snapshot.subMode,
      baseBrightness: this.params.baseBrightness,
      palette: [...this.getActivePalette()],
      baseKind: eff.kind,
      dynamicColors: eff.dynColorsHex,
      dynamicStyle: eff.dynStyle,
      dynamicStepSeconds: eff.dynStepSeconds,
      dynamicDepth: eff.dynDepth,
      spectrumMode: eff.dynSpectrumMode,
      backdropLabel: eff.label,
    }).catch(() => {});
  }

  updateRuntimeParams(patch: Partial<MusicRuntimeParams>): void {
    this.params = { ...this.params, ...patch };
    const eff = this.resolveEffectiveBase();
    if (eff.label !== this.snapshot.backdropLabel) {
      this.updateSnapshot({ backdropLabel: eff.label });
    }
    this.pushNativeBaseSync();
  }

  setBaseMode(baseMode: MusicBaseMode): void {
    const effPrev = this.snapshot.baseMode;
    const prevLabel = this.snapshot.backdropLabel;
    this.snapshot = { ...this.snapshot, baseMode };
    const eff = this.resolveEffectiveBase();
    if (effPrev === baseMode && prevLabel === eff.label) {
      return;
    }
    this.snapshot = { ...this.snapshot, baseMode, backdropLabel: eff.label };
    if (effPrev !== baseMode) {
      bleManager.resetMusicDeadband();
    }
    this.notifyState();
    this.pushNativeBaseSync();
  }

  /**
   * Синхронная мгновенная смена цвета с RGB-круга прямо во время Музыки (v1.6.0 / v1.7.0):
   * — Фиксирует цвет в `baseMode = 'color'`, в `rhythm` или `boost` переводит в `pulse`;
   * — Шлёт приоритетный атомарный пакет в BLE — следующий удар бита не откатит выбранный цвет!
   */
  setBaseColorImmediate(
    rgb: RgbColor,
    switchFromAutoModes = true,
  ): { switchedFromRhythm: boolean; switchedFromBackdrop: boolean } {
    this.params.baseColor = { ...rgb };
    this.rhythmFrom = { ...rgb };
    this.rhythmTo = { ...rgb };

    const switchedFromRhythm =
      switchFromAutoModes &&
      (this.snapshot.subMode === 'rhythm' || this.snapshot.subMode === 'boost');
    const switchedFromBackdrop = this.snapshot.baseMode !== 'color';

    if (switchedFromRhythm || switchedFromBackdrop) {
      this.snapshot = {
        ...this.snapshot,
        subMode: switchedFromRhythm ? 'pulse' : this.snapshot.subMode,
        baseMode: 'color',
        backdropLabel: 'Свой цвет',
      };
      this.notifyState();
    }

    if (this.snapshot.running) {
      bleManager.sendMusicColorImmediate(rgb, this.params.baseBrightness, switchedFromRhythm);
      if (this.lastFrame) {
        this.lastFrame = { ...this.lastFrame, activeColor: { ...rgb } };
        if (!this.isDocumentHidden()) {
          for (const listener of this.frameListeners) {
            listener(this.lastFrame);
          }
        }
      }
    }

    return { switchedFromRhythm, switchedFromBackdrop };
  }

  setSubMode(subMode: MusicSubMode): void {
    if (this.snapshot.subMode === subMode) return;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ subMode });
    this.pushNativeBaseSync();
  }

  setPalette(palette: MusicPaletteId): void {
    if (this.snapshot.palette === palette) return;
    this.paletteIndex = 0;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ palette });
    this.pushNativeBaseSync();
  }

  setSensitivityLive(sensitivity: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(sensitivity)));
    this.detector.setSensitivity(clamped);
    this.snapshot.sensitivity = clamped;
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({ sensitivity: clamped }).catch(() => {});
    }
  }

  setSensitivity(sensitivity: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(sensitivity)));
    this.detector.setSensitivity(clamped);
    if (this.snapshot.sensitivity !== clamped) {
      this.updateSnapshot({ sensitivity: clamped });
    }
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({ sensitivity: clamped }).catch(() => {});
    }
  }

  setTuningLive(patch: Partial<MusicTuningConfig>): void {
    const next = sanitizeTuning(patch, this.snapshot.tuning);
    this.applyTuningToDetector(next);
    this.snapshot.tuning = next;
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({
        focus: next.focus,
        punch: next.punch,
        floor: next.floor,
        cooldownMs: next.cooldownMs,
        vibeDepth: next.vibeDepth,
      }).catch(() => {});
    }
  }

  setTuning(patch: Partial<MusicTuningConfig>): void {
    const next = sanitizeTuning(patch, this.snapshot.tuning);
    this.applyTuningToDetector(next);
    const cur = this.snapshot.tuning;
    if (
      cur.focus !== next.focus ||
      cur.punch !== next.punch ||
      cur.floor !== next.floor ||
      cur.cooldownMs !== next.cooldownMs ||
      cur.vibeDepth !== next.vibeDepth
    ) {
      bleManager.resetMusicDeadband();
      this.updateSnapshot({ tuning: next });
    }
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({
        focus: next.focus,
        punch: next.punch,
        floor: next.floor,
        cooldownMs: next.cooldownMs,
        vibeDepth: next.vibeDepth,
      }).catch(() => {});
    }
  }

  private applyTuningToDetector(tuning: MusicTuningConfig): void {
    this.detector.setFocus(tuning.focus);
    this.detector.setPunch(tuning.punch);
    this.detector.setCooldownMs(tuning.cooldownMs);
    this.detector.setVibeDepth(tuning.vibeDepth);
  }

  async start(source: AudioSourceKind, preferDemo: boolean): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    bleManager.setStreamActive(true);
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
    this.applyTuningToDetector(this.snapshot.tuning);
    this.paletteIndex = 0;
    this.dynamicPhaseMs = 0;
    this.lastPhaseTickMs = this.nowMs();
    const eff = this.resolveEffectiveBase();
    this.rhythmFrom = { ...eff.color };
    this.rhythmTo = { ...eff.color };
    this.rhythmBlendStartMs = this.nowMs();

    if (preferDemo) {
      this.startedAtMs = this.nowMs();
      this.snapshot = {
        ...this.snapshot,
        running: true,
        source,
        channel: 'demo',
        permission: 'granted',
        error: null,
        silenceHint: false,
        backdropLabel: eff.label,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
        backgroundActive: this.backgroundModeEnabled,
        streamStatus: 'active',
      };
      this.notifyState();
      this.startWebLoop('demo');
      return true;
    }

    if (isNativeLedAvailable()) {
      return this.startNativeAutonomousMusic(
        source === 'microphone' ? 'microphone' : 'visualizer',
        source,
      );
    }

    if (source === 'device') {
      this.startedAtMs = this.nowMs();
      this.updateSnapshot({
        running: true,
        source: 'device',
        channel: 'demo',
        permission: 'granted',
        error: null,
        silenceHint: false,
        backdropLabel: eff.label,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
        backgroundActive: this.backgroundModeEnabled,
        streamStatus: 'active',
      });
      this.startWebLoop('demo');
      return true;
    }

    return this.startWebMicrophone();
  }

  async startAndroidPlaybackCapture(): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    bleManager.setStreamActive(true);
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
    this.applyTuningToDetector(this.snapshot.tuning);
    this.paletteIndex = 0;

    if (!isNativeLedAvailable()) {
      return this.start('device', true);
    }
    return this.startNativeAutonomousMusic('playbackCapture', 'device');
  }

  async retryCurrentSource(preferDemo: boolean): Promise<boolean> {
    return this.start(this.snapshot.source, preferDemo);
  }

  ingestNativeFrame(frame: SystemAudioFrame, nowMsOverride?: number): AudioLiveFrame | null {
    if (!this.snapshot.running) return null;
    const nextHealth: AudioStreamHealth = frame.silent ? 'silent' : 'active';
    if (frame.silent !== this.snapshot.silenceHint || this.snapshot.streamStatus !== nextHealth) {
      this.updateSnapshot({ silenceHint: frame.silent, streamStatus: nextHealth });
    }
    const { driveEnergy, broadband } = combineAudioFrameEnergies(frame, this.snapshot.tuning.focus);
    const ts = nowMsOverride ?? this.nowMs();
    const output = this.detector.processEnergies(driveEnergy, broadband, ts);
    return this.commitDetectorOutput(output, frame.tier, ts);
  }

  private async maybeRequestNotificationsOnce(): Promise<void> {
    if (!this.backgroundModeEnabled || this.notificationPromptAttempted) return;
    if (!isNativeLedAvailable()) return;
    this.notificationPromptAttempted = true;
    try {
      await NativeLed.requestNotificationPermission();
    } catch {
      // ignore
    }
  }

  private async startNativeAutonomousMusic(
    nativeSource: 'visualizer' | 'microphone' | 'playbackCapture',
    source: AudioSourceKind,
  ): Promise<boolean> {
    const channel: NativeAudioTier =
      nativeSource === 'microphone'
        ? 'nativeMicrophone'
        : nativeSource === 'playbackCapture'
          ? 'playbackCapture'
          : 'visualizer';

    const eff = this.resolveEffectiveBase();

    this.updateSnapshot({
      source,
      channel,
      permission: 'requesting',
      error: null,
      silenceHint: false,
      backdropLabel: eff.label,
      backgroundActive: false,
      streamStatus: 'restarting',
    });

    await this.maybeRequestNotificationsOnce();

    try {
      this.nativeTelemetryHandle = await NativeLed.addListener('audioTelemetry', (ev) => {
        if (!this.snapshot.running) return;
        if (ev.isBeat) this.snapshot.beatsDetected += 1;
        const nextHealth: AudioStreamHealth = ev.silent ? 'silent' : 'active';
        if (ev.silent !== this.snapshot.silenceHint || this.snapshot.streamStatus !== nextHealth) {
          this.updateSnapshot({ silenceHint: ev.silent, streamStatus: nextHealth });
        }

        const frame: AudioLiveFrame = {
          level: ev.level,
          bassEnergy: ev.bass,
          threshold: ev.threshold,
          envelope: ev.envelope,
          vibeEnergy: ev.vibeEnergy ?? ev.level,
          vibeFactor: ev.vibeFactor ?? 1,
          isBeat: ev.isBeat,
          timestamp: this.nowMs(),
          activeColor: { r: ev.r, g: ev.g, b: ev.b },
          targetBrightness: ev.brightness,
          source: this.snapshot.source,
          channel,
        };
        this.lastFrame = frame;

        if (!this.isDocumentHidden()) {
          for (const listener of this.frameListeners) {
            listener(frame);
          }
        }
      });

      this.nativeHealthHandle = await NativeLed.addListener('audioHealth', (ev) => {
        if (!this.snapshot.running) return;
        const status: AudioStreamHealth =
          ev.status === 'restarting' ? 'restarting' : ev.status === 'silent' ? 'silent' : 'active';
        const restarts =
          typeof ev.restarts === 'number' && Number.isFinite(ev.restarts)
            ? Math.max(this.snapshot.audioRestarts, ev.restarts)
            : this.snapshot.audioRestarts;
        if (status !== this.snapshot.streamStatus || restarts !== this.snapshot.audioRestarts) {
          this.updateSnapshot({ streamStatus: status, audioRestarts: restarts });
        }
      });

      this.nativeStateHandle = await NativeLed.addListener('audioState', (ev) => {
        if (!ev.running && this.snapshot.running) {
          this.stop();
          this.updateSnapshot({ error: ev.reason ?? 'Захват звука остановлен.' });
        }
      });

      await NativeLed.startNativeMusic({
        source: nativeSource,
        musicMode: this.snapshot.subMode,
        sensitivity: this.snapshot.sensitivity,
        focus: this.snapshot.tuning.focus,
        punch: this.snapshot.tuning.punch,
        floor: this.snapshot.tuning.floor,
        cooldownMs: this.snapshot.tuning.cooldownMs,
        vibeDepth: this.snapshot.tuning.vibeDepth,
        baseColor: eff.color,
        baseBrightness: this.params.baseBrightness,
        palette: [...this.getActivePalette()],
        baseKind: eff.kind,
        dynamicColors: eff.dynColorsHex,
        dynamicStyle: eff.dynStyle,
        dynamicStepSeconds: eff.dynStepSeconds,
        dynamicDepth: eff.dynDepth,
        spectrumMode: eff.dynSpectrumMode,
        backdropLabel: eff.label,
      });

      this.runningNativeAutonomous = true;
      this.startedAtMs = this.nowMs();
      this.updateSnapshot({
        running: true,
        source,
        channel,
        permission: 'granted',
        error: null,
        silenceHint: false,
        backdropLabel: eff.label,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
        backgroundActive: true,
        streamStatus: 'active',
      });
      return true;
    } catch (err) {
      await this.cleanupNativeListeners();
      this.runningNativeAutonomous = false;
      bleManager.setStreamActive(false);
      const msg = err instanceof Error ? err.message : String(err);
      const denied = /denied|permission/i.test(msg);
      const cancelled = /cancel/i.test(msg);

      this.updateSnapshot({
        running: false,
        source,
        channel,
        permission: denied ? 'denied' : cancelled ? 'idle' : 'unsupported',
        backgroundActive: false,
        streamStatus: 'idle',
        error: denied
          ? source === 'microphone'
            ? 'Нужно разрешение микрофона, чтобы лента реагировала на голос и колонки.'
            : 'Нужно разрешение аудио, чтобы приложение считывало звук плеера.'
          : cancelled
            ? 'Системный захват звука отменён. Можно повторить или переключиться на Микрофон.'
            : source === 'microphone'
              ? 'Не удалось открыть микрофон на устройстве. Попробуйте повторить.'
              : 'Не удалось захватить звук устройства. Попробуйте усиленный захват или Микрофон.',
      });
      return false;
    }
  }

  private async startWebMicrophone(): Promise<boolean> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      bleManager.setStreamActive(false);
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: 'unsupported',
        backgroundActive: false,
        streamStatus: 'idle',
        error: 'Микрофон недоступен в этом окружении. Переключите источник на «Устройство».',
      });
      return false;
    }

    this.updateSnapshot({
      source: 'microphone',
      channel: 'microphone',
      permission: 'requesting',
      error: null,
      silenceHint: false,
      backgroundActive: false,
      streamStatus: 'restarting',
    });

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      const AudioCtxCtor =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

      if (!AudioCtxCtor) {
        for (const t of stream.getTracks()) t.stop();
        bleManager.setStreamActive(false);
        this.updateSnapshot({
          running: false,
          source: 'microphone',
          channel: 'microphone',
          permission: 'unsupported',
          backgroundActive: false,
          streamStatus: 'idle',
          error: 'Web Audio API не поддерживается на этом устройстве.',
        });
        return false;
      }

      const ctx = new AudioCtxCtor();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const sourceNode = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      sourceNode.connect(analyser);

      this.mediaStream = stream;
      this.audioCtx = ctx;
      this.analyser = analyser;
      this.freqBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.detector = new BeatDetector({
        sampleRate: ctx.sampleRate,
        fftSize: analyser.fftSize,
        cooldownMs: this.snapshot.tuning.cooldownMs,
        punch: this.snapshot.tuning.punch,
        vibeDepth: this.snapshot.tuning.vibeDepth,
        focus: this.snapshot.tuning.focus,
        backgroundWindowMs: 1200,
      });
      this.detector.setSensitivity(this.snapshot.sensitivity);

      this.startedAtMs = this.nowMs();
      this.updateSnapshot({
        running: true,
        source: 'microphone',
        channel: 'microphone',
        permission: 'granted',
        error: null,
        silenceHint: false,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
        backgroundActive: false,
        streamStatus: 'active',
      });
      await this.acquireScreenWakeLock();
      this.startWebLoop('microphone');
      return true;
    } catch (err) {
      bleManager.setStreamActive(false);
      const name = err instanceof Error ? err.name : '';
      const denied = name === 'NotAllowedError' || name === 'PermissionDeniedError';
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: denied ? 'denied' : 'unsupported',
        backgroundActive: false,
        streamStatus: 'idle',
        error: denied
          ? 'Доступ к микрофону отклонён. Разрешите запись или переключитесь на «Устройство».'
          : 'Не удалось включить микрофон. Проверьте, не занят ли он другим приложением.',
      });
      return false;
    }
  }

  stop(): void {
    this.stopWebDrivers();
    this.activeWebChannel = null;
    this.runningNativeAutonomous = false;
    bleManager.setStreamActive(false);

    if (isNativeLedAvailable()) {
      void NativeLed.stopNativeMusic().catch(() => {});
    } else if (isNativeSystemAudioSupported()) {
      void SystemAudio.stopCapture().catch(() => {});
    }
    void this.cleanupNativeListeners();

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.mediaStream = null;
    }

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    this.analyser = null;
    this.freqBuffer = null;
    this.lastFrame = null;
    void this.releaseScreenWakeLock();

    if (
      this.snapshot.running ||
      this.snapshot.silenceHint ||
      this.snapshot.backgroundActive ||
      this.snapshot.streamStatus !== 'idle'
    ) {
      this.updateSnapshot({
        running: false,
        silenceHint: false,
        backgroundActive: false,
        streamStatus: 'idle',
      });
    }
  }

  dispose(): void {
    this.stop();
    if (this.bleReconnectUnsub) {
      this.bleReconnectUnsub();
      this.bleReconnectUnsub = null;
    }
  }

  private async cleanupNativeListeners(): Promise<void> {
    const handles = [this.nativeTelemetryHandle, this.nativeStateHandle, this.nativeHealthHandle];
    this.nativeTelemetryHandle = null;
    this.nativeStateHandle = null;
    this.nativeHealthHandle = null;
    for (const h of handles) {
      if (h) {
        try {
          await h.remove();
        } catch {
          // ignore
        }
      }
    }
  }

  private getActivePalette(): readonly RgbColor[] {
    if (this.snapshot.palette === 'swatches' && this.params.customPaletteColors.length >= 2) {
      return this.params.customPaletteColors;
    }
    return MUSIC_PALETTES[this.snapshot.palette].colors;
  }

  private isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }

  private nowMs(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  private bindVisibilitySwitch(): void {
    if (this.visibilityListenerBound || typeof document === 'undefined') return;
    this.visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!this.snapshot.running || !this.activeWebChannel) return;
      this.startWebLoop(this.activeWebChannel);
    });
  }

  private stopWebDrivers(): void {
    if (this.rafId !== 0 && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.bgIntervalId !== null) {
      clearInterval(this.bgIntervalId);
      this.bgIntervalId = null;
    }
  }

  private stepWebChannel(channel: AudioCaptureChannel, nowMs: number): void {
    if (!this.snapshot.running) return;

    let output: BeatDetectorOutput;
    if (channel === 'microphone' && this.analyser && this.freqBuffer) {
      this.analyser.getByteFrequencyData(this.freqBuffer);
      output = this.detector.processSpectrum(this.freqBuffer, nowMs);
    } else {
      const demo = sampleDemoBeatEnergies(nowMs - this.startedAtMs);
      const combined = combineBandsForFocus(demo, this.snapshot.tuning.focus, false);
      output = this.detector.processEnergies(combined.driveEnergy, combined.broadband, nowMs);
    }

    this.commitDetectorOutput(output, channel, nowMs);
  }

  private startWebLoop(channel: AudioCaptureChannel): void {
    this.stopWebDrivers();
    this.activeWebChannel = channel;

    const useBackgroundInterval =
      this.isDocumentHidden() ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function';

    if (useBackgroundInterval) {
      this.bgIntervalId = setInterval(() => {
        this.stepWebChannel(channel, this.nowMs());
      }, BACKGROUND_FALLBACK_INTERVAL_MS);
      return;
    }

    const step = (nowMs: number) => {
      if (!this.snapshot.running || this.activeWebChannel !== channel) return;
      if (this.isDocumentHidden()) {
        this.startWebLoop(channel);
        return;
      }
      this.stepWebChannel(channel, nowMs);
      this.rafId = window.requestAnimationFrame(step);
    };

    this.rafId = window.requestAnimationFrame(step);
  }

  private commitDetectorOutput(
    output: BeatDetectorOutput,
    channel: AudioCaptureChannel,
    nowMs: number,
  ): AudioLiveFrame {
    const eff = this.resolveEffectiveBase();
    const dtPhase =
      this.lastPhaseTickMs > 0 ? Math.max(4, Math.min(120, nowMs - this.lastPhaseTickMs)) : 32;
    this.lastPhaseTickMs = nowMs;

    if (output.isBeat) {
      this.snapshot.beatsDetected += 1;
      if (this.snapshot.subMode === 'rhythm') {
        if (eff.kind === 'dynamic' && eff.dynStyle === 'spectrum') {
          this.paletteIndex = (this.paletteIndex + 1) % 3600;
          const curColor = this.lastFrame?.activeColor ?? this.rhythmTo;
          const nextAngle =
            eff.dynSpectrumMode === 'ring'
              ? (this.paletteIndex * 30) % 360
              : (this.paletteIndex * 137.507764) % 360;
          const sat =
            eff.dynSpectrumMode === 'ring'
              ? 25 + (clampPercent(eff.dynDepth, 0, 100) / 100) * 75
              : Math.max(
                  18,
                  Math.min(
                    100,
                    100 -
                      (clampPercent(eff.dynDepth, 0, 100) / 100) *
                        78 *
                        (0.5 - 0.5 * Math.cos(this.paletteIndex * 1.19998)),
                  ),
                );
          this.rhythmFrom = { ...curColor };
          this.rhythmTo = hsvToFloatRgb(warpedAngleToHue(nextAngle), sat, 100);
          this.rhythmBlendStartMs = nowMs;
        } else {
          const seq = eff.kind === 'dynamic' ? eff.dynColorsRgb : this.getActivePalette();
          if (seq.length > 0) {
            this.paletteIndex = (this.paletteIndex + 1) % seq.length;
            const curColor = this.lastFrame?.activeColor ?? this.rhythmTo;
            this.rhythmFrom = { ...curColor };
            this.rhythmTo = { ...(seq[this.paletteIndex] ?? eff.color) };
            this.rhythmBlendStartMs = nowMs;
          }
        }
      }
    }

    const { activeColorFloat, activeColor, targetBrightnessFloat, targetBrightness } =
      this.computeLedTargetInternal(output, nowMs, dtPhase, eff);

    const isDecaying = eff.kind === 'dynamic' || output.envelope > 0.015;
    const result = bleManager.sendMusicAtomicFrame(activeColorFloat, targetBrightnessFloat, {
      isBeat: output.isBeat,
      isDecaying,
    });

    if (result === 'sent') {
      this.snapshot.packetsSent += 1;
    } else if (result === 'deadband') {
      this.snapshot.packetsSkippedByDeadband += 1;
    }

    const frame: AudioLiveFrame = {
      ...output,
      timestamp: nowMs,
      activeColor,
      targetBrightness,
      source: this.snapshot.source,
      channel,
    };
    this.lastFrame = frame;

    if (!this.isDocumentHidden()) {
      for (const listener of this.frameListeners) {
        listener(frame);
      }
    }

    return frame;
  }

  private computeLedTargetInternal(
    output: { level: number; envelope: number; vibeFactor?: number },
    nowMs: number,
    dtPhase: number,
    eff: ReturnType<AudioEngine['resolveEffectiveBase']>,
  ): {
    activeColorFloat: FloatRgb;
    activeColor: RgbColor;
    targetBrightnessFloat: number;
    targetBrightness: number;
  } {
    const maxBr = Math.max(12, Math.min(100, this.params.baseBrightness));
    const { floor, punch } = this.snapshot.tuning;
    const vibe =
      typeof output.vibeFactor === 'number' && Number.isFinite(output.vibeFactor)
        ? Math.max(0.18, Math.min(1, output.vibeFactor))
        : 1;
    // Потолок яркости и живой вайб: в тихих частях трека вспышки мягкие, на дропах раскрываются до 100%!
    const vibeCeiling = Math.max(8, Math.min(100, maxBr * vibe));
    const rawFloorBr = Math.max(0, Math.min(maxBr - 4, floor));
    const floorBr = Math.min(rawFloorBr, vibeCeiling * 0.68);
    const gamma = 0.72 + (punch / 100) * 0.88;
    const shapedEnv = output.envelope > 0 ? output.envelope ** gamma : 0;
    const subMode = this.snapshot.subMode;
    const isDynamic = eff.kind === 'dynamic' && eff.dynColorsRgb.length >= 2;

    let colorFloat: FloatRgb = { ...eff.color };
    let brFloat: number;

    if (subMode === 'rhythm') {
      // В тихой части смена оттенка течёт плавнее (~320 мс), на громком дропе — хлёстко (~140 мс)
      const blendMs = 140 + (1 - vibe) * 200;
      const blendT = Math.min(1, Math.max(0, (nowMs - this.rhythmBlendStartMs) / blendMs));
      const smoothT = blendT * blendT * blendT * (blendT * (6 * blendT - 15) + 10);
      colorFloat = interpolateOklabFloat(this.rhythmFrom, this.rhythmTo, smoothT);
      brFloat = floorBr + (vibeCeiling - floorBr) * shapedEnv;
    } else if (subMode === 'boost') {
      // Разгон: в тихой яме почти замирает, на громком дропе ускоряется в такт битам!
      const vibeSpeedScale = 0.22 + 0.78 * vibe;
      const speedMult = vibeSpeedScale * (0.45 + output.level * 1.35 + output.envelope * 2.8);
      this.dynamicPhaseMs += dtPhase * speedMult;
      const seq = isDynamic ? eff.dynColorsRgb : this.getActivePalette();
      const style: DynamicTransitionStyle = isDynamic ? eff.dynStyle : 'crossfade';
      const stepSec = isDynamic ? eff.dynStepSeconds : 2.8;
      const depth = isDynamic ? eff.dynDepth : 76;
      const sample = sampleCustomDynamicFrame(
        seq,
        style,
        stepSec,
        this.dynamicPhaseMs,
        maxBr,
        depth,
        eff.dynSpectrumMode,
      );
      colorFloat = sample.colorFloat;
      const baseFrac = sample.brightnessFloat / Math.max(1, maxBr);
      const audioLift = 0.56 + 0.44 * Math.max(output.level * 0.85, shapedEnv);
      brFloat = Math.max(floorBr, Math.min(100, vibeCeiling * baseFrac * audioLift));
    } else if (subMode === 'flow') {
      if (isDynamic) {
        this.dynamicPhaseMs += dtPhase * (0.35 + 0.65 * vibe);
        const sample = sampleCustomDynamicFrame(
          eff.dynColorsRgb,
          eff.dynStyle,
          eff.dynStepSeconds,
          this.dynamicPhaseMs,
          maxBr,
          eff.dynDepth,
          eff.dynSpectrumMode,
        );
        colorFloat = sample.colorFloat;
      }
      const flowCurve = Math.max(0, Math.min(1, output.level)) ** 0.85;
      brFloat = floorBr + (vibeCeiling - floorBr) * flowCurve;
    } else {
      // 'pulse': точная вспышка в бит с высотой по vibeCeiling + тонкое фоновое дыхание
      const breath = Math.max(0, Math.min(1, output.level)) * vibe * 0.14;
      const drive = Math.min(1, Math.max(shapedEnv, breath));
      if (isDynamic) {
        this.dynamicPhaseMs += dtPhase * (0.45 + 0.55 * vibe);
        const sample = sampleCustomDynamicFrame(
          eff.dynColorsRgb,
          eff.dynStyle,
          eff.dynStepSeconds,
          this.dynamicPhaseMs,
          maxBr,
          eff.dynDepth,
          eff.dynSpectrumMode,
        );
        colorFloat = sample.colorFloat;
        const baseMod = 0.45 + 0.55 * (sample.brightnessFloat / Math.max(1, maxBr));
        brFloat = (floorBr + (vibeCeiling - floorBr) * drive) * baseMod;
      } else {
        brFloat = floorBr + (vibeCeiling - floorBr) * drive;
      }
    }

    const activeColor: RgbColor = {
      r: clampByte(colorFloat.r),
      g: clampByte(colorFloat.g),
      b: clampByte(colorFloat.b),
    };
    const targetBrightness = clampPercent(brFloat, 0, 100);
    return {
      activeColorFloat: colorFloat,
      activeColor,
      targetBrightnessFloat: brFloat,
      targetBrightness,
    };
  }

  /** Публичный расчёт цели (используется в юнит-тестах) */
  computeLedTarget(output: { level: number; envelope: number; vibeFactor?: number }): {
    activeColor: RgbColor;
    targetBrightness: number;
  } {
    const eff = this.resolveEffectiveBase();
    const res = this.computeLedTargetInternal(output, this.nowMs(), 32, eff);
    return { activeColor: res.activeColor, targetBrightness: res.targetBrightness };
  }

  private async acquireScreenWakeLock(): Promise<void> {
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

  private async releaseScreenWakeLock(): Promise<void> {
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

  private notifyState(): void {
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  private updateSnapshot(patch: Partial<AudioEngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.notifyState();
  }
}

export const audioEngine = new AudioEngine();
export { parseSystemAudioFrame };
