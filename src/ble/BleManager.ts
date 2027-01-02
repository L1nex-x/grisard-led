import { App as CapApp } from '@capacitor/app';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import {
  BleClient,
  ConnectionPriority,
  numbersToDataView,
  type ScanResult,
} from '@capacitor-community/bluetooth-le';
import { clampByte, clampPercent } from './channelOrder';
import {
  ColorTransitionEngine,
  computePwmBezierControl,
  getTransitionDurationMs,
  PwmTransitionEngine,
} from './colorTransition';
import { AtomicRgbDeadband, BleDeadbandFilter } from './deadband';
import {
  calibrateAtomicStreamBytes,
  calibrateAtomicStreamFloat,
  calibrateRgbForLed,
  computeHardwarePrecompensatedCommand,
  DEFAULT_CALIBRATION_CONFIG,
  DEFAULT_TURN_ON_FLOOR_B,
  DEFAULT_TURN_ON_FLOOR_G,
  getStreamPacingBounds,
} from './ledCalibration';
import {
  isNativeLedAvailable,
  type NativeBleStateEvent,
  NativeLed,
  type NativeScanDeviceEvent,
} from './nativeLed';
import {
  ALL_KNOWN_SERVICE_UUIDS,
  buildAtomicRgbPacket,
  buildBrightnessPacket,
  buildChipSpectrumModePacket,
  buildChipSpectrumSpeedPacket,
  buildColorPacket,
  buildModePacket,
  buildPowerPacket,
  buildSpeedPacket,
  bytesToHex,
  detectProtocolFromName,
  detectProtocolFromServiceUuids,
  isLikelyLedDevice,
  normalizeUuid,
  PROTOCOLS,
  type ResolvedGattEndpoint,
  resolveGattEndpoint,
} from './protocols';
import { BleThrottleQueue } from './throttleQueue';
import type {
  BleCommandKind,
  BleDeviceInfo,
  BlePacketLog,
  BleStateSnapshot,
  ChannelOrder,
  ChipSpectrumStyle,
  FloatRgb,
  LedCalibrationConfig,
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SavedDeviceRef,
  StreamSmoothnessMode,
  StripMode,
  TransitionSpeedMode,
} from './types';

interface QueuedCommand {
  command: BleCommandKind;
  bytes: number[];
  protocol: ProtocolId;
  isFinal: boolean;
}

interface WebBluetoothLikeDevice {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<{
      getPrimaryServices(): Promise<
        Array<{
          uuid: string;
          getCharacteristics(): Promise<
            Array<{
              uuid: string;
              properties: { write?: boolean; writeWithoutResponse?: boolean };
              writeValueWithoutResponse?(value: BufferSource): Promise<void>;
              writeValue?(value: BufferSource): Promise<void>;
            }>
          >;
        }>
      >;
    }>;
    disconnect(): void;
  };
  addEventListener?(event: string, listener: () => void): void;
}

interface WebBluetoothCharRef {
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
  properties: { write?: boolean; writeWithoutResponse?: boolean };
}

const DEMO_DEVICES: BleDeviceInfo[] = [
  {
    deviceId: 'DEMO-ELK-BLEDOM-20M',
    name: 'ELK-BLEDOM',
    rssi: -46,
    detectedProtocol: 'elk-bledom',
    isKnownLed: true,
    serviceUuids: PROTOCOLS['elk-bledom'].serviceUuids,
  },
  {
    deviceId: 'DEMO-TRIONES-A4B2',
    name: 'Triones-A4B2',
    rssi: -61,
    detectedProtocol: 'triones',
    isKnownLed: true,
    serviceUuids: PROTOCOLS.triones.serviceUuids,
  },
  {
    deviceId: 'DEMO-ZENGGE-RGB',
    name: 'Zengge-LEDnet',
    rssi: -69,
    detectedProtocol: 'zengge',
    isKnownLed: true,
    serviceUuids: PROTOCOLS.zengge.serviceUuids,
  },
  {
    deviceId: 'DEMO-OTHER-BAND',
    name: 'Smart Band 9',
    rssi: -74,
    detectedProtocol: undefined,
    isKnownLed: false,
    serviceUuids: [],
  },
];

const PACKET_HISTORY_LIMIT = 140;
const THROTTLE_INTERVAL_MS = 22;
const WRITE_TIMEOUT_MS = 520;
const MAX_CONSECUTIVE_WRITE_FAILS = 3;
const KEEP_ALIVE_INTERVAL_MS = 18_000;
const KEEP_ALIVE_IDLE_MIN_MS = 15_000;
const MAX_SILENT_RECONNECT_ATTEMPTS = 12;
const DRAG_EMA_TAU_MS = 26;
export const RECONNECT_BACKOFF_MS: readonly number[] = [
  1200, 2000, 3500, 5000, 5000, 5000, 5000, 5000,
];

export function getReconnectDelayMs(attemptIndex: number): number {
  const idx = Math.max(0, Math.min(RECONNECT_BACKOFF_MS.length - 1, Math.floor(attemptIndex)));
  return RECONNECT_BACKOFF_MS[idx];
}

export function shouldRunKeepAlivePing(
  streamActive: boolean,
  lastWriteAtMs: number,
  nowMs: number,
): boolean {
  if (streamActive) return false;
  return nowMs - lastWriteAtMs >= KEEP_ALIVE_IDLE_MIN_MS;
}

function hasWebBluetooth(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    typeof (navigator as Navigator & { bluetooth?: { requestDevice?: unknown } }).bluetooth
      ?.requestDevice === 'function'
  );
}

declare global {
  interface Window {
    __GRISARD_BLE__?: {
      getSnapshot: () => BleStateSnapshot;
      getPacketHistory: () => BlePacketLog[];
      clearPacketHistory: () => void;
    };
  }
}

/**
 * Профессиональный BLE-движок v1.6.0 для RGB-лент Grisard Electric 20 м:
 * — На Android делегирует единственному нативному владельцу BluetoothGatt внутри LedBackgroundService
 *   через NativeLedPlugin (0 конфликтов GATT, 100% автономная работа в фоне и Doze);
 * — На ПК / в Demo / в тестах использует двухслотовую BleThrottleQueue (приоритетный слот цвета
 *   отделён от стрима яркости — музыка больше никогда не затирает тапы по RGB-кругу);
 * — Калибровка Grisard/2835/RAW, плавные OKLab-переходы и мгновенная `sendMusicColorImmediate`.
 */
export class BleManager {
  private listeners = new Set<() => void>();
  private nativeInitialized = false;
  private nativeHandles: PluginListenerHandle[] = [];
  private nativeScanMap = new Map<string, BleDeviceInfo>();

  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private nextPacketId = 1;

  private activeEndpoint: ResolvedGattEndpoint | null = null;
  private webCharRef: WebBluetoothCharRef | null = null;
  private webDeviceRef: WebBluetoothLikeDevice | null = null;

  private savedTarget: SavedDeviceRef | null = null;
  private manualDisconnect = false;
  private connectInFlight = false;
  private keepAliveFailures = 0;
  private rssiUnsupported = false;
  private lastWriteAtMs = 0;
  private lastSentUiColor: RgbColor = { r: 235, g: 132, b: 52 };
  private lastSentBrightness = 82;
  private highPriorityActive = false;
  private streamActive = false;
  private consecutiveWriteErrors = 0;
  private reconnectedListeners = new Set<() => void>();

  private protocolOverride: ProtocolSelection = 'auto';
  private channelOrder: ChannelOrder = 'RGB';
  private calibration: LedCalibrationConfig = { ...DEFAULT_CALIBRATION_CONFIG };
  private transitionSpeed: TransitionSpeedMode = 'silk';
  private streamSmoothness: StreamSmoothnessMode = 'ultra';
  private customStripName = '';
  private elkHardwareFullScaleArmed = false;
  private chipModeActive = false;
  private dragEmaPwm: FloatRgb | null = null;
  private dragLastAtMs = 0;

  private snapshot: BleStateSnapshot;
  private readonly queue: BleThrottleQueue<QueuedCommand>;
  private readonly transition = new ColorTransitionEngine();
  private readonly pwmTransition = new PwmTransitionEngine();
  private readonly atomicDeadband = new AtomicRgbDeadband();
  private readonly streamDeadband = new BleDeadbandFilter(2.5, 4);
  private readonly musicDeadband = new BleDeadbandFilter(3.5, 5);
  private lifecycleBound = false;

