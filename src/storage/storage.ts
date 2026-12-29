import type { AudioSourceKind, MusicPaletteId, MusicSubMode } from '../audio/types';
import { CHANNEL_ORDERS, clampByte, clampPercent } from '../ble/channelOrder';
import type {
  ChannelOrder,
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SavedDeviceRef,
  StripMode,
} from '../ble/types';
import type { PersistedTimerState, TimerMode } from '../utils/timerMath';

export type AppTheme = 'dark' | 'light';

export interface CustomSwatch {
  id: string;
  hex: string;
  name: string;
}

export interface PersistedAppState {
  schemaVersion: 2;
  theme: AppTheme;
  power: boolean;
  color: RgbColor;
  brightness: number;
  mode: StripMode;
  speed: number;
  musicSource: AudioSourceKind;
  musicSubMode: MusicSubMode;
  musicPalette: MusicPaletteId;
  musicSensitivity: number;
  channelOrder: ChannelOrder;
  protocolOverride: ProtocolSelection;
  lastDevice: SavedDeviceRef | null;
  customSwatches: CustomSwatch[];
  activeTimer: PersistedTimerState | null;
  timerSoftFadeDefault: boolean;
  hapticsEnabled: boolean;
}

export const STORAGE_KEY = 'grisard_led_state_v1';

export const DEFAULT_APP_STATE: PersistedAppState = {
  schemaVersion: 2,
  theme: 'dark',
  power: true,
  color: { r: 235, g: 132, b: 52 },
  brightness: 82,
  mode: 'static',
  speed: 48,
  musicSource: 'device',
  musicSubMode: 'pulse',
  musicPalette: 'vinyl',
  musicSensitivity: 62,
  channelOrder: 'RGB',
  protocolOverride: 'auto',
  lastDevice: null,
  customSwatches: [],
  activeTimer: null,
  timerSoftFadeDefault: true,
  hapticsEnabled: true,
};

const VALID_MODES: readonly StripMode[] = ['static', 'smooth', 'pulse', 'strobe', 'cozy', 'music'];
const VALID_MUSIC_SOURCES: readonly AudioSourceKind[] = ['device', 'microphone'];
const VALID_MUSIC_SUBMODES: readonly MusicSubMode[] = ['pulse', 'rhythm', 'flow'];
const VALID_MUSIC_PALETTES: readonly MusicPaletteId[] = ['swatches', 'vinyl', 'club', 'contrast'];
const VALID_PROTOCOLS: readonly ProtocolSelection[] = ['auto', 'elk-bledom', 'triones', 'zengge'];
const VALID_REAL_PROTOCOLS: readonly ProtocolId[] = ['elk-bledom', 'triones', 'zengge'];
const VALID_TIMER_MODES: readonly TimerMode[] = ['duration', 'clock'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sanitizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  return null;
}

