import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
import type { RgbColor } from '../ble/types';
import { BeatDetector } from './beatDetector';
import { sampleDemoBeatEnergies } from './demoBeatSynth';
import { isNativeSystemAudioSupported, parseSystemAudioFrame, SystemAudio } from './systemAudio';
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

/**
 * Аудио-движок Grisard LED v1.1.0:
 * — По умолчанию слушает внутренний звук Android-устройства через SystemAudioPlugin
 *   (Visualizer(0) на глобальном миксе + усиленный Android 10+ AudioPlaybackCapture);
 * — Резервный источник «Микрофон» через Web Audio AnalyserNode (для внешней колонки / ПК);
 * — В браузере / Demo-режиме автоматически работает генератор 124 BPM;
 * — 120 Гц zero-render rAF для canvas VU-метра + 55 мс BLE-очередь с deadband.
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
  private nativeLastEnergy = { bassEnergy: 0, broadband: 0, updatedAtMs: 0 };

  private rafId = 0;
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
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.__GRISARD_AUDIO__ = {
        getSnapshot: () => this.snapshot,
        getLastFrame: () => this.lastFrame,
      };
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  getSnapshot = (): AudioEngineSnapshot => this.snapshot;

  /** Подписка 120 Гц для canvas VU-метра — работает напрямую в rAF без React-рендеров */
  subscribeFrame(listener: (frame: AudioLiveFrame) => void): () => void {
    this.frameListeners.add(listener);
    if (this.lastFrame) listener(this.lastFrame);
    return () => {
      this.frameListeners.delete(listener);
    };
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
   * Запускает музыкальный режим для выбранного источника (`device` по умолчанию или `microphone`).
   * В Demo/веб-превью для `device` (или forceDemo) запускает 124 BPM тестовый ритм.
   */
  async start(source: AudioSourceKind, preferDemo: boolean): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
    this.paletteIndex = 0;

    if (preferDemo) {
      this.startedAtMs = performance.now();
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
      };
      this.notifyState();
      this.startLoop('demo');
      return true;
    }

    if (source === 'device') {
      if (isNativeSystemAudioSupported()) {
        return this.startNativeSystemAudio('visualizer');
      }
      // На десктопе в браузере нет глобального Visualizer(0) — запускаем 124 BPM демо-бит
      this.startedAtMs = performance.now();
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
      });
      this.startLoop('demo');
      return true;
    }

    return this.startMicrophone();
  }

  /** Усиленный путь захвата на Android 10+: MediaProjection + AudioPlaybackCapture */
  async startAndroidPlaybackCapture(): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    this.detector.reset();
    this.detector.setSensitivity(this.snapshot.sensitivity);
    this.paletteIndex = 0;

    if (!isNativeSystemAudioSupported()) {
      return this.start('device', true);
    }
    return this.startNativeSystemAudio('playbackCapture');
  }

  async retryCurrentSource(preferDemo: boolean): Promise<boolean> {
    return this.start(this.snapshot.source, preferDemo);
  }

  private async startNativeSystemAudio(tier: 'visualizer' | 'playbackCapture'): Promise<boolean> {
    this.updateSnapshot({
      source: 'device',
      channel: tier,
      permission: 'requesting',
      error: null,
      silenceHint: false,
    });

    try {
      this.nativeLastEnergy = { bassEnergy: 0, broadband: 0, updatedAtMs: performance.now() };

      this.nativeFrameHandle = await SystemAudio.addListener('audioFrame', (raw) => {
        const frame = parseSystemAudioFrame(raw);
        if (!frame) return;
        this.nativeLastEnergy = {
          bassEnergy: frame.bassEnergy,
          broadband: frame.broadband,
          updatedAtMs: performance.now(),
        };
        if (frame.silent !== this.snapshot.silenceHint) {
          this.updateSnapshot({ silenceHint: frame.silent });
        }
      });

      this.nativeStateHandle = await SystemAudio.addListener('audioState', (ev) => {
        if (!ev.running && this.snapshot.running) {
          this.stop();
          this.updateSnapshot({
            error: ev.reason ?? 'Захват системного звука остановлен.',
          });
        }
      });

      if (tier === 'playbackCapture') {
        await SystemAudio.startPlaybackCapture();
      } else {
        await SystemAudio.startVisualizer();
      }

      this.startedAtMs = performance.now();
      this.updateSnapshot({
        running: true,
        source: 'device',
        channel: tier,
        permission: 'granted',
        error: null,
        silenceHint: false,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
      });

      await this.acquireWakeLock();
      this.startLoop(tier);
      return true;
    } catch (err) {
      await this.cleanupNativeListeners();
      const msg = err instanceof Error ? err.message : String(err);
      const denied = /denied|permission/i.test(msg);
      const cancelled = /cancel/i.test(msg);

      this.updateSnapshot({
        running: false,
        source: 'device',
        channel: tier,
        permission: denied ? 'denied' : cancelled ? 'idle' : 'unsupported',
        error: denied
          ? 'Нужно разрешение аудио, чтобы приложение считывало звук плеера.'
          : cancelled
            ? 'Системный захват звука отменён. Можно повторить или переключиться на Микрофон.'
            : 'Не удалось захватить звук устройства. Попробуйте усиленный захват или Микрофон.',
      });
      return false;
    }
  }

  private async startMicrophone(): Promise<boolean> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: 'unsupported',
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
        this.updateSnapshot({
          running: false,
          source: 'microphone',
          channel: 'microphone',
          permission: 'unsupported',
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

      this.startedAtMs = performance.now();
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
      });
      await this.acquireWakeLock();
      this.startLoop('microphone');
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const denied = name === 'NotAllowedError' || name === 'PermissionDeniedError';
      this.updateSnapshot({
        running: false,
        source: 'microphone',
        channel: 'microphone',
        permission: denied ? 'denied' : 'unsupported',
        error: denied
          ? 'Доступ к микрофону отклонён. Разрешите запись или переключитесь на «Устройство».'
          : 'Не удалось включить микрофон. Проверьте, не занят ли он другим приложением.',
      });
      return false;
    }
  }

  /** Гарантированно освобождает Visualizer, MediaProjection/FGS, микрофон, AudioContext и WakeLock */
  stop(): void {
    if (this.rafId !== 0) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }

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
    void this.releaseWakeLock();

    if (this.snapshot.running || this.snapshot.silenceHint) {
      this.updateSnapshot({ running: false, silenceHint: false });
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

  private startLoop(channel: AudioCaptureChannel): void {
    const step = (nowMs: number) => {
      if (!this.snapshot.running) return;

      let output: BeatDetectorOutput;
      if (channel === 'microphone' && this.analyser && this.freqBuffer) {
        this.analyser.getByteFrequencyData(this.freqBuffer);
        output = this.detector.processSpectrum(this.freqBuffer, nowMs);
      } else if (channel === 'visualizer' || channel === 'playbackCapture') {
        const stale = nowMs - this.nativeLastEnergy.updatedAtMs > 250;
        const bass = stale ? 0 : this.nativeLastEnergy.bassEnergy;
        const broad = stale ? 0 : this.nativeLastEnergy.broadband;
        output = this.detector.processEnergies(bass, broad, nowMs);
      } else {
        const demo = sampleDemoBeatEnergies(nowMs - this.startedAtMs);
        output = this.detector.processEnergies(demo.bassEnergy, demo.broadband, nowMs);
      }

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

      for (const listener of this.frameListeners) {
        listener(frame);
      }

      this.rafId = window.requestAnimationFrame(step);
    };

    this.rafId = window.requestAnimationFrame(step);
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

  private async acquireWakeLock(): Promise<void> {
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
