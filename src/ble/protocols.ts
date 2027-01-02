import { clampPercent, reorderChannels, scaleRgbByBrightness } from './channelOrder';
import type { ChannelOrder, ChipSpectrumStyle, ProtocolId, RgbColor, StripMode } from './types';

export interface ProtocolMeta {
  id: ProtocolId;
  label: string;
  shortLabel: string;
  description: string;
  serviceUuids: string[];
  writeCharUuids: string[];
  nameRegex: RegExp;
}

export interface DiscoveredGattChar {
  uuid: string;
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
}

export interface DiscoveredGattService {
  uuid: string;
  characteristics?: DiscoveredGattChar[];
}

export interface ResolvedGattEndpoint {
  protocol: ProtocolId;
  serviceUuid: string;
  characteristicUuid: string;
  writeWithoutResponse: boolean;
}

export function normalizeUuid(uuid: string): string {
  const cleaned = uuid.trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(cleaned)) {
    return `0000${cleaned}-0000-1000-8000-00805f9b34fb`;
  }
  if (/^0x[0-9a-f]{4}$/.test(cleaned)) {
    return `0000${cleaned.slice(2)}-0000-1000-8000-00805f9b34fb`;
  }
  return cleaned;
}

export const PROTOCOLS: Record<ProtocolId, ProtocolMeta> = {
  'elk-bledom': {
    id: 'elk-bledom',
    label: 'ELK-BLEDOM / Lotus Lantern',
    shortLabel: 'ELK-BLEDOM',
    description: 'Grisard Electric, BLEDOM, MELK (0xFFF0 / 0xFFF3)',
    serviceUuids: [normalizeUuid('fff0')],
    writeCharUuids: [normalizeUuid('fff3'), normalizeUuid('fff1'), normalizeUuid('fff2')],
    nameRegex: /(elk[-_ ]?bledom|bledom|melk|lotus|elk[-_ ]?bulb|grisard|duo[-_ ]?co)/i,
  },
  triones: {
    id: 'triones',
    label: 'Triones / HappyLighting',
    shortLabel: 'Triones',
    description: 'Triones, QHM, LEDBLE (0xFFD5 / 0xFFD9, 0xFFE5 / 0xFFE9)',
    serviceUuids: [normalizeUuid('ffd5'), normalizeUuid('ffe5')],
    writeCharUuids: [normalizeUuid('ffd9'), normalizeUuid('ffe9')],
    nameRegex: /(triones|qhm|ledble|happylighting|happy[-_ ]?light|dream[-_ ]?color)/i,
  },
  zengge: {
    id: 'zengge',
    label: 'Zengge / MagicHome BLE',
    shortLabel: 'Zengge',
    description: 'MagicHome, Zengge, LEDnet (0xFFFF / 0xFF01, 0xFFE0 / 0xFFE1)',
    serviceUuids: [normalizeUuid('ffff'), normalizeUuid('ffe0')],
    writeCharUuids: [normalizeUuid('ff01'), normalizeUuid('ffe1')],
    nameRegex: /(zengge|magic[-_ ]?home|lednet|ak001|flux)/i,
  },
};

export const PROTOCOL_LIST: readonly ProtocolMeta[] = [
  PROTOCOLS['elk-bledom'],
  PROTOCOLS.triones,
  PROTOCOLS.zengge,
];

export const ALL_KNOWN_SERVICE_UUIDS: string[] = Array.from(
  new Set(PROTOCOL_LIST.flatMap((p) => p.serviceUuids)),
);

const GENERIC_LED_NAME_REGEX = /(led|strip|rgb|light|lamp|bulb|ble[-_ ]?rgb)/i;

export function detectProtocolFromName(name: string | undefined | null): ProtocolId | undefined {
  if (!name) return undefined;
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  for (const proto of PROTOCOL_LIST) {
    if (proto.nameRegex.test(trimmed)) {
      return proto.id;
    }
  }
  return undefined;
}

export function detectProtocolFromServiceUuids(
  serviceUuids: string[] | undefined,
): ProtocolId | undefined {
  if (!serviceUuids || serviceUuids.length === 0) return undefined;
  const normalized = new Set(serviceUuids.map(normalizeUuid));
  for (const proto of PROTOCOL_LIST) {
    if (proto.serviceUuids.some((uuid) => normalized.has(uuid))) {
      return proto.id;
    }
  }
  return undefined;
}