  constructor() {
    const isNative = Capacitor.isNativePlatform();
    const defaultDemoDevice = DEMO_DEVICES[0];

    this.snapshot = {
      status: isNative ? 'disconnected' : 'demo',
      device: isNative ? null : defaultDemoDevice,
      protocol: 'elk-bledom',
      transportKind: isNative ? 'capacitor' : 'demo',
      lastError: null,
      scanResults: isNative ? [] : [...DEMO_DEVICES],
      scanCompleted: !isNative,
      isScanning: false,
      packetHistory: [],
      lastPacket: null,
      isDemo: !isNative,
      webBluetoothAvailable: !isNative && hasWebBluetooth(),
      rssi: isNative ? null : (defaultDemoDevice.rssi ?? -46),
      autoReconnectActive: true,
      keepAliveCount: 0,
      reconnectAttempt: 0,
      recoveriesCount: 0,
      writeTimeouts: 0,
      adaptiveIntervalMs: THROTTLE_INTERVAL_MS,
      streamSmoothness: 'ultra',
    };

    const initPacing = getStreamPacingBounds('ultra');
    this.queue = new BleThrottleQueue<QueuedCommand>((cmd) => this.executePacket(cmd), {
      intervalMs: initPacing.baseMs,
      minIntervalMs: initPacing.minMs,
      maxIntervalMs: initPacing.maxMs,
      adaptive: initPacing.adaptive,
      timeoutMs: WRITE_TIMEOUT_MS,
      onTimeout: (consecutive) => this.handleWriteTimeout(consecutive),
      onPacingChange: (intervalMs) => {
        if (this.snapshot.adaptiveIntervalMs !== intervalMs) {
          this.updateSnapshot({ adaptiveIntervalMs: intervalMs });
        }
      },
    });

    this.pwmTransition.snapPwm(
      calibrateAtomicStreamFloat(this.lastSentUiColor, this.calibration, this.lastSentBrightness),
    );

    if (typeof window !== 'undefined') {
      window.__GRISARD_BLE__ = {
        getSnapshot: () => this.snapshot,
        getPacketHistory: () => this.snapshot.packetHistory,
        clearPacketHistory: () => {
          this.snapshot.packetHistory = [];
          this.snapshot.lastPacket = null;
        },
      };
    }

    if (isNativeLedAvailable()) {
      void this.initNativeAndroidBridge();
    } else {
      this.bindLifecycleWatchdog();
    }
  }

