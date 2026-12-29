export type ProtocolId = 'elk-bledom' | 'triones' | 'zengge';

export type ProtocolSelection = 'auto' | ProtocolId;

export type ChannelOrder = 'RGB' | 'RBG' | 'GRB' | 'GBR' | 'BRG' | 'BGR';

export type StripMode =
  'static' | 'custom-dynamic' | 'circadian' | 'smooth' | 'pulse' | 'strobe' | 'cozy' | 'music';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export type LedCalibrationProfile = 'grisard-rgb' | 'discrete-2835' | 'raw';

export interface LedRgbBalance {
  /** Множитель красного канала (50..100%) */
  r: number;
  /** Множитель зелёного канала (50..100%) */
  g: number;
  /** Множитель синего канала (50..100%) */
  b: number;
}

export interface LedCalibrationConfig {
  profile: LedCalibrationProfile;
  balance: LedRgbBalance;
}

export type TransitionSpeedMode = 'smooth' | 'fast' | 'instant';

export type DynamicTransitionStyle = 'crossfade' | 'breathe' | 'step';

export interface CustomDynamicPreset {
  id: string;
  name: string;
  colors: string[]; // 2..8 HEX
  style: DynamicTransitionStyle;
  /** Секунд на один шаг цвета (0.8..15.0) */
  stepSeconds: number;
  builtIn?: boolean;
}

export type CircadianKind = 'sleep' | 'sunrise';

export interface BleDeviceInfo {
  deviceId: string;
  name: string;
  rssi?: number;
  detectedProtocol?: ProtocolId;
  isKnownLed: boolean;
  serviceUuids?: string[];
}

export type ConnectionStatus =
  'disconnected' | 'scanning' | 'connecting' | 'reconnecting' | 'connected' | 'demo';

export type TransportKind = 'capacitor' | 'web-bluetooth' | 'demo';

export type BleCommandKind = 'power' | 'color' | 'brightness' | 'mode' | 'speed';

export interface BlePacketLog {
  id: number;
  timestamp: number;
  protocol: ProtocolId;
  command: BleCommandKind;
  bytes: number[];
  hex: string;
  isFinal: boolean;
}

export interface SavedDeviceRef {
  deviceId: string;
  name: string;
  protocol: ProtocolId;
}

export interface BleStateSnapshot {
  status: ConnectionStatus;
  device: BleDeviceInfo | null;
  protocol: ProtocolId;
  transportKind: TransportKind;
  lastError: string | null;
  scanResults: BleDeviceInfo[];
  scanCompleted: boolean;
  isScanning: boolean;
  packetHistory: BlePacketLog[];
  lastPacket: BlePacketLog | null;
  isDemo: boolean;
  webBluetoothAvailable: boolean;
  /** Актуальный уровень сигнала (дБм) от 18-секундного keep-alive heartbeat */
  rssi: number | null;
  /** Автопереподключение активно и отслеживает связь */
  autoReconnectActive: boolean;
  /** Количество выполненных keep-alive пингов в текущей сессии */
  keepAliveCount: number;
  /** Текущая попытка тихого переподключения (0 = связь стабильна) */
  reconnectAttempt: number;
  /** Сколько раз связь или очередь BLE была автоматически восстановлена в текущей сессии */
  recoveriesCount: number;
  /** Счётчик таймаутов записи BLE (защита от дедлока GATT) */
  writeTimeouts: number;
}
