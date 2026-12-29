export type ProtocolId = 'elk-bledom' | 'triones' | 'zengge';

export type ProtocolSelection = 'auto' | ProtocolId;

export type ChannelOrder = 'RGB' | 'RBG' | 'GRB' | 'GBR' | 'BRG' | 'BGR';

export type StripMode = 'static' | 'smooth' | 'pulse' | 'strobe' | 'cozy' | 'music';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface BleDeviceInfo {
  deviceId: string;
  name: string;
  rssi?: number;
  detectedProtocol?: ProtocolId;
  isKnownLed: boolean;
  serviceUuids?: string[];
}

export type ConnectionStatus = 'disconnected' | 'scanning' | 'connecting' | 'connected' | 'demo';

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
}
