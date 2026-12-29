import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { bleManager } from '../ble/BleManager';
import type { RgbColor } from '../ble/types';
import { BeatDetector } from './beatDetector';
import { sampleDemoBeatEnergies } from './demoBeatSynth';
import {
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
 * Изолированный аудио-движок музыкального режима (DSP + микрофон Android + Demo 124 BPM):
 * — Zero-rerender rAF-подписка для 120 Гц canvas VU-метра (0 React setState в цикле);
 * — Удержание экрана (KeepAwake / Screen WakeLock) пока активен микрофон, немедленный сброс на stop();
 * — Защита BLE-контроллера через 55 мс троттлинг + deadband в BleManager.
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
    source: Capacitor.isNativePlatform() ? 'microphone' : 'demo',
    permission: 'idle',
    error: null,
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
   * Запускает музыкальный режим:
   * — В Demo-режиме (или при forceDemo) стартует встроенный генератор 124 BPM;
   * — На реальном устройстве запрашивает микрофон (без AEC/NS/AGC, чтобы Android не душил трек).
   */
  async start(preferDemo: boolean): Promise<boolean> {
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
        source: 'demo',
        permission: 'granted',
        error: null,
        beatsDetected: 0,
        packetsSent: 0,
        packetsSkippedByDeadband: 0,
      };
      this.startLoop('demo');
      return true;
    }

    return this.startMicrophone();
  }

  async retryMicrophone(): Promise<boolean> {
    this.stop();
    bleManager.resetMusicDeadband();
    this.detector.reset();
    return this.startMicrophone();
  }

  private async startMicrophone(): Promise<boolean> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this.updateSnapshot({
        running: false,
        permission: 'unsupported',
        error: 'Микрофон недоступен в этом окружении. Включите демо-бит для проверки.',
      });
      return false;
    }

    this.updateSnapshot({ permission: 'requesting', error: null });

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
        permission: 'granted',
        error: null,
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
        permission: denied ? 'denied' : 'unsupported',
        error: denied
          ? 'Доступ к микрофону отклонён. Разрешите запись аудио, чтобы лента реагировала на музыку.'
          : 'Не удалось включить микрофон. Проверьте, не занят ли он другим приложением.',
      });
      return false;
    }
  }

  /** Немедленно останавливает rAF, микрофонные дорожки, AudioContext и отпускает WakeLock */
  stop(): void {
    if (this.rafId !== 0) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Игнорируем уже остановленные дорожки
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

    if (this.snapshot.running) {
      this.updateSnapshot({ running: false });
    }
  }

  private getActivePalette(): readonly RgbColor[] {
    if (this.snapshot.palette === 'swatches' && this.params.customPaletteColors.length >= 2) {
      return this.params.customPaletteColors;
    }
    return MUSIC_PALETTES[this.snapshot.palette].colors;
  }

  private startLoop(source: AudioSourceKind): void {
    const step = (nowMs: number) => {
      if (!this.snapshot.running) return;

      let output: BeatDetectorOutput;
      if (source === 'microphone' && this.analyser && this.freqBuffer) {
        this.analyser.getByteFrequencyData(this.freqBuffer);
        output = this.detector.processSpectrum(this.freqBuffer, nowMs);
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

      // Отправляем в BLE через жёсткий троттлинг + deadband (0 спама на микроколебаниях)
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
        source,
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
      // Мягкий базовый фон + резкая вспышка на ударе баса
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

    // Поток: плавное дыхание яркости синхронно с громкостью трека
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
        // fallback к Web WakeLock ниже
      }
    }

    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      try {
        const nav = navigator as Navigator & {
          wakeLock: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
        };
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
      } catch {
        // Браузер может отклонить WakeLock в фоне/headless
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

  private updateSnapshot(patch: Partial<AudioEngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.stateListeners) {
      listener();
    }
  }
}

export const audioEngine = new AudioEngine();
