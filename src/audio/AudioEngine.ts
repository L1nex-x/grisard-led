import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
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
const NATIVE_WATCHDOG_CHECK_MS = 1200;
const NATIVE_FRAME_STALL_MS = 3200;
const NATIVE_WATCHDOG_COOLDOWN_MS = 4500;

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
 * Аудио-движок Grisard LED v1.5.0 (многочасовая стабильность + гибкий тюнинг ритма):
 * — На Android оба источника («Устройство» и «Микрофон / Голос») работают в LedBackgroundService
 *   под PARTIAL_WAKE_LOCK с 4-полосным анализом (суб-бас, голос, верха, RMS);
 * — Прямая обработка нативных audioFrame без rAF + JS-watchdog (перезапускает поток при молчании > 3.2 с);
 * — Запрещает readRssi коллизии через bleManager.setStreamActive(true) и сам восстанавливается
 *   после тихого BLE-реконнекта;
 * — Применяет фокус частот, резкость удара (punch), яркость в паузах (floor 0–60%) и плотность бита
 *   (cooldownMs 85–260 мс) на лету на 120 Гц без перезапуска потока.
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

  private nativeFrameHandle: PluginListenerHandle | null = null;
  private nativeStateHandle: PluginListenerHandle | null = null;
  private nativeHealthHandle: PluginListenerHandle | null = null;
  private bleReconnectUnsub: (() => void) | null = null;

  private rafId = 0;
  private bgIntervalId: ReturnType<typeof setInterval> | null = null;
  private nativeWatchdogId: ReturnType<typeof setInterval> | null = null;
  private lastNativeFrameAtMs = 0;
  private lastNativeWatchdogRestartMs = 0;
  private activeWebChannel: AudioCaptureChannel | null = null;
  private visibilityListenerBound = false;
  private notificationPromptAttempted = false;
  private backgroundModeEnabled = true;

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
      if (!this.snapshot.running) return;
      bleManager.resetMusicDeadband();
      bleManager.setStreamActive(true);
      bleManager.sendColor(this.params.baseColor, this.params.baseBrightness, true);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  getSnapshot = (): AudioEngineSnapshot => this.snapshot;

  /** Подписка 120 Гц для LightHorizonCanvas — в фоне пропускает отрисовку */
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
  }

  setSubMode(subMode: MusicSubMode): void {
    if (this.snapshot.subMode === subMode) return;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ subMode });
  }

  setPalette(palette: MusicPaletteId): void {
    if (this.snapshot.palette === palette) return;
    this.paletteIndex = 0;
    bleManager.resetMusicDeadband();
    this.updateSnapshot({ palette });
  }

  /** Zero-render обновление порога во время 120 Гц перетаскивания слайдера */
  setSensitivityLive(sensitivity: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(sensitivity)));
    this.detector.setSensitivity(clamped);
    this.snapshot.sensitivity = clamped;
  }

  setSensitivity(sensitivity: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(sensitivity)));
    this.detector.setSensitivity(clamped);
    if (this.snapshot.sensitivity !== clamped) {
      this.updateSnapshot({ sensitivity: clamped });
    }
  }

  /** Zero-render обновление параметров тюнинга во время 120 Гц драга (без рестарта потока) */
  setTuningLive(patch: Partial<MusicTuningConfig>): void {
    const next = sanitizeTuning(patch, this.snapshot.tuning);
    this.applyTuningToDetector(next);
    this.snapshot.tuning = next;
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

    if (source === 'device') {
      if (isNativeSystemAudioSupported()) {
        return this.startNativeAudio('visualizer', 'device');
      }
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

    if (isNativeSystemAudioSupported()) {
      const ok = await this.startNativeAudio('nativeMicrophone', 'microphone');
      if (ok) return true;
      if (this.snapshot.permission === 'denied') return false;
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

    if (!isNativeSystemAudioSupported()) {
      return this.start('device', true);
    }
    return this.startNativeAudio('playbackCapture', 'device');
  }

  async retryCurrentSource(preferDemo: boolean): Promise<boolean> {
    return this.start(this.snapshot.source, preferDemo);
  }

  /**
   * Прямая обработка входящего нативного фрейма (вызывается без rAF прямо из события плагина
   * или из юнит-тестов). Продолжает отправлять BLE-команды даже при document.hidden === true.
   */
  ingestNativeFrame(frame: SystemAudioFrame, nowMsOverride?: number): AudioLiveFrame | null {
    if (!this.snapshot.running) return null;
    this.lastNativeFrameAtMs = Date.now();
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
    if (!isNativeSystemAudioSupported()) return;
    this.notificationPromptAttempted = true;
    try {
      await SystemAudio.requestNotificationPermission();
    } catch {
      // ignore
    }
  }

  private startNativeWatchdog(): void {
    this.stopNativeWatchdog();
    this.lastNativeFrameAtMs = Date.now();
    this.lastNativeWatchdogRestartMs = 0;

    this.nativeWatchdogId = setInterval(() => {
      if (!this.snapshot.running) return;
      const now = Date.now();
      const stalled = now - this.lastNativeFrameAtMs >= NATIVE_FRAME_STALL_MS;
      const cooledDown = now - this.lastNativeWatchdogRestartMs >= NATIVE_WATCHDOG_COOLDOWN_MS;
      if (stalled && cooledDown) {
        this.lastNativeWatchdogRestartMs = now;
        this.updateSnapshot({
          streamStatus: 'restarting',
          audioRestarts: this.snapshot.audioRestarts + 1,
        });
        void SystemAudio.restartAudioCapture().catch(() => {});
      }
    }, NATIVE_WATCHDOG_CHECK_MS);
  }

  private stopNativeWatchdog(): void {
    if (this.nativeWatchdogId !== null) {
      clearInterval(this.nativeWatchdogId);
      this.nativeWatchdogId = null;
    }
  }

  private async startNativeAudio(tier: NativeAudioTier, source: AudioSourceKind): Promise<boolean> {
    this.updateSnapshot({
      source,
      channel: tier,
      permission: 'requesting',
      error: null,
      silenceHint: false,
      backgroundActive: false,
      streamStatus: 'restarting',
    });

    await this.maybeRequestNotificationsOnce();

    try {
      this.nativeFrameHandle = await SystemAudio.addListener('audioFrame', (raw) => {
        const frame = parseSystemAudioFrame(raw);
        if (!frame) return;
        this.ingestNativeFrame(frame);
      });

      this.nativeHealthHandle = await SystemAudio.addListener('audioHealth', (ev) => {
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

      this.nativeStateHandle = await SystemAudio.addListener('audioState', (ev) => {
        if (!ev.running && this.snapshot.running) {
          this.stop();
          this.updateSnapshot({
            error: ev.reason ?? 'Захват звука остановлен.',
          });
        }
      });

      let backgroundStarted = false;
      if (tier === 'playbackCapture') {
        const res = await SystemAudio.startPlaybackCapture();
        backgroundStarted = res.background !== false;
      } else if (tier === 'nativeMicrophone') {
        const res = await SystemAudio.startMicrophone({
          backgroundEnabled: this.backgroundModeEnabled,
        });
        backgroundStarted = res.background !== false;
      } else {
        const res = await SystemAudio.startVisualizer({
          backgroundEnabled: this.backgroundModeEnabled,
        });
        backgroundStarted = res.background !== false;
      }

      this.startedAtMs = this.nowMs();
      this.updateSnapshot({
        running: true,
        source,
        channel: tier,
        permission: 'granted',
        error: null,
        silenceHint: false,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
        backgroundActive: backgroundStarted,
        streamStatus: 'active',
      });

      this.startNativeWatchdog();

      if (!backgroundStarted) {
        await this.acquireScreenWakeLock();
      }
      return true;
    } catch (err) {
      await this.cleanupNativeListeners();
      bleManager.setStreamActive(false);
      const msg = err instanceof Error ? err.message : String(err);
      const denied = /denied|permission/i.test(msg);
      const cancelled = /cancel/i.test(msg);

      this.updateSnapshot({
        running: false,
        source,
        channel: tier,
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

  /** Гарантированно освобождает нативный сервис аудио, watchdog, микрофон, AudioContext и WakeLock */
  stop(): void {
    this.stopWebDrivers();
    this.stopNativeWatchdog();
    this.activeWebChannel = null;
    bleManager.setStreamActive(false);

    if (isNativeSystemAudioSupported()) {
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
    const handles = [this.nativeFrameHandle, this.nativeStateHandle, this.nativeHealthHandle];
    this.nativeFrameHandle = null;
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

  /**
   * Вычисляет целевой цвет и яркость ленты с учётом пользовательского тюнинга:
   * — `floor` (0..60%): при 0% лента полностью гаснет между ударами для максимального эффекта «под бит»;
   * — `punch` (0..100%): формирует кривую спада (мягкая дуга vs хлёсткий сухой удар).
   */
  computeLedTarget(output: { level: number; envelope: number }): {
    activeColor: RgbColor;
    targetBrightness: number;
  } {
    const maxBr = Math.max(20, Math.min(100, this.params.baseBrightness));
    const { floor, punch } = this.snapshot.tuning;
    const floorBr = Math.max(0, Math.min(maxBr - 5, Math.round(floor)));
    const gamma = 0.8 + (punch / 100) * 0.85; // 0.80 (мягко) .. 1.65 (хлёстко)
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
        // fallback к Web WakeLock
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
