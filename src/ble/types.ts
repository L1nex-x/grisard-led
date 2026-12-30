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

/** Дробный RGB (0..255 float) — хранит точность до самого последнего округления перед BLE-пакетом */
export interface FloatRgb {
  r: number;
  g: number;
  b: number;
}

export type StreamSmoothnessMode = 'standard' | 'ultra' | 'adaptive';

export type LedCalibrationProfile = 'grisard-rgb' | 'discrete-2835' | 'raw';

/** Режим регулировки яркости в статике ELK-BLEDOM: аппаратный регистр 7E 00 01 BR (по умолчанию) или программный RGB */
export type StaticDimmingMode = 'hardware' | 'software';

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
  /** Режим яркости в статике ELK-BLEDOM (по умолчанию 'hardware' — 1..100% без свала в красный) */
  staticDimming?: StaticDimmingMode;
}

export type TransitionSpeedMode = 'smooth' | 'fast' | 'instant';

/** 8 алгоритмов конструктора Динамики (1-к-1 с LedProtocolCodec.java), вкл. «Весь RGB» */
export type DynamicTransitionStyle =
  'crossfade' | 'breathe' | 'pulse' | 'fire' | 'sparkle' | 'step' | 'strobe' | 'spectrum';

export interface CustomDynamicPreset {
  id: string;
  name: string;
  /** Цепочка HEX-цветов (от 2 и без верхнего лимита; для 'spectrum' используется 360° спектр) */
  colors: string[];
  style: DynamicTransitionStyle;
  /** Секунд на один шаг цвета (0.3..30.0) или полный 360° круг для 'spectrum' (5..120) */
  stepSeconds: number;
  /** Глубина / контраст алгоритма (0..100) */
  depth?: number;
  /** Индивидуальная яркость эффекта (1..100) */
  brightness?: number;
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
  /** Текущий адаптивный шаг BLE-очереди, мс */
  adaptiveIntervalMs: number;
  /** Выбранный профиль плавности потока */
  streamSmoothness: StreamSmoothnessMode;
}