export function isLikelyLedDevice(
  name: string | undefined | null,
  serviceUuids?: string[],
): boolean {
  if (detectProtocolFromName(name)) return true;
  if (detectProtocolFromServiceUuids(serviceUuids)) return true;
  if (name && GENERIC_LED_NAME_REGEX.test(name)) return true;
  return false;
}

/**
 * По обнаруженным GATT-сервисам и характеристикам определяет точный протокол
 * и оптимальную характеристику для записи команд.
 */
export function resolveGattEndpoint(
  services: DiscoveredGattService[],
  preferredProtocol?: ProtocolId,
): ResolvedGattEndpoint | null {
  const orderedProtocols = preferredProtocol
    ? [PROTOCOLS[preferredProtocol], ...PROTOCOL_LIST.filter((p) => p.id !== preferredProtocol)]
    : PROTOCOL_LIST;

  for (const proto of orderedProtocols) {
    for (const service of services) {
      const svcUuid = normalizeUuid(service.uuid);
      if (!proto.serviceUuids.includes(svcUuid)) continue;
      const chars = service.characteristics ?? [];
      for (const wantedChar of proto.writeCharUuids) {
        const match = chars.find((c) => normalizeUuid(c.uuid) === wantedChar);
        if (match) {
          const canNoResp = match.properties?.writeWithoutResponse ?? true;
          return {
            protocol: proto.id,
            serviceUuid: svcUuid,
            characteristicUuid: normalizeUuid(match.uuid),
            writeWithoutResponse: canNoResp,
          };
        }
      }
      // Если сервис совпал, ищем любую записываемую характеристику внутри этого сервиса
      const writable = chars.find((c) => c.properties?.writeWithoutResponse || c.properties?.write);
      if (writable) {
        return {
          protocol: proto.id,
          serviceUuid: svcUuid,
          characteristicUuid: normalizeUuid(writable.uuid),
          writeWithoutResponse: Boolean(writable.properties?.writeWithoutResponse),
        };
      }
    }
  }

  // Резерв: если контроллер клонированный с нестандартным UUID — берём первую writable характеристику
  for (const service of services) {
    const svcUuid = normalizeUuid(service.uuid);
    if (svcUuid.startsWith('00001800') || svcUuid.startsWith('00001801')) continue;
    const writable = (service.characteristics ?? []).find(
      (c) => c.properties?.writeWithoutResponse || c.properties?.write,
    );
    if (writable) {
      return {
        protocol: preferredProtocol ?? 'elk-bledom',
        serviceUuid: svcUuid,
        characteristicUuid: normalizeUuid(writable.uuid),
        writeWithoutResponse: Boolean(writable.properties?.writeWithoutResponse),
      };
    }
  }

  return null;
}

function appendChecksum(bytes: number[]): number[] {
  let sum = 0;
  for (const b of bytes) sum = (sum + (b & 0xff)) & 0xff;
  return [...bytes.map((b) => b & 0xff), sum];
}

type DynamicChipMode = Exclude<StripMode, 'static' | 'music' | 'custom-dynamic' | 'circadian'>;

const ELK_MODE_BYTE: Record<DynamicChipMode, number> = {
  smooth: 0x8c, // Плавная смена 7 цветов
  pulse: 0x8e, // Мягкая пульсация / дыхание
  strobe: 0x95, // Стробоскоп 7 цветов
  cozy: 0x89, // Тёплый вечерний перелив (красно-янтарный)
};

const TRIONES_MODE_BYTE: Record<DynamicChipMode, number> = {
  smooth: 0x25, // 7-color crossfade
  pulse: 0x26, // Gradual breathing
  strobe: 0x30, // 7-color strobe
  cozy: 0x29, // Warm yellow/amber fade
};

const ZENGGE_MODE_BYTE: Record<DynamicChipMode, number> = {
  smooth: 0x25,
  pulse: 0x26,
  strobe: 0x30,
  cozy: 0x29,
};