export function loadPersistedState(): PersistedAppState {
  if (typeof window === 'undefined') return { ...DEFAULT_APP_STATE };

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_STATE };

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_APP_STATE };

    const theme: AppTheme = parsed.theme === 'light' ? 'light' : 'dark';
    const power = typeof parsed.power === 'boolean' ? parsed.power : DEFAULT_APP_STATE.power;

    let color = DEFAULT_APP_STATE.color;
    if (isRecord(parsed.color)) {
      color = {
        r: clampByte(Number(parsed.color.r)),
        g: clampByte(Number(parsed.color.g)),
        b: clampByte(Number(parsed.color.b)),
      };
    }

    const brightness = clampPercent(
      typeof parsed.brightness === 'number' ? parsed.brightness : DEFAULT_APP_STATE.brightness,
      1,
      100,
    );
    const speed = clampPercent(
      typeof parsed.speed === 'number' ? parsed.speed : DEFAULT_APP_STATE.speed,
      1,
      100,
    );

    const parsedMode = VALID_MODES.includes(parsed.mode as StripMode)
      ? (parsed.mode as StripMode)
      : 'static';
    const mode: StripMode = parsedMode === 'music' ? 'static' : parsedMode;

    const musicSource: AudioSourceKind = VALID_MUSIC_SOURCES.includes(
      parsed.musicSource as AudioSourceKind,
    )
      ? (parsed.musicSource as AudioSourceKind)
      : 'device';

    const musicSubMode: MusicSubMode = VALID_MUSIC_SUBMODES.includes(
      parsed.musicSubMode as MusicSubMode,
    )
      ? (parsed.musicSubMode as MusicSubMode)
      : DEFAULT_APP_STATE.musicSubMode;

    const musicPalette: MusicPaletteId = VALID_MUSIC_PALETTES.includes(
      parsed.musicPalette as MusicPaletteId,
    )
      ? (parsed.musicPalette as MusicPaletteId)
      : DEFAULT_APP_STATE.musicPalette;

    const musicSensitivity = clampPercent(
      typeof parsed.musicSensitivity === 'number'
        ? parsed.musicSensitivity
        : DEFAULT_APP_STATE.musicSensitivity,
      1,
      100,
    );

    const channelOrder: ChannelOrder = CHANNEL_ORDERS.includes(parsed.channelOrder as ChannelOrder)
      ? (parsed.channelOrder as ChannelOrder)
      : 'RGB';

    const protocolOverride: ProtocolSelection = VALID_PROTOCOLS.includes(
      parsed.protocolOverride as ProtocolSelection,
    )
      ? (parsed.protocolOverride as ProtocolSelection)
      : 'auto';

    let lastDevice: SavedDeviceRef | null = null;
    if (
      isRecord(parsed.lastDevice) &&
      typeof parsed.lastDevice.deviceId === 'string' &&
      typeof parsed.lastDevice.name === 'string' &&
      VALID_REAL_PROTOCOLS.includes(parsed.lastDevice.protocol as ProtocolId)
    ) {
      lastDevice = {
        deviceId: parsed.lastDevice.deviceId,
        name: parsed.lastDevice.name,
        protocol: parsed.lastDevice.protocol as ProtocolId,
      };
    }

    const customSwatches: CustomSwatch[] = [];
    if (Array.isArray(parsed.customSwatches)) {
      const seenHex = new Set<string>();
      for (const item of parsed.customSwatches) {
        if (!isRecord(item)) continue;
        const hex = sanitizeHex(item.hex);
        if (!hex || seenHex.has(hex)) continue;
        seenHex.add(hex);
        customSwatches.push({
          id: typeof item.id === 'string' ? item.id : `custom-${hex.slice(1)}`,
          hex,
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : hex,
        });
        if (customSwatches.length >= 12) break;
      }
    }

    let activeTimer: PersistedTimerState | null = null;
    if (
      isRecord(parsed.activeTimer) &&
      typeof parsed.activeTimer.endAtMs === 'number' &&
      Number.isFinite(parsed.activeTimer.endAtMs) &&
      parsed.activeTimer.endAtMs > Date.now()
    ) {
      const tMode: TimerMode = VALID_TIMER_MODES.includes(parsed.activeTimer.mode as TimerMode)
        ? (parsed.activeTimer.mode as TimerMode)
        : 'duration';
      activeTimer = {
        endAtMs: parsed.activeTimer.endAtMs,
        mode: tMode,
        softFade: Boolean(parsed.activeTimer.softFade),
        targetClockLabel:
          typeof parsed.activeTimer.targetClockLabel === 'string'
            ? parsed.activeTimer.targetClockLabel
            : null,
        fadeStartBrightness:
          typeof parsed.activeTimer.fadeStartBrightness === 'number'
            ? clampPercent(parsed.activeTimer.fadeStartBrightness, 1, 100)
            : null,
      };
    }

    const timerSoftFadeDefault =
      typeof parsed.timerSoftFadeDefault === 'boolean' ? parsed.timerSoftFadeDefault : true;

    const hapticsEnabled =
      typeof parsed.hapticsEnabled === 'boolean' ? parsed.hapticsEnabled : true;

    return {
      schemaVersion: 2,
      theme,
      power,
      color,
      brightness,
      mode,
      speed,
      musicSource,
      musicSubMode,
      musicPalette,
      musicSensitivity,
      channelOrder,
      protocolOverride,
      lastDevice,
      customSwatches,
      activeTimer,
      timerSoftFadeDefault,
      hapticsEnabled,
    };
  } catch {
    return { ...DEFAULT_APP_STATE };
  }
}

export function savePersistedState(state: PersistedAppState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}
