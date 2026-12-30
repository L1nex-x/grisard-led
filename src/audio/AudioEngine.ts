import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
import { isNativeLedAvailable, NativeLed } from '../ble/nativeLed';
import type { RgbColor } from '../ble/types';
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
  type MusicPaletteId,
  type MusicSubMode,
  type MusicTuningConfig,
} from './types';

interface MusicRuntimeParams {
  baseColor: RgbColor;
  baseBrightness: number;
  customPaletteColors: RgbColor[];
}

declare global {
  interface Window {
    __GRISARD_AUDIO__?: {
      getSnapshot: () => AudioEngineSnapshot;
      getLastFrame: () => AudioLiveFrame | null;
    };
  }
}

const BACKGROUND_FALLBACK_INTERVAL_MS = 34;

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
  return { focus, punch, floor, cooldownMs };
}

/**
 * Аудио-движок Grisard LED v1.6.0:
 * — На Android запускает 100% автономный цикл в LedBackgroundService (Visualizer / AudioRecord /
 *   PlaybackCapture -> NativeBeatDetector -> NativeBleController), который работает часами при
 *   погашенном экране и замороженном/выгруженном WebView;
 * — Синхронная функция `setBaseColorImmediate(rgb, switchRhythmToPulse)` полностью устраняет гонку
 *   с RGB-кругом в режиме «Музыка» (100% отклик с первого тапа, автовыход из «Ритм» в «Пульс»);
 * — На ПК / в Demo / в тестах сохраняет реалистичный 124 BPM синтезатор и Web Audio API.
 */
export class AudioEngine {
  private stateListeners = new Set<() => void>();
  private frameListeners = new Set<(frame: AudioLiveFrame) => void>();

  private detector = new BeatDetector({
    fftSize: 512,
    cooldownMs: DEFAULT_MUSIC_TUNING.cooldownMs,
    punch: DEFAULT_MUSIC_TUNING.punch,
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
  private lastFrame: AudioLiveFrame | null = null;

  private params: MusicRuntimeParams = {
    baseColor: { r: 245, g: 168, b: 76 },
    baseBrightness: 82,
    customPaletteColors: [],
  };

  private snapshot: AudioEngineSnapshot = {
    running: false,
    source: 'device',
    channel: isNativeSystemAudioSupported() ? 'visualizer' : 'demo',
    permission: 'idle',
    error: null,
    silenceHint: false,
    subMode: 'pulse',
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

  updateRuntimeParams(patch: Partial<MusicRuntimeParams>): void {
    this.params = { ...this.params, ...patch };
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({
        baseBrightness: this.params.baseBrightness,
        palette: [...this.getActivePalette()],
      }).catch(() => {});
    }
  }

  /**
   * Синхронная мгновенная смена цвета с RGB-круга прямо во время Музыки (v1.6.0):
   * — Никогда не ждёт React useEffect;
   * — В подрежиме `rhythm` автоматически фиксирует оттенок переходом в `pulse`, чтобы
   *   следующий удар бита не перетёр выбранный пользователем цвет;
   * — Немедленно шлёт приоритетный пакет цвета в BLE (обходя ColorTransitionEngine и deadband).
   */
  setBaseColorImmediate(
    rgb: RgbColor,
    switchRhythmToPulse = true,
  ): { switchedFromRhythm: boolean } {
    this.params.baseColor = { ...rgb };
    const switchedFromRhythm = switchRhythmToPulse && this.snapshot.subMode === 'rhythm';
    if (switchedFromRhythm) {
      this.snapshot = { ...this.snapshot, subMode: 'pulse' };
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

    return { switchedFromRhythm };
  }

  setSubMode(subMode: MusicSubMode): void {
    if (this.snapshot.subMode === subMode) return;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ subMode });
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({ musicMode: subMode }).catch(() => {});
    }
  }

  setPalette(palette: MusicPaletteId): void {
    if (this.snapshot.palette === palette) return;
    this.paletteIndex = 0;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ palette });
    if (this.runningNativeAutonomous && this.snapshot.running) {
      void NativeLed.updateNativeMusicParams({ palette: [...this.getActivePalette()] }).catch(
        () => {},
      );
    }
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
      cur.cooldownMs !== next.cooldownMs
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
      }).catch(() => {});
    }
  }

  private applyTuningToDetector(tuning: MusicTuningConfig): void {
    this.detector.setFocus(tuning.focus);
    this.detector.setPunch(tuning.punch);
    this.detector.setCooldownMs(tuning.cooldownMs);
  }

  async start(source: AudioSourceKind, preferDemo: boolean): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    bleManager.setStreamActive(true);
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
    this.applyTuningToDetector(this.snapshot.tuning);
    this.paletteIndex = 0;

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

  /**
   * Прямая обработка входящего нативного фрейма (используется в юнит-тестах и legacy-режиме).
   */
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

    this.updateSnapshot({
      source,
      channel,
      permission: 'requesting',
      error: null,
      silenceHint: false,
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
        baseColor: this.params.baseColor,
        baseBrightness: this.params.baseBrightness,
        palette: [...this.getActivePalette()],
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
    if (output.isBeat) {
      this.snapshot.beatsDetected += 1;
      if (this.snapshot.subMode === 'rhythm') {
        const palette = this.getActivePalette();
        this.paletteIndex = (this.paletteIndex + 1) % palette.length;
      }
    }

    const { activeColor, targetBrightness } = this.computeLedTarget(output);

    const result =
      this.snapshot.subMode === 'rhythm'
        ? bleManager.sendMusicColorAndBrightness(activeColor, targetBrightness, output.isBeat)
        : bleManager.sendMusicBrightness(activeColor, targetBrightness);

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

  computeLedTarget(output: { level: number; envelope: number }): {
    activeColor: RgbColor;
    targetBrightness: number;
  } {
    const maxBr = Math.max(20, Math.min(100, this.params.baseBrightness));
    const { floor, punch } = this.snapshot.tuning;
    const floorBr = Math.max(0, Math.min(maxBr - 5, Math.round(floor)));
    const gamma = 0.8 + (punch / 100) * 0.85;
    const shapedEnv = output.envelope > 0 ? output.envelope ** gamma : 0;
    const subMode = this.snapshot.subMode;

    if (subMode === 'pulse') {
      const peak = Math.min(100, Math.max(maxBr, floorBr + 40));
      const targetBrightness = Math.round(floorBr + (peak - floorBr) * shapedEnv);
      return { activeColor: this.params.baseColor, targetBrightness };
    }

    if (subMode === 'rhythm') {
      const palette = this.getActivePalette();
      const activeColor = palette[this.paletteIndex % palette.length] ?? this.params.baseColor;
      const targetBrightness = Math.round(floorBr + (maxBr - floorBr) * shapedEnv);
      return { activeColor, targetBrightness };
    }

    const shapedLvl = Math.min(1, output.level * 1.25);
    const targetBrightness = Math.round(floorBr + (maxBr - floorBr) * shapedLvl);
    return { activeColor: this.params.baseColor, targetBrightness };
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