  private async initNativeAndroidBridge(): Promise<void> {
    if (this.nativeHandles.length > 0) return;
    try {
      const stateHandle = await NativeLed.addListener('bleState', (ev) => {
        this.applyNativeBleState(ev);
      });
      const scanHandle = await NativeLed.addListener('scanDevice', (ev) => {
        this.applyNativeScanDevice(ev);
      });
      this.nativeHandles.push(stateHandle, scanHandle);

      const diag = await NativeLed.getDiagnostics();
      this.applyNativeBleState(diag);
    } catch {
      // ignore on non-native environments
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        void NativeLed.setUiVisibility({ visible: !document.hidden }).catch(() => {});
      });
    }
  }

  private applyNativeBleState(ev: NativeBleStateEvent): void {
    const prevStatus = this.snapshot.status;
    const prevRecoveries = this.snapshot.recoveriesCount;
    const device: BleDeviceInfo | null =
      ev.deviceId && (ev.status === 'connected' || ev.status === 'reconnecting')
        ? {
            deviceId: ev.deviceId,
            name: ev.deviceName || 'ELK-BLEDOM',
            rssi: ev.rssi,
            detectedProtocol: ev.protocol,
            isKnownLed: true,
          }
        : ev.status === 'connected'
          ? this.snapshot.device
          : null;

    this.updateSnapshot({
      status: ev.status,
      device,
      protocol: ev.protocol || 'elk-bledom',
      transportKind: 'capacitor',
      isDemo: false,
      rssi: typeof ev.rssi === 'number' ? ev.rssi : null,
      isScanning: Boolean(ev.isScanning),
      scanCompleted: !ev.isScanning && (this.snapshot.scanCompleted || this.nativeScanMap.size > 0),
      reconnectAttempt: ev.reconnectAttempt ?? 0,
      recoveriesCount: ev.recoveriesCount ?? 0,
      writeTimeouts: ev.writeTimeouts ?? 0,
      adaptiveIntervalMs: ev.adaptiveIntervalMs ?? this.snapshot.adaptiveIntervalMs,
      lastError: ev.lastError ?? null,
    });

    if (
      ev.status === 'connected' &&
      (prevStatus === 'reconnecting' || (ev.recoveriesCount ?? 0) > prevRecoveries)
    ) {
      for (const listener of this.reconnectedListeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
    }
  }

  private applyNativeScanDevice(ev: NativeScanDeviceEvent): void {
    const entry: BleDeviceInfo = {
      deviceId: ev.deviceId,
      name: ev.name,
      rssi: ev.rssi,
      detectedProtocol: ev.detectedProtocol,
      isKnownLed: ev.isKnownLed,
    };
    this.nativeScanMap.set(ev.deviceId, entry);
    const sorted = Array.from(this.nativeScanMap.values()).sort((a, b) => {
      if (a.isKnownLed !== b.isKnownLed) return a.isKnownLed ? -1 : 1;
      return (b.rssi ?? -120) - (a.rssi ?? -120);
    });
    this.updateSnapshot({ scanResults: sorted });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  onReconnected(listener: () => void): () => void {
    this.reconnectedListeners.add(listener);
    return () => {
      this.reconnectedListeners.delete(listener);
    };
  }

  setStreamActive(active: boolean): void {
    const prev = this.streamActive;
    this.streamActive = active;
    if (!isNativeLedAvailable()) {
      this.setHighPriorityLink(true);
      if (active && !prev && !this.chipModeActive) {
        this.armElkFullScaleForAtomicStream();
      } else if (!active && prev) {
        this.disarmElkFullScale();
      }
    }
  }

  isChipModeActive(): boolean {
    return this.chipModeActive;
  }

  setChipModeActive(active: boolean): void {
    this.chipModeActive = active;
    if (active) {
      this.transition.cancel();
      this.pwmTransition.cancel();
      this.disarmElkFullScale();
      this.queue.clearStream();
    }
  }

  getLastPwmFloat(): FloatRgb {
    return this.pwmTransition.getCurrentPwmFloat();
  }

  calibrateToPwmFloat(rgbFloat: FloatRgb, brightnessPct: number): FloatRgb {
    return calibrateAtomicStreamFloat(rgbFloat, this.calibration, brightnessPct);
  }

  /**
   * Для ELK-BLEDOM один раз выставляет аппаратную яркость 100%, чтобы потоковые кадры
   * шли одним атомарным RGB-пакетом (без двойных пакетов цвет+яркость и без мерцания).
   */
  private armElkFullScaleForAtomicStream(): void {
    if (this.elkHardwareFullScaleArmed) return;
    if (this.getEffectiveProtocol() !== 'elk-bledom') return;
    this.elkHardwareFullScaleArmed = true;
    const bytes = buildBrightnessPacket('elk-bledom', this.lastSentUiColor, 100, this.channelOrder);
    this.queue.flushArm({ command: 'brightness', bytes, protocol: 'elk-bledom', isFinal: false });
  }

  /** Возвращает аппаратную яркость ELK-BLEDOM обратно после завершения атомарного потока */
  private disarmElkFullScale(): void {
    if (!this.elkHardwareFullScaleArmed) return;
    this.elkHardwareFullScaleArmed = false;
  }

  getCurrentAdaptiveIntervalMs(): number {
    return this.queue.getCurrentIntervalMs();
  }

  isStreamActive(): boolean {
    return this.streamActive;
  }

  private handleWriteTimeout(consecutive: number): void {
    this.updateSnapshot({ writeTimeouts: this.snapshot.writeTimeouts + 1 });
    if (
      consecutive >= MAX_CONSECUTIVE_WRITE_FAILS &&
      this.snapshot.status === 'connected' &&
      !this.manualDisconnect
    ) {
      this.handleUnexpectedDisconnect();
    }
  }

  getSnapshot = (): BleStateSnapshot => this.snapshot;

  setConfig(config: {
    protocolOverride?: ProtocolSelection;
    channelOrder?: ChannelOrder;
    calibration?: LedCalibrationConfig;
    transitionSpeed?: TransitionSpeedMode;
    streamSmoothness?: StreamSmoothnessMode;
    customStripName?: string;
  }): void {
    if (config.protocolOverride !== undefined) {
      this.protocolOverride = config.protocolOverride;
      const resolved = this.getEffectiveProtocol();
      if (resolved !== this.snapshot.protocol) {
        this.updateSnapshot({ protocol: resolved });
      }
    }
    if (config.channelOrder !== undefined) {
      this.channelOrder = config.channelOrder;
    }
    if (config.calibration !== undefined) {
      this.calibration = config.calibration;
    }
    if (config.transitionSpeed !== undefined) {
      this.transitionSpeed = config.transitionSpeed;
    }
    if (config.customStripName !== undefined) {
      this.customStripName = config.customStripName.trim();
    }
    if (config.streamSmoothness !== undefined) {
      this.streamSmoothness = config.streamSmoothness;
      const bounds = getStreamPacingBounds(config.streamSmoothness);
      this.queue.setPacing(bounds);
      this.updateSnapshot({
        streamSmoothness: config.streamSmoothness,
        adaptiveIntervalMs: this.queue.getCurrentIntervalMs(),
      });
    }

    if (isNativeLedAvailable()) {
      void NativeLed.updateConfig({
        protocolOverride: this.protocolOverride,
        channelOrder: this.channelOrder,
        calProfile: this.calibration.profile,
        balR: this.calibration.balance.r,
        balG: this.calibration.balance.g,
        balB: this.calibration.balance.b,
        streamSmoothness: this.streamSmoothness,
        staticDimming: this.calibration.staticDimming ?? 'software',
        turnOnFloorG: this.calibration.turnOnFloorG ?? DEFAULT_TURN_ON_FLOOR_G,
        turnOnFloorB: this.calibration.turnOnFloorB ?? DEFAULT_TURN_ON_FLOOR_B,
        customStripName: this.customStripName,
      }).catch(() => {});
    }
  }

  getTransitionSpeed(): TransitionSpeedMode {
    return this.transitionSpeed;
  }

  getLastOutputFloat(): { colorFloat: FloatRgb; brightnessFloat: number } {
    return this.transition.getCurrentFloatState();
  }

  getCalibration(): LedCalibrationConfig {
    return this.calibration;
  }

  getCalibratedPreview(rgb: RgbColor): RgbColor {
    return calibrateRgbForLed(rgb, this.calibration);
  }

  syncLogicalState(color: RgbColor, brightness: number): void {
    this.lastSentUiColor = { ...color };
    this.lastSentBrightness = clampPercent(brightness, 1, 100);
    if (!this.transition.isRunning() && !this.pwmTransition.isRunning()) {
      this.transition.snap(color, brightness);
      this.pwmTransition.snapPwm(
        calibrateAtomicStreamFloat(color, this.calibration, this.lastSentBrightness),
      );
    }
  }

  getEffectiveProtocol(): ProtocolId {
    if (this.protocolOverride !== 'auto') return this.protocolOverride;
    return this.activeEndpoint?.protocol ?? this.snapshot.device?.detectedProtocol ?? 'elk-bledom';
  }

  enableDemoMode(device?: BleDeviceInfo): void {
    void this.stopScan();
    this.stopKeepAlive();
    this.cancelReconnect();
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.queue.clear();
    this.manualDisconnect = false;

    const target = device ?? DEMO_DEVICES[0];
    const detected = target.detectedProtocol ?? detectProtocolFromName(target.name) ?? 'elk-bledom';
    this.activeEndpoint = {
      protocol: detected,
      serviceUuid: PROTOCOLS[detected].serviceUuids[0],
      characteristicUuid: PROTOCOLS[detected].writeCharUuids[0],
      writeWithoutResponse: true,
    };
    this.updateSnapshot({
      status: 'demo',
      device: target,
      protocol: this.protocolOverride === 'auto' ? detected : this.protocolOverride,
      transportKind: 'demo',
      isDemo: true,
      lastError: null,
      scanResults: [...DEMO_DEVICES],
      scanCompleted: true,
      isScanning: false,
      rssi: target.rssi ?? -46,
      reconnectAttempt: 0,
    });
  }

  private bindLifecycleWatchdog(): void {
    if (this.lifecycleBound || typeof window === 'undefined') return;
    this.lifecycleBound = true;

    const handleResume = () => {
      if (this.manualDisconnect || !this.savedTarget) return;
      if (!Capacitor.isNativePlatform()) return;
      void this.verifyOrReconnectOnResume();
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    });

    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          handleResume();
        }
      }).catch(() => {});
    }
  }

  private async verifyOrReconnectOnResume(): Promise<void> {
    if (this.manualDisconnect || !this.savedTarget || this.connectInFlight) return;
    const ready = await this.ensureNativeReady(true);
    if (!ready) return;

    if (this.snapshot.status === 'connected' && this.snapshot.device) {
      try {
        const connected = await BleClient.getConnectedDevices(ALL_KNOWN_SERVICE_UUIDS);
        const stillHere = connected.some((d) => d.deviceId === this.snapshot.device?.deviceId);
        if (stillHere) {
          void this.performKeepAlivePing();
          return;
        }
      } catch {
        // fallback к ping
      }
      const alive = await this.performKeepAlivePing();
      if (alive) return;
    }

    this.scheduleSilentReconnect(0);
  }

  private async ensureNativeReady(silent = false): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    try {
      if (!this.nativeInitialized) {
        await BleClient.initialize({ androidNeverForLocation: true });
        this.nativeInitialized = true;
      }
      const enabled = await BleClient.isEnabled();
      if (!enabled) {
        if (!silent) {
          this.updateSnapshot({
            lastError: 'Включите Bluetooth на телефоне, чтобы найти ленту.',
          });
        }
        return false;
      }
      return true;
    } catch (err) {
      if (!silent) {
        this.updateSnapshot({
          lastError:
            err instanceof Error
              ? `Нет доступа к Bluetooth: ${err.message}`
              : 'Не удалось инициализировать Bluetooth.',
        });
      }
      return false;
    }
  }

  async autoConnectLastDevice(saved: SavedDeviceRef | null): Promise<boolean> {
    if (!saved) return false;
    this.savedTarget = saved;
    this.manualDisconnect = false;

    if (isNativeLedAvailable()) {
      try {
        const res = await NativeLed.connect({
          deviceId: saved.deviceId,
          deviceName: saved.name,
          preferredProtocol: saved.protocol,
          silent: true,
        });
        return Boolean(res.started);
      } catch {
        return false;
      }
    }

    if (!Capacitor.isNativePlatform()) {
      const demoMatch = DEMO_DEVICES.find((d) => d.deviceId === saved.deviceId);
      if (demoMatch) {
        this.enableDemoMode(demoMatch);
        return true;
      }
      return false;
    }

    const ready = await this.ensureNativeReady(true);
    if (!ready) return false;

    const info: BleDeviceInfo = {
      deviceId: saved.deviceId,
      name: saved.name,
      detectedProtocol: saved.protocol,
      isKnownLed: true,
    };

    const directOk = await this.connectNativeDevice(info, true);
    if (directOk) return true;

    const scannedDevice = await this.quickTargetedScan(saved, 3200);
    if (scannedDevice) {
      return this.connectNativeDevice(scannedDevice, true);
    }

    this.scheduleSilentReconnect(0);
    return false;
  }

  private async quickTargetedScan(
    saved: SavedDeviceRef,
    timeoutMs: number,
  ): Promise<BleDeviceInfo | null> {
    if (!Capacitor.isNativePlatform()) return null;
    return new Promise((resolve) => {
      let resolved = false;
      const finish = (dev: BleDeviceInfo | null) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        void BleClient.stopLEScan().catch(() => {});
        resolve(dev);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);

      void BleClient.requestLEScan({ allowDuplicates: false }, (result: ScanResult) => {
        const id = result.device.deviceId;
        const name = (result.localName || result.device.name || '').trim();
        const uuids = (result.uuids ?? []).map(normalizeUuid);
        const matchesId = id === saved.deviceId;
        const matchesName =
          Boolean(name) && Boolean(saved.name) && name.toLowerCase() === saved.name.toLowerCase();

        if (matchesId || matchesName) {
          finish({
            deviceId: id,
            name: name || saved.name,
            rssi: result.rssi,
            detectedProtocol:
              detectProtocolFromServiceUuids(uuids) ??
              detectProtocolFromName(name) ??
              saved.protocol,
            isKnownLed: true,
            serviceUuids: uuids,
          });
        }
      }).catch(() => finish(null));
    });
  }

  private scheduleSilentReconnect(attemptIndex: number): void {
    this.cancelReconnect();
    if (this.manualDisconnect || !this.savedTarget || !Capacitor.isNativePlatform()) return;
    if (attemptIndex >= MAX_SILENT_RECONNECT_ATTEMPTS) {
      this.updateSnapshot({ status: 'disconnected', reconnectAttempt: 0 });
      return;
    }

    const delayMs = getReconnectDelayMs(attemptIndex);
    this.updateSnapshot({
      status: 'reconnecting',
      reconnectAttempt: attemptIndex + 1,
      lastError: null,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runReconnectAttempt(attemptIndex);
    }, delayMs);
  }

  private async runReconnectAttempt(attemptIndex: number): Promise<void> {
    if (this.manualDisconnect || !this.savedTarget || this.connectInFlight) return;
    if (this.snapshot.status === 'connected') return;

    const ready = await this.ensureNativeReady(true);
    if (!ready) {
      this.scheduleSilentReconnect(attemptIndex + 1);
      return;
    }

    const target = this.savedTarget;
    let ok = await this.connectNativeDevice(
      {
        deviceId: target.deviceId,
        name: target.name,
        detectedProtocol: target.protocol,
        isKnownLed: true,
      },
      true,
    );

    if (!ok && attemptIndex === 1) {
      const scanned = await this.quickTargetedScan(target, 2800);
      if (scanned) {
        ok = await this.connectNativeDevice(scanned, true);
      }
    }

    if (!ok && !this.manualDisconnect) {
      this.scheduleSilentReconnect(attemptIndex + 1);
    }
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startKeepAlive(): void {
    this.stopKeepAlive();
    this.keepAliveFailures = 0;
    this.rssiUnsupported = false;

    if (!Capacitor.isNativePlatform() || isNativeLedAvailable()) return;

    this.keepAliveTimer = setInterval(() => {
      void this.performKeepAlivePing();
    }, KEEP_ALIVE_INTERVAL_MS);
  }

  private stopKeepAlive(): void {
    if (this.keepAliveTimer !== null) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private async performKeepAlivePing(): Promise<boolean> {
    if (this.snapshot.status !== 'connected' || !this.snapshot.device) return false;
    if (!Capacitor.isNativePlatform()) return true;

    if (!shouldRunKeepAlivePing(this.streamActive, this.lastWriteAtMs, Date.now())) {
      return true;
    }

    const deviceId = this.snapshot.device.deviceId;

    if (!this.rssiUnsupported) {
      try {
        const rssi = await BleClient.readRssi(deviceId);
        this.keepAliveFailures = 0;
        this.updateSnapshot({
          rssi,
          keepAliveCount: this.snapshot.keepAliveCount + 1,
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not supported|unimplemented/i.test(msg)) {
          this.rssiUnsupported = true;
        } else {
          this.keepAliveFailures += 1;
          if (this.keepAliveFailures >= 2 && !this.manualDisconnect) {
            this.handleUnexpectedDisconnect();
            return false;
          }
          return false;
        }
      }
    }

    try {
      const connected = await BleClient.getConnectedDevices(ALL_KNOWN_SERVICE_UUIDS);
      const alive = connected.some((d) => d.deviceId === deviceId);
      if (!alive && !this.manualDisconnect) {
        this.handleUnexpectedDisconnect();
        return false;
      }
      this.snapshot.keepAliveCount += 1;
      return true;
    } catch {
      return true;
    }
  }

  private handleUnexpectedDisconnect(): void {
    this.stopKeepAlive();
    this.activeEndpoint = null;
    this.highPriorityActive = false;
    this.queue.clear();
    this.transition.cancel();

    if (this.manualDisconnect || !this.savedTarget) {
      this.updateSnapshot({
        status: 'disconnected',
        device: null,
        rssi: null,
        reconnectAttempt: 0,
      });
      return;
    }

    this.scheduleSilentReconnect(0);
  }

  setHighPriorityLink(high: boolean): void {
    if (!Capacitor.isNativePlatform() || isNativeLedAvailable()) return;
    if (this.snapshot.status !== 'connected' || !this.snapshot.device) return;
    if (this.highPriorityActive === high) return;
    this.highPriorityActive = high;
    const priority = high
      ? ConnectionPriority.CONNECTION_PRIORITY_HIGH
      : ConnectionPriority.CONNECTION_PRIORITY_BALANCED;
    void BleClient.requestConnectionPriority(this.snapshot.device.deviceId, priority).catch(
      () => {},
    );
  }

  async startScan(durationMs = 8000): Promise<void> {
    await this.stopScan();

    if (isNativeLedAvailable()) {
      this.nativeScanMap.clear();
      this.updateSnapshot({
        isScanning: true,
        scanCompleted: false,
        scanResults: [],
        lastError: null,
      });
      try {
        await NativeLed.startScan({ durationMs });
      } catch (err) {
        this.updateSnapshot({
          isScanning: false,
          scanCompleted: true,
          lastError:
            err instanceof Error ? err.message : 'Нет разрешения на поиск Bluetooth-устройств.',
        });
      }
      return;
    }

    if (!Capacitor.isNativePlatform()) {
      this.updateSnapshot({
        isScanning: true,
        scanCompleted: false,
        scanResults: [],
        lastError: null,
      });
      this.scanTimer = setTimeout(() => {
        this.scanTimer = null;
        this.updateSnapshot({
          isScanning: false,
          scanCompleted: true,
          scanResults: [...DEMO_DEVICES],
        });
      }, 340);
      return;
    }

    const ready = await this.ensureNativeReady(false);
    if (!ready) return;

    const foundMap = new Map<string, BleDeviceInfo>();
    this.updateSnapshot({
      isScanning: true,
      scanCompleted: false,
      scanResults: [],
      lastError: null,
      status: this.snapshot.status === 'connected' ? 'connected' : 'scanning',
    });

    try {
      await BleClient.requestLEScan({ allowDuplicates: false }, (result: ScanResult) => {
        const deviceId = result.device.deviceId;
        const name = (result.localName || result.device.name || '').trim();
        const uuids = (result.uuids ?? []).map(normalizeUuid);
        const detectedProtocol =
          detectProtocolFromServiceUuids(uuids) ?? detectProtocolFromName(name);
        const known = isLikelyLedDevice(name, uuids);

        const prev = foundMap.get(deviceId);
        const entry: BleDeviceInfo = {
          deviceId,
          name: name || prev?.name || `BLE ${deviceId.slice(-5)}`,
          rssi: result.rssi ?? prev?.rssi,
          detectedProtocol: detectedProtocol ?? prev?.detectedProtocol,
          isKnownLed: known || Boolean(prev?.isKnownLed),
          serviceUuids: uuids.length > 0 ? uuids : prev?.serviceUuids,
        };
        foundMap.set(deviceId, entry);

        const sorted = Array.from(foundMap.values()).sort((a, b) => {
          if (a.isKnownLed !== b.isKnownLed) return a.isKnownLed ? -1 : 1;
          return (b.rssi ?? -120) - (a.rssi ?? -120);
        });
        this.updateSnapshot({ scanResults: sorted });
      });

      this.scanTimer = setTimeout(() => {
        void this.stopScan();
      }, durationMs);
    } catch (err) {
      this.updateSnapshot({
        isScanning: false,
        scanCompleted: true,
        status: this.snapshot.device ? 'connected' : 'disconnected',
        lastError:
          err instanceof Error
            ? `Ошибка поиска BLE: ${err.message}`
            : 'Не удалось запустить поиск Bluetooth-устройств.',
      });
    }
  }

  async stopScan(): Promise<void> {
    if (this.scanTimer !== null) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    if (isNativeLedAvailable()) {
      await NativeLed.stopScan().catch(() => {});
      return;
    }
    if (Capacitor.isNativePlatform() && this.snapshot.isScanning) {
      try {
        await BleClient.stopLEScan();
      } catch {
        // ignore
      }
    }
    if (this.snapshot.isScanning) {
      this.updateSnapshot({
        isScanning: false,
        scanCompleted: true,
        status:
          this.snapshot.status === 'scanning'
            ? this.snapshot.isDemo
              ? 'demo'
              : 'disconnected'
            : this.snapshot.status,
      });
    }
  }

  async connect(device: BleDeviceInfo): Promise<boolean> {
    await this.stopScan();
    this.manualDisconnect = false;
    this.cancelReconnect();

    if (device.deviceId.startsWith('DEMO-') || !Capacitor.isNativePlatform()) {
      this.enableDemoMode(device);
      return true;
    }

    if (isNativeLedAvailable()) {
      try {
        this.savedTarget = {
          deviceId: device.deviceId,
          name: device.name,
          protocol: device.detectedProtocol ?? 'elk-bledom',
        };
        const res = await NativeLed.connect({
          deviceId: device.deviceId,
          deviceName: device.name,
          preferredProtocol: device.detectedProtocol,
          silent: false,
        });
        return Boolean(res.started);
      } catch (err) {
        this.updateSnapshot({
          status: 'disconnected',
          lastError: err instanceof Error ? err.message : 'Не удалось подключиться.',
        });
        return false;
      }
    }

    return this.connectNativeDevice(device, false);
  }

  private async connectNativeDevice(device: BleDeviceInfo, silent: boolean): Promise<boolean> {
    if (this.connectInFlight) return false;
    const ready = await this.ensureNativeReady(silent);
    if (!ready) return false;

    this.connectInFlight = true;
    if (!silent) {
      this.updateSnapshot({ status: 'connecting', lastError: null });
    }

    try {
      await BleClient.connect(
        device.deviceId,
        () => {
          this.handleUnexpectedDisconnect();
        },
        { timeout: silent ? 4500 : 9500 },
      );

      const services = await BleClient.getServices(device.deviceId);
      const preferred =
        this.protocolOverride !== 'auto'
          ? this.protocolOverride
          : (device.detectedProtocol ?? detectProtocolFromName(device.name));

      const endpoint = resolveGattEndpoint(services, preferred);
      if (!endpoint) {
        await BleClient.disconnect(device.deviceId).catch(() => {});
        this.updateSnapshot({
          status: 'disconnected',
          device: null,
          lastError: silent
            ? null
            : 'Устройство подключилось, но не найдена характеристика управления LED.',
        });
        return false;
      }

      this.activeEndpoint = endpoint;
      this.savedTarget = {
        deviceId: device.deviceId,
        name: device.name,
        protocol: endpoint.protocol,
      };
      this.manualDisconnect = false;
      this.cancelReconnect();

      const connectedDevice: BleDeviceInfo = {
        ...device,
        detectedProtocol: endpoint.protocol,
        isKnownLed: true,
      };

      const wasReconnecting = this.snapshot.status === 'reconnecting' || silent;

      let initialRssi = device.rssi ?? null;
      if (!this.streamActive) {
        try {
          initialRssi = await BleClient.readRssi(device.deviceId);
        } catch {
          // не критично
        }
      }

      // v1.9.1: ВСЕГДА CONNECTION_PRIORITY_HIGH (11.25–15 мс) для масляных морфов, драга и потоков!
      this.highPriorityActive = true;
      void BleClient.requestConnectionPriority(
        device.deviceId,
        ConnectionPriority.CONNECTION_PRIORITY_HIGH,
      ).catch(() => {});

      this.consecutiveWriteErrors = 0;
      this.musicDeadband.reset();
      this.streamDeadband.reset();

      const nextRecoveries =
        this.snapshot.status === 'reconnecting'
          ? this.snapshot.recoveriesCount + 1
          : this.snapshot.recoveriesCount;

      this.updateSnapshot({
        status: 'connected',
        device: connectedDevice,
        protocol: this.protocolOverride === 'auto' ? endpoint.protocol : this.protocolOverride,
        transportKind: 'capacitor',
        isDemo: false,
        lastError: null,
        rssi: initialRssi,
        reconnectAttempt: 0,
        recoveriesCount: nextRecoveries,
      });

      this.startKeepAlive();

      if (wasReconnecting && nextRecoveries > 0) {
        if (!this.chipModeActive) {
          const powerBytes = buildPowerPacket(this.getEffectiveProtocol(), true);
          this.queue.flush({
            command: 'power',
            bytes: powerBytes,
            protocol: this.getEffectiveProtocol(),
            isFinal: false,
          });
          // v1.9.1: НЕ перезаписываем статическим цветом, если активна Динамика, Музыка или Без BT (чип)!
          if (!this.streamActive) {
            this.enqueueCalibratedColor(this.lastSentUiColor, this.lastSentBrightness, true);
          }
        }
        for (const listener of this.reconnectedListeners) {
          try {
            listener();
          } catch {
            // ignore
          }
        }
      }
      return true;
    } catch (err) {
      if (!silent) {
        this.updateSnapshot({
          status: 'disconnected',
          device: null,
          lastError:
            err instanceof Error
              ? `Не удалось подключиться: ${err.message}`
              : 'Не удалось подключиться к устройству.',
        });
      }
      return false;
    } finally {
      this.connectInFlight = false;
    }
  }

  async connectWebBluetooth(): Promise<boolean> {
    if (!hasWebBluetooth()) {
      this.updateSnapshot({
        lastError:
          'Web Bluetooth не поддерживается в этом браузере. Используйте Android APK или Демо.',
      });
      return false;
    }

    try {
      this.manualDisconnect = false;
      this.updateSnapshot({ status: 'connecting', lastError: null });
      const nav = navigator as Navigator & {
        bluetooth: {
          requestDevice: (opts: {
            acceptAllDevices: boolean;
            optionalServices: string[];
          }) => Promise<WebBluetoothLikeDevice>;
        };
      };

      const rawDevice = await nav.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: ALL_KNOWN_SERVICE_UUIDS,
      });

      const server = await rawDevice.gatt?.connect();
      if (!server) throw new Error('GATT-сервер недоступен');

      const rawServices = await server.getPrimaryServices();
      const mappedServices = [];
      const charMap = new Map<string, WebBluetoothCharRef>();

      for (const svc of rawServices) {
        const chars = await svc.getCharacteristics();
        for (const ch of chars) {
          charMap.set(`${normalizeUuid(svc.uuid)}:${normalizeUuid(ch.uuid)}`, ch);
        }
        mappedServices.push({
          uuid: svc.uuid,
          characteristics: chars.map((c) => ({
            uuid: c.uuid,
            properties: {
              write: Boolean(c.properties.write),
              writeWithoutResponse: Boolean(c.properties.writeWithoutResponse),
            },
          })),
        });
      }

      const preferred =
        this.protocolOverride !== 'auto'
          ? this.protocolOverride
          : detectProtocolFromName(rawDevice.name);

      const endpoint = resolveGattEndpoint(mappedServices, preferred);
      if (!endpoint) {
        rawDevice.gatt?.disconnect();
        throw new Error('Не найдена характеристика записи RGB-ленты');
      }

      const charRef = charMap.get(`${endpoint.serviceUuid}:${endpoint.characteristicUuid}`) ?? null;
      if (!charRef) throw new Error('Характеристика записи недоступна');

      this.activeEndpoint = endpoint;
      this.webCharRef = charRef;
      this.webDeviceRef = rawDevice;

      rawDevice.addEventListener?.('gattserverdisconnected', () => {
        this.activeEndpoint = null;
        this.webCharRef = null;
        this.webDeviceRef = null;
        this.queue.clear();
        this.transition.cancel();
        this.updateSnapshot({
          status: 'disconnected',
          device: null,
          rssi: null,
          lastError: 'Лента отключена.',
        });
      });

      const info: BleDeviceInfo = {
        deviceId: rawDevice.id,
        name: rawDevice.name || 'Bluetooth LED',
        detectedProtocol: endpoint.protocol,
        isKnownLed: true,
      };

      this.updateSnapshot({
        status: 'connected',
        device: info,
        protocol: this.protocolOverride === 'auto' ? endpoint.protocol : this.protocolOverride,
        transportKind: 'web-bluetooth',
        isDemo: false,
        lastError: null,
        rssi: null,
        reconnectAttempt: 0,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancelled = /cancel|abort|user/i.test(msg);
      this.updateSnapshot({
        status: this.snapshot.isDemo ? 'demo' : 'disconnected',
        lastError: isCancelled ? null : `Web Bluetooth: ${msg}`,
      });
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.cancelReconnect();
    this.stopKeepAlive();
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.queue.clear();

    if (isNativeLedAvailable()) {
      await NativeLed.disconnect().catch(() => {});
      return;
    }

    const deviceId = this.snapshot.device?.deviceId;
    if (this.snapshot.transportKind === 'capacitor' && deviceId && Capacitor.isNativePlatform()) {
      try {
        await BleClient.disconnect(deviceId);
      } catch {
        // ignore
      }
    }

    if (this.webDeviceRef?.gatt?.connected) {
      this.webDeviceRef.gatt.disconnect();
    }

    this.activeEndpoint = null;
    this.webCharRef = null;
    this.webDeviceRef = null;
    this.highPriorityActive = false;

    this.updateSnapshot({
      status: 'disconnected',
      device: null,
      isDemo: false,
      lastError: null,
      rssi: null,
      reconnectAttempt: 0,
    });
  }

  // ==================== КОМАНДЫ УПРАВЛЕНИЯ ====================

  private enqueueCalibratedColor(
    rgb: RgbColor,
    brightnessPct: number,
    final: boolean,
    forceAlsoBrightness = false,
  ): void {
    this.chipModeActive = false;
    const safeBr = clampPercent(brightnessPct, 1, 100);
    const pwmFloat = calibrateAtomicStreamFloat(rgb, this.calibration, safeBr);
    this.pwmTransition.trackLivePwm(pwmFloat);
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendColor({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: safeBr,
      }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    // По умолчанию (v1.8.5): точный 1-пакетный ШИМ ('software', BR=100%) с физической компенсацией порога G/B!
    const useHardwarePrecomp =
      protocol === 'elk-bledom' && this.calibration.staticDimming === 'hardware';

    if (!useHardwarePrecomp) {
      if (protocol === 'elk-bledom') {
        this.armElkFullScaleForAtomicStream();
      }
      const atomicRgb = calibrateAtomicStreamBytes(rgb, this.calibration, safeBr);
      this.atomicDeadband.shouldSend(atomicRgb, 1, true);
      const bytes = buildAtomicRgbPacket(protocol, atomicRgb, this.channelOrder);
      const payload: QueuedCommand = { command: 'color', bytes, protocol, isFinal: final };
      if (final) this.queue.flush(payload);
      else this.queue.enqueue(payload);
      return;
    }

    // Опциональный аппаратный регистр ELK-BLEDOM с предкомпенсацией порога G/B и адаптивным BR_min
    const wasFullScale = this.elkHardwareFullScaleArmed;
    this.disarmElkFullScale();
    const { sentRgb, hardwareBrightness } = computeHardwarePrecompensatedCommand(
      rgb,
      this.calibration,
      safeBr,
    );
    const colorBytes = buildColorPacket(protocol, sentRgb, hardwareBrightness, this.channelOrder);
    const colorPayload: QueuedCommand = {
      command: 'color',
      bytes: colorBytes,
      protocol,
      isFinal: final,
    };
    const brBytes = buildBrightnessPacket(protocol, sentRgb, hardwareBrightness, this.channelOrder);
    const brPayload: QueuedCommand = {
      command: 'brightness',
      bytes: brBytes,
      protocol,
      isFinal: final,
    };

    if (wasFullScale || forceAlsoBrightness || hardwareBrightness !== safeBr || final) {
      this.queue.flushPair(colorPayload, brPayload);
    } else {
      this.queue.enqueue(colorPayload);
    }
  }

  private enqueueCalibratedBrightness(rgb: RgbColor, brightnessPct: number, final: boolean): void {
    if (this.chipModeActive) {
      this.updateChipSpectrumBrightness(clampPercent(brightnessPct, 1, 100));
      return;
    }
    const safeBr = clampPercent(brightnessPct, 0, 100);
    const pwmFloat = calibrateAtomicStreamFloat(rgb, this.calibration, safeBr);
    this.pwmTransition.trackLivePwm(pwmFloat);
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendBrightness({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: safeBr,
      }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    const useHardwarePrecomp =
      protocol === 'elk-bledom' && this.calibration.staticDimming === 'hardware';

    if (!useHardwarePrecomp) {
      if (protocol === 'elk-bledom') {
        this.armElkFullScaleForAtomicStream();
      }
      const atomicRgb = calibrateAtomicStreamBytes(rgb, this.calibration, safeBr);
      this.atomicDeadband.shouldSend(atomicRgb, 1, true);
      const bytes = buildAtomicRgbPacket(protocol, atomicRgb, this.channelOrder);
      const payload: QueuedCommand = { command: 'color', bytes, protocol, isFinal: final };
      if (final) this.queue.flush(payload);
      else this.queue.enqueue(payload);
      return;
    }

    const hwTarget = clampPercent(safeBr, 1, 100);
    this.disarmElkFullScale();
    const { sentRgb, hardwareBrightness } = computeHardwarePrecompensatedCommand(
      rgb,
      this.calibration,
      hwTarget,
    );
    const colorBytes = buildColorPacket(protocol, sentRgb, hardwareBrightness, this.channelOrder);
    const brBytes = buildBrightnessPacket(protocol, sentRgb, hardwareBrightness, this.channelOrder);
    const colorPayload: QueuedCommand = {
      command: 'color',
      bytes: colorBytes,
      protocol,
      isFinal: false,
    };
    const brPayload: QueuedCommand = {
      command: 'brightness',
      bytes: brBytes,
      protocol,
      isFinal: final,
    };
    this.queue.flushPair(colorPayload, brPayload);
  }

  sendPower(on: boolean): void {
    this.transition.cancel();
    this.pwmTransition.cancel();
    if (!on) {
      this.pwmTransition.snapPwm({ r: 0, g: 0, b: 0 });
    }
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendPower({ on }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    const bytes = buildPowerPacket(protocol, on);
    this.queue.flush({ command: 'power', bytes, protocol, isFinal: true });
  }

  sendPowerSmooth(on: boolean, color: RgbColor, targetBrightness: number): void {
    const protocol = this.getEffectiveProtocol();
    const duration = getTransitionDurationMs(this.transitionSpeed, on ? 'power-on' : 'power-off');
    this.resetDragFilter();

    // В подрежиме «Без BT (чип)» не шлём RGB fade (иначе чип выйдет из аппаратного режима!)
    if (this.chipModeActive) {
      this.sendPower(on);
      return;
    }

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      this.transition.cancel();
      this.pwmTransition.cancel();
      this.transition.trackLiveOutput(color, on ? targetBrightness : 0);
      this.pwmTransition.trackLivePwm(
        on
          ? calibrateAtomicStreamFloat(color, this.calibration, targetBrightness)
          : { r: 0, g: 0, b: 0 },
      );
      void NativeLed.morphPower({
        on,
        r: color.r,
        g: color.g,
        b: color.b,
        brightness: clampPercent(targetBrightness, 1, 100),
        durationMs: duration,
      }).catch(() => {});
      return;
    }

    if (duration <= 0) {
      this.sendPower(on);
      return;
    }

    if (!on) {
      this.transition.cancel();
      this.atomicDeadband.reset();
      this.armElkFullScaleForAtomicStream();
      this.pwmTransition.morphToPwm({ r: 0, g: 0, b: 0 }, duration, {
        onFrame: ({ pwmFloat }) => {
          this.sendRawPwmFrame(pwmFloat, 1, false);
        },
        onComplete: () => {
          this.transition.snap(color, 0);
          this.disarmElkFullScale();
          this.sendPower(false);
        },
      });
      return;
    }

    const powerBytes = buildPowerPacket(protocol, true);
    this.queue.flush({ command: 'power', bytes: powerBytes, protocol, isFinal: false });
    this.armElkFullScaleForAtomicStream();
    this.atomicDeadband.reset();
    this.transition.snap(color, 0);
    this.pwmTransition.snapPwm({ r: 0, g: 0, b: 0 });
    const targetPwm = calibrateAtomicStreamFloat(color, this.calibration, targetBrightness);
    this.pwmTransition.morphToPwm(targetPwm, duration, {
      onFrame: ({ pwmFloat, isFinal }) => {
        if (isFinal) {
          this.transition.snap(color, targetBrightness);
          this.enqueueCalibratedColor(color, targetBrightness, true, protocol === 'elk-bledom');
          return;
        }
        this.sendRawPwmFrame(pwmFloat, 1, false);
      },
    });
  }

  sendColorSmooth(rgb: RgbColor, brightnessPct: number, alsoUpdateBrightness = false): void {
    this.chipModeActive = false;
    const safeBr = clampPercent(brightnessPct, 1, 100);
    const prevUi = this.transition.getCurrentFloatState();
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = safeBr;
    this.resetDragFilter();
    const duration = getTransitionDurationMs(this.transitionSpeed, 'color');

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      this.transition.cancel();
      this.pwmTransition.cancel();
      this.transition.trackLiveOutput(rgb, safeBr);
      this.pwmTransition.trackLivePwm(calibrateAtomicStreamFloat(rgb, this.calibration, safeBr));
      void NativeLed.morphColor({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: safeBr,
        durationMs: duration,
        alsoUpdateBrightness,
      }).catch(() => {});
      return;
    }

    const protocol = this.getEffectiveProtocol();
    const startPwm = this.pwmTransition.getCurrentPwmFloat();
    const targetPwm = calibrateAtomicStreamFloat(rgb, this.calibration, safeBr);
    const ctrlPwm = computePwmBezierControl(
      startPwm,
      targetPwm,
      prevUi.colorFloat,
      rgb,
      prevUi.brightnessFloat,
      safeBr,
      this.calibration,
    );

    if (duration > 0) {
      this.atomicDeadband.reset();
      this.armElkFullScaleForAtomicStream();
    }

    this.transition.cancel();
    this.pwmTransition.morphToPwm(
      targetPwm,
      duration,
      {
        onFrame: ({ pwmFloat, isFinal }) => {
          if (isFinal) {
            this.transition.snap(rgb, safeBr);
            this.enqueueCalibratedColor(
              rgb,
              safeBr,
              true,
              alsoUpdateBrightness || (duration > 0 && protocol === 'elk-bledom'),
            );
            return;
          }
          this.sendRawPwmFrame(pwmFloat, 1, false);
        },
      },
      ctrlPwm,
    );
  }

  /** Плавная 50 Гц PWM-space смена яркости кнопками − / + / 15-50-100% (0 скачков 0 -> 8/9!) */
  sendBrightnessSmooth(rgb: RgbColor, targetBrightnessPct: number): void {
    const safeBr = clampPercent(targetBrightnessPct, 1, 100);
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = safeBr;
    this.resetDragFilter();

    if (this.chipModeActive) {
      this.updateChipSpectrumBrightness(safeBr);
      return;
    }

    const duration = getTransitionDurationMs(this.transitionSpeed, 'brightness');

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      this.transition.cancel();
      this.pwmTransition.cancel();
      this.transition.trackLiveOutput(rgb, safeBr);
      this.pwmTransition.trackLivePwm(calibrateAtomicStreamFloat(rgb, this.calibration, safeBr));
      void NativeLed.morphColor({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: safeBr,
        durationMs: duration,
        alsoUpdateBrightness: true,
      }).catch(() => {});
      return;
    }

    if (duration <= 0) {
      this.sendBrightness(rgb, safeBr, true);
      return;
    }

    this.transition.cancel();
    this.atomicDeadband.reset();
    this.armElkFullScaleForAtomicStream();
    const targetPwm = calibrateAtomicStreamFloat(rgb, this.calibration, safeBr);
    this.pwmTransition.morphToPwm(targetPwm, duration, {
      onFrame: ({ pwmFloat, isFinal }) => {
        if (isFinal) {
          this.transition.snap(rgb, safeBr);
          this.enqueueCalibratedBrightness(rgb, safeBr, true);
          return;
        }
        this.sendRawPwmFrame(pwmFloat, 1, false);
      },
    });
  }

  private resetDragFilter(): void {
    this.dragEmaPwm = null;
    this.dragLastAtMs = 0;
  }

  /**
   * Лёгкий экспоненциальный фильтр (~26 мс) в откалиброванном PWM-пространстве для живого драга:
   * сохраняет мгновенную отзывчивость и сглаживает переход границы чистого красного без щелчка!
   */
  sendDragSmooth(rgb: RgbColor, brightnessPct: number): void {
    this.chipModeActive = false;
    const safeBr = clampPercent(brightnessPct, 1, 100);
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = safeBr;
    this.transition.cancel();
    this.pwmTransition.cancel();

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      this.transition.trackLiveOutput(rgb, safeBr);
      this.pwmTransition.trackLivePwm(calibrateAtomicStreamFloat(rgb, this.calibration, safeBr));
      void NativeLed.sendDragFrame({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: safeBr,
      }).catch(() => {});
      return;
    }

    const targetPwm = calibrateAtomicStreamFloat(rgb, this.calibration, safeBr);
    const now = Date.now();
    if (!this.dragEmaPwm || now - this.dragLastAtMs > 180) {
      this.dragEmaPwm = this.pwmTransition.getCurrentPwmFloat();
      this.dragLastAtMs = now;
    }
    const dt = Math.max(8, Math.min(120, now - this.dragLastAtMs || 16));
    this.dragLastAtMs = now;
    const alpha = 1 - Math.exp(-dt / DRAG_EMA_TAU_MS);

    this.dragEmaPwm = {
      r: this.dragEmaPwm.r + (targetPwm.r - this.dragEmaPwm.r) * alpha,
      g: this.dragEmaPwm.g + (targetPwm.g - this.dragEmaPwm.g) * alpha,
      b: this.dragEmaPwm.b + (targetPwm.b - this.dragEmaPwm.b) * alpha,
    };

    this.transition.trackLiveOutput(rgb, safeBr);
    this.armElkFullScaleForAtomicStream();
    this.sendRawPwmFrame(this.dragEmaPwm, 1, false);
  }

  sendColor(
    rgb: RgbColor,
    brightnessPct: number,
    final: boolean,
    alsoSendBrightness = false,
  ): void {
    this.chipModeActive = false;
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = clampPercent(brightnessPct, 1, 100);
    if (final) this.resetDragFilter();
    this.transition.snap(rgb, brightnessPct);
    this.pwmTransition.cancel();
    this.enqueueCalibratedColor(rgb, brightnessPct, final, alsoSendBrightness);
  }

  sendBrightness(rgb: RgbColor, brightnessPct: number, final: boolean): void {
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = clampPercent(brightnessPct, 1, 100);
    if (final) this.resetDragFilter();
    if (this.chipModeActive) {
      this.updateChipSpectrumBrightness(this.lastSentBrightness);
      return;
    }
    this.transition.snap(rgb, brightnessPct);
    this.pwmTransition.cancel();
    this.enqueueCalibratedBrightness(rgb, brightnessPct, final);
  }

  sendMode(mode: StripMode, speedPct: number, rgb: RgbColor, brightnessPct: number): void {
    this.chipModeActive = false;
    this.transition.cancel();
    this.pwmTransition.cancel();
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendHardwareMode({
        mode,
        speed: speedPct,
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        brightness: brightnessPct,
      }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    const calibrated = calibrateRgbForLed(rgb, this.calibration);
    const bytes = buildModePacket(
      protocol,
      mode,
      speedPct,
      calibrated,
      brightnessPct,
      this.channelOrder,
    );
    this.queue.flush({ command: 'mode', bytes, protocol, isFinal: true });
  }

  sendSpeed(mode: StripMode, speedPct: number, final: boolean): void {
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendHardwareSpeed({ mode, speed: speedPct }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    const bytes = buildSpeedPacket(protocol, mode, speedPct);
    if (!bytes) return;
    const payload: QueuedCommand = { command: 'speed', bytes, protocol, isFinal: final };
    if (final) {
      this.queue.flush(payload);
    } else {
      this.queue.enqueue(payload);
    }
  }

  /**
   * Запускает автономный аппаратный перелив «Без BT (чип)» внутри микроконтроллера ленты (v1.9.1):
   * — Шлёт строго последовательно Brightness -> Speed -> Mode (ELK-BLEDOM: 7E 00 01 -> 7E 00 02 -> 7E 00 03 87/88/8C);
   * — Включает chipModeActive: блокирует любые RGB-стрим пакеты, чтобы не сбить чип-режим!
   */
  sendChipSpectrumMode(
    chipStyle: ChipSpectrumStyle,
    speedPct: number,
    brightnessPct: number,
  ): void {
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.chipModeActive = true;
    this.disarmElkFullScale();
    const safeSpeed = clampPercent(speedPct, 1, 100);
    const safeBr = clampPercent(brightnessPct, 1, 100);

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendChipSpectrum({
        chipStyle,
        speed: safeSpeed,
        brightness: safeBr,
      }).catch(() => {});
      return;
    }

    const protocol = this.getEffectiveProtocol();
    if (protocol === 'elk-bledom') {
      const brBytes = buildBrightnessPacket(
        protocol,
        { r: 255, g: 255, b: 255 },
        safeBr,
        this.channelOrder,
      );
      const speedBytes = buildChipSpectrumSpeedPacket(protocol, chipStyle, safeSpeed);
      const modeBytes = buildChipSpectrumModePacket(protocol, chipStyle, safeSpeed);
      this.queue.flushSequence(
        [
          { command: 'brightness', bytes: brBytes, protocol, isFinal: false },
          { command: 'speed', bytes: speedBytes, protocol, isFinal: false },
          { command: 'mode', bytes: modeBytes, protocol, isFinal: true },
        ],
        true,
      );
      return;
    }

    const modeBytes = buildChipSpectrumModePacket(protocol, chipStyle, safeSpeed);
    this.queue.clearStream();
    this.queue.flush({ command: 'mode', bytes: modeBytes, protocol, isFinal: true });
  }

  updateChipSpectrumSpeed(chipStyle: ChipSpectrumStyle, speedPct: number, final = false): void {
    if (!this.chipModeActive) return;
    const safeSpeed = clampPercent(speedPct, 1, 100);
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.updateChipSpeed({ chipStyle, speed: safeSpeed }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    const bytes = buildChipSpectrumSpeedPacket(protocol, chipStyle, safeSpeed);
    const payload: QueuedCommand = { command: 'speed', bytes, protocol, isFinal: final };
    if (final) this.queue.flush(payload);
    else this.queue.enqueue(payload);
  }

  updateChipSpectrumBrightness(brightnessPct: number, final = false): void {
    if (!this.chipModeActive) return;
    const safeBr = clampPercent(brightnessPct, 1, 100);
    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.updateChipBrightness({ brightness: safeBr }).catch(() => {});
      return;
    }
    const protocol = this.getEffectiveProtocol();
    if (protocol !== 'elk-bledom') return;
    const bytes = buildBrightnessPacket(
      protocol,
      { r: 255, g: 255, b: 255 },
      safeBr,
      this.channelOrder,
    );
    const payload: QueuedCommand = { command: 'brightness', bytes, protocol, isFinal: final };
    if (final) this.queue.flush(payload);
    else this.queue.enqueue(payload);
  }

  resetStreamDeadband(): void {
    this.streamDeadband.reset();
    this.atomicDeadband.reset();
  }

  /**
   * Прямая отправка откалиброванного PWM-вектора (0..255 float) без повторной калибровки (v1.9.1):
   * 0 скачков 0 -> 8/9 на границе зажигания, 100% соблюдение chipModeActive.
   */
  sendRawPwmFrame(pwmFloat: FloatRgb, deadbandThreshold = 1, force = false): 'sent' | 'deadband' {
    if (this.chipModeActive) return 'deadband';
    this.pwmTransition.trackLivePwm(pwmFloat);
    const finalBytes: RgbColor = {
      r: clampByte(pwmFloat.r),
      g: clampByte(pwmFloat.g),
      b: clampByte(pwmFloat.b),
    };
    if (!this.atomicDeadband.shouldSend(finalBytes, deadbandThreshold, force)) {
      return 'deadband';
    }
    const protocol = this.getEffectiveProtocol();
    const bytes = buildAtomicRgbPacket(protocol, finalBytes, this.channelOrder);
    const payload: QueuedCommand = { command: 'color', bytes, protocol, isFinal: force };
    if (force) {
      this.queue.flush(payload);
    } else {
      this.queue.enqueue(payload);
    }
    return 'sent';
  }

  /**
   * Атомарный 1-пакетный кадр для «жидкой» плавности (Динамика, переходы, Музыка):
   * — Дробный расчёт `RGB × brightness` через `calibrateAtomicStreamFloat`;
   * — Ровно 1 RGB-пакет за кадр на всех протоколах (ELK-BLEDOM, Triones, Zengge);
   * — `deadbandThreshold = 1` для Динамики/переходов (пропуск только 100% идентичных байт!).
   */
  enqueueAtomicFloatFrame(
    rgbFloat: FloatRgb,
    brightnessPct: number,
    deadbandThreshold = 1,
    force = false,
  ): 'sent' | 'deadband' {
    if (this.chipModeActive) return 'deadband';
    const pwmFloat = calibrateAtomicStreamFloat(rgbFloat, this.calibration, brightnessPct);
    this.pwmTransition.trackLivePwm(pwmFloat);
    const finalBytes = calibrateAtomicStreamBytes(rgbFloat, this.calibration, brightnessPct);
    if (!this.atomicDeadband.shouldSend(finalBytes, deadbandThreshold, force)) {
      return 'deadband';
    }

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.sendAtomicRgb({
        r: clampByte(rgbFloat.r),
        g: clampByte(rgbFloat.g),
        b: clampByte(rgbFloat.b),
        brightness: Math.max(0, Math.min(100, Math.round(brightnessPct))),
        isFinal: force,
      }).catch(() => {});
      return 'sent';
    }

    const protocol = this.getEffectiveProtocol();
    const bytes = buildAtomicRgbPacket(protocol, finalBytes, this.channelOrder);
    const payload: QueuedCommand = { command: 'color', bytes, protocol, isFinal: force };
    if (force) {
      this.queue.flush(payload);
    } else {
      this.queue.enqueue(payload);
    }
    return 'sent';
  }

  sendStreamFrame(rgb: FloatRgb, brightnessPct: number, force = false): 'sent' | 'deadband' {
    if (this.chipModeActive) return 'deadband';
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.transition.trackLiveOutput(rgb, brightnessPct);
    if (!isNativeLedAvailable()) {
      this.armElkFullScaleForAtomicStream();
    }
    this.lastSentUiColor = {
      r: clampByte(rgb.r),
      g: clampByte(rgb.g),
      b: clampByte(rgb.b),
    };
    this.lastSentBrightness = clampPercent(brightnessPct, 0, 100);
    return this.enqueueAtomicFloatFrame(rgb, brightnessPct, 1, force);
  }

  /** Имитация выключения Bluetooth / отключения ленты без остановки фазы Динамики (для тестов v1.9.1) */
  simulateDisconnect(): void {
    this.queue.clear();
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.updateSnapshot({ status: 'disconnected', reconnectAttempt: 0 });
  }

  /** Имитация обратного включения Bluetooth и переподключения (для тестов v1.9.1) */
  simulateReconnect(restoreDemo = true): void {
    this.atomicDeadband.reset();
    this.updateSnapshot({
      status: restoreDemo ? 'demo' : 'connected',
      reconnectAttempt: 0,
      recoveriesCount: this.snapshot.recoveriesCount + 1,
    });
    if (!this.chipModeActive) {
      const powerBytes = buildPowerPacket(this.getEffectiveProtocol(), true);
      this.queue.flush({
        command: 'power',
        bytes: powerBytes,
        protocol: this.getEffectiveProtocol(),
        isFinal: false,
      });
      if (!this.streamActive) {
        this.enqueueCalibratedColor(this.lastSentUiColor, this.lastSentBrightness, true);
      }
    }
    for (const listener of this.reconnectedListeners) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
  }

  /** Имитация обрыва и восстановления BLE-связи для автотестов устойчивости Динамики (v1.9.0 / v1.9.1) */
  simulateDisconnectAndReconnect(): void {
    const prevStatus = this.snapshot.status;
    this.queue.clear();
    this.transition.cancel();
    this.pwmTransition.cancel();
    this.updateSnapshot({ status: 'reconnecting', reconnectAttempt: 1 });
    this.simulateReconnect(prevStatus === 'demo');
  }

  resetMusicDeadband(): void {
    this.musicDeadband.reset();
    this.atomicDeadband.reset();
  }

  /**
   * Железобетонная мгновенная смена цвета RGB-круга прямо во время Музыки (v1.6.0 / v1.7.0):
   * — Обходит ColorTransitionEngine;
   * — Идёт в ПРИОРИТЕТНЫЙ слот очереди (`queue.flush`), поэтому кадры музыки никогда не затрут цвет;
   * — На Android мгновенно обновляет Java-движок + шлёт приоритетный пакет в BluetoothGatt.
   */
  sendMusicColorImmediate(rgb: RgbColor, brightnessPct: number, forcePulse = false): void {
    this.transition.cancel();
    this.transition.snap(rgb, brightnessPct);
    this.lastSentUiColor = { ...rgb };
    this.lastSentBrightness = clampPercent(brightnessPct, 1, 100);
    this.musicDeadband.reset();
    this.atomicDeadband.reset();

    if (isNativeLedAvailable() && !this.snapshot.isDemo) {
      void NativeLed.setNativeMusicColorImmediate({
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        forcePulse,
      }).catch(() => {});
      return;
    }

    this.armElkFullScaleForAtomicStream();
    const protocol = this.getEffectiveProtocol();
    const finalBytes = calibrateAtomicStreamBytes(rgb, this.calibration, brightnessPct);
    this.atomicDeadband.shouldSend(finalBytes, 1, true);
    const bytes = buildAtomicRgbPacket(protocol, finalBytes, this.channelOrder);
    this.queue.flush({ command: 'color', bytes, protocol, isFinal: true });
  }

  /**
   * Атомарный кадр музыкального режима (один RGB-пакет с предмасштабированной яркостью):
   * — `isDecaying = true` (бархатный спад после бита) -> порог `1` байт (0 ступенек!);
   * — `isBeat = true` -> форсированная отправка без deadband;
   * — В спокойном шуме -> порог `2` байта для защиты контроллера.
   */
  sendMusicAtomicFrame(
    rgbFloat: FloatRgb,
    brightnessPct: number,
    options: { isBeat?: boolean; isDecaying?: boolean } = {},
  ): 'sent' | 'deadband' {
    this.transition.cancel();
    this.transition.trackLiveOutput(rgbFloat, brightnessPct);
    if (!isNativeLedAvailable()) {
      this.armElkFullScaleForAtomicStream();
    }
    const threshold = options.isBeat ? 1 : options.isDecaying ? 1 : 2;
    return this.enqueueAtomicFloatFrame(
      rgbFloat,
      brightnessPct,
      threshold,
      Boolean(options.isBeat),
    );
  }

  sendMusicBrightness(rgb: RgbColor, brightnessPct: number): 'sent' | 'deadband' {
    return this.sendMusicAtomicFrame(rgb, brightnessPct, { isDecaying: true });
  }

  sendMusicColorAndBrightness(
    rgb: RgbColor,
    brightnessPct: number,
    preferColor: boolean,
  ): 'sent' | 'deadband' {
    return this.sendMusicAtomicFrame(rgb, brightnessPct, {
      isBeat: preferColor,
      isDecaying: true,
    });
  }

  private async executePacket(cmd: QueuedCommand): Promise<void> {
    const { status, transportKind, device } = this.snapshot;
    if (status !== 'connected' && status !== 'demo') return;
    // Железный барьер: пока активен «Без BT (чип)», ни один устаревший RGB-пакет не может выбить аппаратный режим!
    if (this.chipModeActive && cmd.command === 'color') return;

    this.lastWriteAtMs = Date.now();

    if (transportKind === 'capacitor' && device && this.activeEndpoint && !isNativeLedAvailable()) {
      try {
        const data = numbersToDataView(cmd.bytes);
        if (this.activeEndpoint.writeWithoutResponse) {
          await BleClient.writeWithoutResponse(
            device.deviceId,
            this.activeEndpoint.serviceUuid,
            this.activeEndpoint.characteristicUuid,
            data,
          );
        } else {
          await BleClient.write(
            device.deviceId,
            this.activeEndpoint.serviceUuid,
            this.activeEndpoint.characteristicUuid,
            data,
          );
        }
        this.consecutiveWriteErrors = 0;
      } catch (err) {
        this.consecutiveWriteErrors += 1;
        this.updateSnapshot({
          lastError:
            err instanceof Error ? `Ошибка отправки команды: ${err.message}` : 'Сбой записи BLE',
        });
        if (this.consecutiveWriteErrors >= MAX_CONSECUTIVE_WRITE_FAILS && !this.manualDisconnect) {
          this.consecutiveWriteErrors = 0;
          this.handleUnexpectedDisconnect();
        }
        return;
      }
    } else if (transportKind === 'web-bluetooth' && this.webCharRef) {
      try {
        const buffer = new Uint8Array(cmd.bytes);
        if (
          this.webCharRef.properties.writeWithoutResponse &&
          this.webCharRef.writeValueWithoutResponse
        ) {
          await this.webCharRef.writeValueWithoutResponse(buffer);
        } else if (this.webCharRef.writeValue) {
          await this.webCharRef.writeValue(buffer);
        }
      } catch (err) {
        this.updateSnapshot({
          lastError:
            err instanceof Error ? `Ошибка Web Bluetooth: ${err.message}` : 'Сбой отправки команды',
        });
        return;
      }
    }

    const log: BlePacketLog = {
      id: this.nextPacketId++,
      timestamp: Date.now(),
      protocol: cmd.protocol,
      command: cmd.command,
      bytes: cmd.bytes,
      hex: bytesToHex(cmd.bytes),
      isFinal: cmd.isFinal,
    };

    const nextHistory = [...this.snapshot.packetHistory, log];
    if (nextHistory.length > PACKET_HISTORY_LIMIT) {
      nextHistory.splice(0, nextHistory.length - PACKET_HISTORY_LIMIT);
    }

    this.snapshot.packetHistory = nextHistory;
    this.snapshot.lastPacket = log;
  }

  private updateSnapshot(patch: Partial<BleStateSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  getLastLogicalState(): { color: RgbColor; brightness: number } {
    return { color: this.lastSentUiColor, brightness: this.lastSentBrightness };
  }
}

export const bleManager = new BleManager();
