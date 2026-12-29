import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
import type { RgbColor } from '../ble/types';
import { BeatDetector } from './beatDetector';
import { sampleDemoBeatEnergies } from './demoBeatSynth';
import {
  combineAudioFrameEnergies,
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
  type BeatDetectorOutput,
  MUSIC_PALETTES,
  type MusicPaletteId,
  type MusicSubMode,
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

/**
 * Аудио-движок Grisard LED v1.4.0 (с полноценной фоновой работой на Android):
 * — На Android ОБА источника («Устройство» и «Микрофон / Голос») работают в нативном
 *   LedBackgroundService (Visualizer(0) / AudioPlaybackCapture / AudioRecord 16-bit PCM)
 *   под PARTIAL_WAKE_LOCK;
 * — Обработка нативных audioFrame и отправка BLE-команд выполняются НАПРЯМУЮ в callback события,
 *   без зависимости от requestAnimationFrame (продолжает работать при свёрнутом приложении и
 *   выключенном экране!);
 * — В браузере / Demo-режиме при document.hidden === true автоматически переключается с rAF
 *   на 55 мс фоновый интервал, не останавливая отправку BLE-пакетов.
 */
export class AudioEngine {
  private stateListeners = new Set<() => void>();
  private frameListeners = new Set<(frame: AudioLiveFrame) => void>();

  private detector = new BeatDetector({ fftSize: 512, cooldownMs: 145, backgroundWindowMs: 1200 });
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private freqBuffer: Uint8Array<ArrayBuffer> | null = null;
  private wakeLockSentinel: { release(): Promise<void> } | null = null;

  private nativeFrameHandle: PluginListenerHandle | null = null;
  private nativeStateHandle: PluginListenerHandle | null = null;

  private rafId = 0;
  private bgIntervalId: ReturnType<typeof setInterval> | null = null;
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
    beatsDetected: 0,
    packetsSent: 0,
    packetsSkippedByDeadband: 0,
    backgroundActive: false,
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.__GRISARD_AUDIO__ = {
        getSnapshot: () => this.snapshot,
        getLastFrame: () => this.lastFrame,
      };
      this.bindVisibilitySwitch();
    }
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

  /**
   * Запускает музыкальный режим для выбранного источника (`device` или `microphone`).
   * — На Android оба источника работают в нативном LedBackgroundService;
   * — В браузере / Demo-режиме для `device` запускается 124 BPM тестовый бит.
   */
  async start(source: AudioSourceKind, preferDemo: boolean): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    bleManager.setHighPriorityLink(true);
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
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
      };
      this.notifyState();
      this.startWebLoop('demo');
      return true;
    }

    if (source === 'device') {
      if (isNativeSystemAudioSupported()) {
        return this.startNativeAudio('visualizer', 'device');
      }
      // На ПК в браузере нет глобального Visualizer(0) — запускаем 124 BPM демо-бит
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
      });
      this.startWebLoop('demo');
      return true;
    }

    // Источник «Микрофон / Голос»: на Android всегда используем нативный AudioRecord в LedBackgroundService
    if (isNativeSystemAudioSupported()) {
      const ok = await this.startNativeAudio('nativeMicrophone', 'microphone');
      if (ok) return true;
      // Если пользователь явно отказал в RECORD_AUDIO, не дублируем запрос через WebView
      if (this.snapshot.permission === 'denied') return false;
    }

    return this.startWebMicrophone();
  }

  /** Усиленный путь захвата на Android 10+: MediaProjection + AudioPlaybackCapture */
  async startAndroidPlaybackCapture(): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    bleManager.setHighPriorityLink(true);
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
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
    if (frame.silent !== this.snapshot.silenceHint) {
      this.updateSnapshot({ silenceHint: frame.silent });
    }
    const { driveEnergy, broadband } = combineAudioFrameEnergies(frame);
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
      // Отклонение POST_NOTIFICATIONS не должно мешать работе Foreground Service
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
    });

    await this.maybeRequestNotificationsOnce();

    try {
      this.nativeFrameHandle = await SystemAudio.addListener('audioFrame', (raw) => {
        const frame = parseSystemAudioFrame(raw);
        if (!frame) return;
        this.ingestNativeFrame(frame);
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
      });

      // Если нативный Foreground Service (с PARTIAL_WAKE_LOCK) не запущен — удерживаем экран
      if (!backgroundStarted) {
        await this.acquireScreenWakeLock();
      }
      return true;
    } catch (err) {
      await this.cleanupNativeListeners();
      bleManager.setHighPriorityLink(false);
      const msg = err instanceof Error ? err.message : String(err);
      const denied = /denied|permission/i.test(msg);
      const cancelled = /cancel/i.test(msg);

      this.updateSnapshot({
        running: false,
        source,
        channel: tier,
        permission: denied ? 'denied' : cancelled ? 'idle' : 'unsupported',
        backgroundActive: false,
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
      bleManager.setHighPriorityLink(false);
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: 'unsupported',
        backgroundActive: false,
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
        bleManager.setHighPriorityLink(false);
        this.updateSnapshot({
          running: false,
          source: 'microphone',
          channel: 'microphone',
          permission: 'unsupported',
          backgroundActive: false,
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
        cooldownMs: 145,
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
      });
      await this.acquireScreenWakeLock();
      this.startWebLoop('microphone');
      return true;
    } catch (err) {
      bleManager.setHighPriorityLink(false);
      const name = err instanceof Error ? err.name : '';
      const denied = name === 'NotAllowedError' || name === 'PermissionDeniedError';
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: denied ? 'denied' : 'unsupported',
        backgroundActive: false,
        error: denied
          ? 'Доступ к микрофону отклонён. Разрешите запись или переключитесь на «Устройство».'
          : 'Не удалось включить микрофон. Проверьте, не занят ли он другим приложением.',
      });
      return false;
    }
  }

  /** Гарантированно освобождает нативный сервис аудио, микрофон, AudioContext и WakeLock */
  stop(): void {
    this.stopWebDrivers();
    this.activeWebChannel = null;
    bleManager.setHighPriorityLink(false);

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

    if (this.snapshot.running || this.snapshot.silenceHint || this.snapshot.backgroundActive) {
      this.updateSnapshot({ running: false, silenceHint: false, backgroundActive: false });
    }
  }

  private async cleanupNativeListeners(): Promise<void> {
    if (this.nativeFrameHandle) {
      try {
        await this.nativeFrameHandle.remove();
      } catch {
        // ignore
      }
      this.nativeFrameHandle = null;
    }
    if (this.nativeStateHandle) {
      try {
        await this.nativeStateHandle.remove();
      } catch {
        // ignore
      }
      this.nativeStateHandle = null;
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
      // При уходе вкладки в фон (rAF остановлен) немедленно переключаемся на фоновый интервал!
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
      output = this.detector.processEnergies(demo.bassEnergy, demo.broadband, nowMs);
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

    // В фоне 0 отрисовки Canvas: шлём визуальные фреймы только пока экран видим
    if (!this.isDocumentHidden()) {
      for (const listener of this.frameListeners) {
        listener(frame);
      }
    }

    return frame;
  }

  private computeLedTarget(output: { level: number; envelope: number }): {
    activeColor: RgbColor;
    targetBrightness: number;
  } {
    const maxBr = Math.max(25, Math.min(100, this.params.baseBrightness));
    const subMode = this.snapshot.subMode;

    if (subMode === 'pulse') {
      const floor = Math.max(16, Math.round(maxBr * 0.34));
      const peak = Math.min(100, Math.max(maxBr, floor + 44));
      const targetBrightness = Math.round(floor + (peak - floor) * output.envelope);
      return { activeColor: this.params.baseColor, targetBrightness };
    }

    if (subMode === 'rhythm') {
      const palette = this.getActivePalette();
      const activeColor = palette[this.paletteIndex % palette.length] ?? this.params.baseColor;
      const floor = Math.max(24, Math.round(maxBr * 0.56));
      const targetBrightness = Math.round(floor + (maxBr - floor) * output.envelope);
      return { activeColor, targetBrightness };
    }

    const floor = Math.max(14, Math.round(maxBr * 0.25));
    const shaped = Math.min(1, output.level * 1.25);
    const targetBrightness = Math.round(floor + (maxBr - floor) * shaped);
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
