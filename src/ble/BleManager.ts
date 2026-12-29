import { Capacitor } from '@capacitor/core';
import { BleClient, numbersToDataView, type ScanResult } from '@capacitor-community/bluetooth-le';
import { BleDeadbandFilter } from './deadband';
import {
  ALL_KNOWN_SERVICE_UUIDS,
  buildBrightnessPacket,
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
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SavedDeviceRef,
  StripMode,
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

const PACKET_HISTORY_LIMIT = 60;
const THROTTLE_INTERVAL_MS = 55;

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
 * Изолированный BLE-движок управления RGB-лентами:
 * — Поддерживает Capacitor Bluetooth LE (Android/iOS), Web Bluetooth и Demo-симулятор;
 * — Автодетект протокола (ELK-BLEDOM / Triones / Zengge) по GATT UUID и имени;
 * — Троттлинг 50 мс + коалесцирование + гарантированная финальная отправка на pointerup.
 */
export class BleManager {
  private listeners = new Set<() => void>();
  private nativeInitialized = false;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private nextPacketId = 1;

  private activeEndpoint: ResolvedGattEndpoint | null = null;
  private webCharRef: WebBluetoothCharRef | null = null;
  private webDeviceRef: WebBluetoothLikeDevice | null = null;

  private protocolOverride: ProtocolSelection = 'auto';
  private channelOrder: ChannelOrder = 'RGB';

  private snapshot: BleStateSnapshot;
  private readonly queue: BleThrottleQueue<QueuedCommand>;
  private readonly musicDeadband = new BleDeadbandFilter(3.5, 5);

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
    };

    this.queue = new BleThrottleQueue<QueuedCommand>(
      (cmd) => this.executePacket(cmd),
      THROTTLE_INTERVAL_MS,
    );

    if (typeof window !== 'undefined') {
      window.__GRISARD_BLE__ = {
        getSnapshot: () => this.snapshot,
        getPacketHistory: () => this.snapshot.packetHistory,
        clearPacketHistory: () => {
          this.updateSnapshot({ packetHistory: [], lastPacket: null });
        },
      };
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): BleStateSnapshot => this.snapshot;

  setConfig(config: { protocolOverride?: ProtocolSelection; channelOrder?: ChannelOrder }): void {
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
  }

  getEffectiveProtocol(): ProtocolId {
    if (this.protocolOverride !== 'auto') return this.protocolOverride;
    return this.activeEndpoint?.protocol ?? this.snapshot.device?.detectedProtocol ?? 'elk-bledom';
  }

  /** Включает встроенный Demo-режим (удобен в браузере и для проверки интерфейса без ленты) */
  enableDemoMode(device?: BleDeviceInfo): void {
    void this.stopScan();
    this.queue.clear();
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
    });
  }

  private async ensureNativeReady(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    try {
      if (!this.nativeInitialized) {
        await BleClient.initialize({ androidNeverForLocation: true });
        this.nativeInitialized = true;
      }
      const enabled = await BleClient.isEnabled();
      if (!enabled) {
        this.updateSnapshot({
          lastError: 'Включите Bluetooth на телефоне, чтобы найти ленту.',
        });
        return false;
      }
      return true;
    } catch (err) {
      this.updateSnapshot({
        lastError:
          err instanceof Error
            ? `Нет доступа к Bluetooth: ${err.message}`
            : 'Не удалось инициализировать Bluetooth.',
      });
      return false;
    }
  }

  /** Тихое автоподключение к последней сохранённой ленте при запуске Android-приложения */
  async autoConnectLastDevice(saved: SavedDeviceRef | null): Promise<boolean> {
    if (!saved) return false;

    if (!Capacitor.isNativePlatform()) {
      // В браузере/демо синхронизируем демо-устройство, если совпадает
      const demoMatch = DEMO_DEVICES.find((d) => d.deviceId === saved.deviceId);
      if (demoMatch) {
        this.enableDemoMode(demoMatch);
        return true;
      }
      return false;
    }

    const ready = await this.ensureNativeReady();
    if (!ready) return false;

    try {
      this.updateSnapshot({ status: 'connecting', lastError: null });
      const info: BleDeviceInfo = {
        deviceId: saved.deviceId,
        name: saved.name,
        detectedProtocol: saved.protocol,
        isKnownLed: true,
      };
      return await this.connectNativeDevice(info, true);
    } catch {
      this.updateSnapshot({ status: 'disconnected', device: null });
      return false;
    }
  }

  /** Запускает сканирование BLE-устройств (нативное на Android или симулированное в Demo) */
  async startScan(durationMs = 8000): Promise<void> {
    await this.stopScan();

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
      }, 360);
      return;
    }

    const ready = await this.ensureNativeReady();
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
    if (Capacitor.isNativePlatform() && this.snapshot.isScanning) {
      try {
        await BleClient.stopLEScan();
      } catch {
        // Безопасно игнорируем, если скан уже остановлен системой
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

    if (!Capacitor.isNativePlatform() || device.deviceId.startsWith('DEMO-')) {
      this.enableDemoMode(device);
      return true;
    }

    return this.connectNativeDevice(device, false);
  }

  private async connectNativeDevice(device: BleDeviceInfo, silent: boolean): Promise<boolean> {
    const ready = await this.ensureNativeReady();
    if (!ready) return false;

    this.updateSnapshot({ status: 'connecting', lastError: null });

    try {
      await BleClient.connect(
        device.deviceId,
        () => {
          this.activeEndpoint = null;
          this.queue.clear();
          this.updateSnapshot({
            status: 'disconnected',
            device: null,
            lastError: 'Соединение с лентой прервано.',
          });
        },
        { timeout: silent ? 5500 : 10000 },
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
      const connectedDevice: BleDeviceInfo = {
        ...device,
        detectedProtocol: endpoint.protocol,
        isKnownLed: true,
      };

      this.updateSnapshot({
        status: 'connected',
        device: connectedDevice,
        protocol: this.protocolOverride === 'auto' ? endpoint.protocol : this.protocolOverride,
        transportKind: 'capacitor',
        isDemo: false,
        lastError: null,
      });
      return true;
    } catch (err) {
      this.updateSnapshot({
        status: 'disconnected',
        device: null,
        lastError: silent
          ? null
          : err instanceof Error
            ? `Не удалось подключиться: ${err.message}`
            : 'Не удалось подключиться к устройству.',
      });
      return false;
    }
  }

  /** Подключение через Web Bluetooth API в десктопном/мобильном Chrome */
  async connectWebBluetooth(): Promise<boolean> {
    if (!hasWebBluetooth()) {
      this.updateSnapshot({
        lastError:
          'Web Bluetooth не поддерживается в этом браузере. Используйте Android APK или Демо.',
      });
      return false;
    }

    try {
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
        this.updateSnapshot({
          status: 'disconnected',
          device: null,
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
    this.queue.clear();
    const deviceId = this.snapshot.device?.deviceId;

    if (this.snapshot.transportKind === 'capacitor' && deviceId && Capacitor.isNativePlatform()) {
      try {
        await BleClient.disconnect(deviceId);
      } catch {
        // Игнорируем ошибку, если устройство уже отключено
      }
    }

    if (this.webDeviceRef?.gatt?.connected) {
      this.webDeviceRef.gatt.disconnect();
    }

    this.activeEndpoint = null;
    this.webCharRef = null;
    this.webDeviceRef = null;

    this.updateSnapshot({
      status: 'disconnected',
      device: null,
      isDemo: false,
      lastError: null,
    });
  }

  // ==================== КОМАНДЫ УПРАВЛЕНИЯ ЛЕНТОЙ ====================

  sendPower(on: boolean): void {
    const protocol = this.getEffectiveProtocol();
    const bytes = buildPowerPacket(protocol, on);
    this.queue.flush({ command: 'power', bytes, protocol, isFinal: true });
  }

  sendColor(rgb: RgbColor, brightnessPct: number, final: boolean): void {
    const protocol = this.getEffectiveProtocol();
    const bytes = buildColorPacket(protocol, rgb, brightnessPct, this.channelOrder);
    const payload: QueuedCommand = { command: 'color', bytes, protocol, isFinal: final };
    if (final) {
      this.queue.flush(payload);
    } else {
      this.queue.enqueue(payload);
    }
  }

  sendBrightness(rgb: RgbColor, brightnessPct: number, final: boolean): void {
    const protocol = this.getEffectiveProtocol();
    const bytes = buildBrightnessPacket(protocol, rgb, brightnessPct, this.channelOrder);
    const payload: QueuedCommand = { command: 'brightness', bytes, protocol, isFinal: final };
    if (final) {
      this.queue.flush(payload);
    } else {
      this.queue.enqueue(payload);
    }
  }

  sendMode(mode: StripMode, speedPct: number, rgb: RgbColor, brightnessPct: number): void {
    const protocol = this.getEffectiveProtocol();
    const bytes = buildModePacket(protocol, mode, speedPct, rgb, brightnessPct, this.channelOrder);
    this.queue.flush({ command: 'mode', bytes, protocol, isFinal: true });
  }

  sendSpeed(mode: StripMode, speedPct: number, final: boolean): void {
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

  /** Сбрасывает состояние deadband-фильтра (при входе/выходе из музыкального режима) */
  resetMusicDeadband(): void {
    this.musicDeadband.reset();
  }

  /**
   * Музыкальный канал яркости: 55 мс троттлинг + deadband >= 3.5%,
   * отбрасывает микроколебания, чтобы не забивать GATT-очередь контроллера.
   */
  sendMusicBrightness(rgb: RgbColor, brightnessPct: number): 'sent' | 'deadband' {
    if (!this.musicDeadband.shouldSendBrightness(brightnessPct)) {
      return 'deadband';
    }
    const protocol = this.getEffectiveProtocol();
    const bytes = buildBrightnessPacket(protocol, rgb, brightnessPct, this.channelOrder);
    this.queue.enqueue({ command: 'brightness', bytes, protocol, isFinal: false });
    return 'sent';
  }

  /**
   * Музыкальный канал цвета + яркости (для подрежима «Ритм»):
   * на ударе меняет цвет через deadband >= 5, между ударами мягко ведёт яркость.
   */
  sendMusicColorAndBrightness(
    rgb: RgbColor,
    brightnessPct: number,
    preferColor: boolean,
  ): 'sent' | 'deadband' {
    const protocol = this.getEffectiveProtocol();
    if (preferColor && this.musicDeadband.shouldSendColor(rgb)) {
      const bytes = buildColorPacket(protocol, rgb, brightnessPct, this.channelOrder);
      this.queue.enqueue({ command: 'color', bytes, protocol, isFinal: false });
      return 'sent';
    }
    if (this.musicDeadband.shouldSendBrightness(brightnessPct)) {
      const bytes = buildBrightnessPacket(protocol, rgb, brightnessPct, this.channelOrder);
      this.queue.enqueue({ command: 'brightness', bytes, protocol, isFinal: false });
      return 'sent';
    }
    return 'deadband';
  }

  private async executePacket(cmd: QueuedCommand): Promise<void> {
    const { status, transportKind, device } = this.snapshot;
    if (status !== 'connected' && status !== 'demo') return;

    if (transportKind === 'capacitor' && device && this.activeEndpoint) {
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
      } catch (err) {
        this.updateSnapshot({
          lastError:
            err instanceof Error ? `Ошибка отправки команды: ${err.message}` : 'Сбой записи BLE',
        });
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

    // Обновляем телеметрию пакетов без уведомления React-подписчиков (0 ре-рендеров на 55 мс кадрах)
    this.snapshot.packetHistory = nextHistory;
    this.snapshot.lastPacket = log;
  }

  private updateSnapshot(patch: Partial<BleStateSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const bleManager = new BleManager();
