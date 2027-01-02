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

/** Режим яркости в статике ELK-BLEDOM: точный 1-пакетный ШИМ с Deadzone-Offset (по умолчанию) или регистр BR с предкомпенсацией */
export type StaticDimmingMode = 'hardware' | 'software';

/** Подрежим «Весь RGB»: 2D-спираль охвата, 100%-периметр или автономный чип ленты (Без BT) */
export type SpectrumSubMode = 'gamut' | 'ring' | 'chip';

/** Стиль встроенного перелива чипа ленты в подрежиме «Без BT» (ELK-BLEDOM 0x87/0x88/0x8C) */
export type ChipSpectrumStyle = 'smooth-rgb' | 'rainbow-step' | 'soft-breath';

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
  /** Режим яркости в статике ELK-BLEDOM (v1.8.2 по умолчанию 'software' — точный ШИМ с Deadzone-Offset) */
  staticDimming?: StaticDimmingMode;
  /** Физический порог зажигания зелёного диода G на 20-метровой ленте (0..28, по умолчанию 12) */
  turnOnFloorG?: number;
  /** Физический порог зажигания синего диода B на 20-метровой ленте (0..28, по умолчанию 13) */
  turnOnFloorB?: number;
}

export type TransitionSpeedMode = 'silk' | 'smooth' | 'fast' | 'instant';

/** 8 алгоритмов конструктора Динамики (1-к-1 с LedProtocolCodec.java), вкл. «Весь RGB» */
export type DynamicTransitionStyle =
  'crossfade' | 'breathe' | 'pulse' | 'fire' | 'sparkle' | 'step' | 'strobe' | 'spectrum';

export interface CustomDynamicPreset {
  id: string;
  name: string;
  /** Цепочка HEX-цветов (от 2 и без верхнего лимита; для 'spectrum' используется полный охват) */
  colors: string[];
  style: DynamicTransitionStyle;
  /** Секунд на один шаг цвета (0.3..30.0) или виток «Весь RGB» (5..180) */
  stepSeconds: number;
  /** Глубина / контраст алгоритма или охват пастели (0..100) */
  depth?: number;
  /** Подрежим «Весь RGB»: 'gamut' (Макс. цветов), 'ring' (Чистый круг) или 'chip' (Без BT) */
  spectrumMode?: SpectrumSubMode;
  /** Стиль автономного чип-перелива в подрежиме «Без BT» */
  chipStyle?: ChipSpectrumStyle;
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