/** Стили автономного аппаратного перелива «Без BT (чип)» внутри «Весь RGB» */
export const CHIP_SPECTRUM_STYLES: readonly {
  id: ChipSpectrumStyle;
  label: string;
  elkByte: number;
  trionesByte: number;
}[] = [
  { id: 'smooth-rgb', label: 'Плавный RGB', elkByte: 0x87, trionesByte: 0x25 },
  { id: 'rainbow-step', label: 'Радуга-шаг', elkByte: 0x88, trionesByte: 0x38 },
  { id: 'soft-breath', label: 'Дыхание', elkByte: 0x8c, trionesByte: 0x26 },
] as const;

const ELK_CHIP_SPECTRUM_BYTE: Record<ChipSpectrumStyle, number> = {
  'smooth-rgb': 0x87,
  'rainbow-step': 0x88,
  'soft-breath': 0x8c,
};

const TRIONES_CHIP_SPECTRUM_BYTE: Record<ChipSpectrumStyle, number> = {
  'smooth-rgb': 0x25,
  'rainbow-step': 0x38,
  'soft-breath': 0x26,
};

/**
 * Переводит темп ползунка «Весь RGB» (5..180 с на виток) в аппаратную скорость чипа (1..100):
 * 5 с -> 100 (быстро), 28 с -> 54 (комфортно), 180 с -> 4 (ультра-плавно).
 * 1-к-1 синхронизировано с LedProtocolCodec.java.
 */
export function stepSecondsToChipSpeed(stepSeconds: number): number {
  const sec = Math.max(5, Math.min(180, Number.isFinite(stepSeconds) ? stepSeconds : 28));
  const norm = Math.log(sec / 5) / Math.log(180 / 5);
  return clampPercent(Math.round(100 - norm * 96), 1, 100);
}

/** Пакет включения автономного аппаратного RGB-перелива в чипе контроллера (работает после выключения BT!) */
export function buildChipSpectrumModePacket(
  protocol: ProtocolId,
  style: ChipSpectrumStyle,
  speedPct: number,
): number[] {
  const safeStyle: ChipSpectrumStyle =
    style === 'rainbow-step' || style === 'soft-breath' ? style : 'smooth-rgb';
  switch (protocol) {
    case 'elk-bledom':
      return [0x7e, 0x00, 0x03, ELK_CHIP_SPECTRUM_BYTE[safeStyle], 0x03, 0x00, 0x00, 0x00, 0xef];
    case 'triones':
      return [0xbb, TRIONES_CHIP_SPECTRUM_BYTE[safeStyle], toInvertedSpeedByte(speedPct), 0x44];
    case 'zengge':
      return appendChecksum([
        0x61,
        TRIONES_CHIP_SPECTRUM_BYTE[safeStyle],
        toInvertedSpeedByte(speedPct),
        0x0f,
      ]);
  }
}

/** Пакет скорости автономного аппаратного перелива «Без BT (чип)» */
export function buildChipSpectrumSpeedPacket(
  protocol: ProtocolId,
  style: ChipSpectrumStyle,
  speedPct: number,
): number[] {
  const spd = clampPercent(speedPct, 1, 100);
  if (protocol === 'elk-bledom') {
    return [0x7e, 0x00, 0x02, spd, 0x00, 0x00, 0x00, 0x00, 0xef];
  }
  return buildChipSpectrumModePacket(protocol, style, spd);
}

/** Преобразует скорость 1..100% (100 = быстрее) в инвертированный байт Triones/Zengge (1 = быстрее, 31 = медленнее) */
function toInvertedSpeedByte(speedPct: number): number {
  const clamped = clampPercent(speedPct, 1, 100);
  return Math.max(1, Math.min(31, Math.round(32 - (clamped / 100) * 31)));
}

export function buildPowerPacket(protocol: ProtocolId, on: boolean): number[] {
  switch (protocol) {
    case 'elk-bledom':
      return on
        ? [0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef]
        : [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef];
    case 'triones':
      return on ? [0xcc, 0x23, 0x33] : [0xcc, 0x24, 0x33];
    case 'zengge':
      return appendChecksum(on ? [0x71, 0x23, 0x0f] : [0x71, 0x24, 0x0f]);
  }
}

export function buildColorPacket(
  protocol: ProtocolId,
  rgb: RgbColor,
  brightnessPct: number,
  channelOrder: ChannelOrder,
): number[] {
  switch (protocol) {
    case 'elk-bledom': {
      const [c1, c2, c3] = reorderChannels(rgb, channelOrder);
      return [0x7e, 0x00, 0x05, 0x03, c1, c2, c3, 0x00, 0xef];
    }
    case 'triones': {
      const scaled = scaleRgbByBrightness(rgb, brightnessPct);
      const [c1, c2, c3] = reorderChannels(scaled, channelOrder);
      return [0x56, c1, c2, c3, 0x00, 0xf0, 0xaa];
    }
    case 'zengge': {
      const scaled = scaleRgbByBrightness(rgb, brightnessPct);
      const [c1, c2, c3] = reorderChannels(scaled, channelOrder);
      return appendChecksum([0x31, c1, c2, c3, 0x00, 0xf0, 0x0f]);
    }
  }
}

/**
 * Атомарный RGB-пакет v1.7.0 (один пакет за кадр — 0 двойного моргания и вдвое выше реальный FPS!):
 * Принимает уже финальные предмасштабированные байты (после дробного расчёта `RGB × brightness`),
 * поэтому НЕ выполняет повторного масштабирования яркости для Triones/Zengge и НЕ шлёт отдельный
 * пакет яркости для ELK-BLEDOM (аппаратная яркость ELK фиксируется на 100% один раз при старте потока).
 */
export function buildAtomicRgbPacket(
  protocol: ProtocolId,
  finalBytesRgb: RgbColor,
  channelOrder: ChannelOrder,
): number[] {
  const [c1, c2, c3] = reorderChannels(finalBytesRgb, channelOrder);
  switch (protocol) {
    case 'elk-bledom':
      return [0x7e, 0x00, 0x05, 0x03, c1, c2, c3, 0x00, 0xef];
    case 'triones':
      return [0x56, c1, c2, c3, 0x00, 0xf0, 0xaa];
    case 'zengge':
      return appendChecksum([0x31, c1, c2, c3, 0x00, 0xf0, 0x0f]);
  }
}

export function buildBrightnessPacket(
  protocol: ProtocolId,
  rgb: RgbColor,
  brightnessPct: number,
  channelOrder: ChannelOrder,
): number[] {
  const br = clampPercent(brightnessPct, 0, 100);
  if (protocol === 'elk-bledom') {
    return [0x7e, 0x00, 0x01, br, 0x00, 0x00, 0x00, 0x00, 0xef];
  }
  return buildColorPacket(protocol, rgb, br, channelOrder);
}

export function buildModePacket(
  protocol: ProtocolId,
  mode: StripMode,
  speedPct: number,
  rgb: RgbColor,
  brightnessPct: number,
  channelOrder: ChannelOrder,
): number[] {
  if (mode === 'static' || mode === 'music' || mode === 'custom-dynamic' || mode === 'circadian') {
    return buildColorPacket(protocol, rgb, brightnessPct, channelOrder);
  }
  switch (protocol) {
    case 'elk-bledom':
      return [0x7e, 0x00, 0x03, ELK_MODE_BYTE[mode], 0x03, 0x00, 0x00, 0x00, 0xef];
    case 'triones':
      return [0xbb, TRIONES_MODE_BYTE[mode], toInvertedSpeedByte(speedPct), 0x44];
    case 'zengge':
      return appendChecksum([0x61, ZENGGE_MODE_BYTE[mode], toInvertedSpeedByte(speedPct), 0x0f]);
  }
}

export function buildSpeedPacket(
  protocol: ProtocolId,
  mode: StripMode,
  speedPct: number,
): number[] | null {
  if (mode === 'static' || mode === 'music' || mode === 'custom-dynamic' || mode === 'circadian') {
    return null;
  }
  const spd = clampPercent(speedPct, 1, 100);
  switch (protocol) {
    case 'elk-bledom':
      return [0x7e, 0x00, 0x02, spd, 0x00, 0x00, 0x00, 0x00, 0xef];
    case 'triones':
      return [0xbb, TRIONES_MODE_BYTE[mode], toInvertedSpeedByte(spd), 0x44];
    case 'zengge':
      return appendChecksum([0x61, ZENGGE_MODE_BYTE[mode], toInvertedSpeedByte(spd), 0x0f]);
  }
}

export function bytesToHex(bytes: readonly number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
