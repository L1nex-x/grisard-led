import {
  type AudioSourceKind,
  DEFAULT_MUSIC_TUNING,
  type MusicFrequencyFocus,
  type MusicPaletteId,
  type MusicSubMode,
  type MusicTuningConfig,
} from '../audio/types';
import { CHANNEL_ORDERS, clampByte, clampPercent } from '../ble/channelOrder';
import { BUILTIN_DYNAMIC_PRESETS, VALID_DYNAMIC_STYLES } from '../ble/dynamicEngine';
import { DEFAULT_CALIBRATION_CONFIG } from '../ble/ledCalibration';
import type {
  ChannelOrder,
  CustomDynamicPreset,
  DynamicTransitionStyle,
  LedCalibrationConfig,
  LedCalibrationProfile,
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SavedDeviceRef,
  StripMode,
  TransitionSpeedMode,
} from '../ble/types';
import { type LedSchedule, sanitizeSchedules } from '../utils/scheduleMath';
import type { PersistedTimerState, TimerMode } from '../utils/timerMath';

export type AppTheme = 'dark' | 'light';

export interface CustomSwatch {
  id: string;
  hex: string;
  name: string;
}

/** Сохранённое состояние комнаты («Момент») для мгновенного вызова в 1 тап */
export interface RoomMoment {
  id: string;
  name: string;
  mode: 'static' | 'custom-dynamic' | 'music';
  color: RgbColor;
  brightness: number;
  dynamicColors?: string[];
  dynamicStyle?: DynamicTransitionStyle;
  dynamicStepSeconds?: number;
  dynamicDepth?: number;
  musicSubMode?: MusicSubMode;
  musicTuning?: MusicTuningConfig;
}

export interface PersistedAppState {
  schemaVersion: 4;
  theme: AppTheme;
  oledNightMode: boolean;
  power: boolean;
  color: RgbColor;
  brightness: number;
  mode: StripMode;
  speed: number;
  calibration: LedCalibrationConfig;
  transitionSpeed: TransitionSpeedMode;
  /** Конструктор кастомной Динамики v1.6.0 (7 алгоритмов, до 10 цветов) */
  dynamicSource: 'custom' | 'hardware';
  dynamicColors: string[];
  dynamicStyle: DynamicTransitionStyle;
  dynamicStepSeconds: number;
  dynamicDepth: number;
  dynamicBrightness: number;
  savedDynamicPresets: CustomDynamicPreset[];
  /** Музыкальный режим */
  musicSource: AudioSourceKind;
  musicSubMode: MusicSubMode;
  musicPalette: MusicPaletteId;
  musicSensitivity: number;
  musicTuning: MusicTuningConfig;
  /** Моменты (пользовательские полные снимки комнаты) и Расписания */
  moments: RoomMoment[];
  schedules: LedSchedule[];
  /** BLE и устройство */
  channelOrder: ChannelOrder;
  protocolOverride: ProtocolSelection;
  lastDevice: SavedDeviceRef | null;
  customSwatches: CustomSwatch[];
  activeTimer: PersistedTimerState | null;
  timerSoftFadeDefault: boolean;
  hapticsEnabled: boolean;
  backgroundModeEnabled: boolean;
}

export const STORAGE_KEY = 'grisard_led_state_v1';

export const DEFAULT_APP_STATE: PersistedAppState = {
  schemaVersion: 4,
  theme: 'dark',
  oledNightMode: false,
  power: true,
  color: { r: 245, g: 146, b: 64 },
  brightness: 82,
  mode: 'static',
  speed: 48,
  calibration: {
    profile: DEFAULT_CALIBRATION_CONFIG.profile,
    balance: { ...DEFAULT_CALIBRATION_CONFIG.balance },
  },
  transitionSpeed: 'smooth',
  dynamicSource: 'custom',
  dynamicColors: [...BUILTIN_DYNAMIC_PRESETS[0].colors],
  dynamicStyle: BUILTIN_DYNAMIC_PRESETS[0].style,
  dynamicStepSeconds: BUILTIN_DYNAMIC_PRESETS[0].stepSeconds,
  dynamicDepth: BUILTIN_DYNAMIC_PRESETS[0].depth ?? 78,
  dynamicBrightness: BUILTIN_DYNAMIC_PRESETS[0].brightness ?? 82,
  savedDynamicPresets: [],
  musicSource: 'device',
  musicSubMode: 'pulse',
  musicPalette: 'vinyl',
  musicSensitivity: 62,
  musicTuning: { ...DEFAULT_MUSIC_TUNING },
  moments: [],
  schedules: [],
  channelOrder: 'RGB',
  protocolOverride: 'auto',
  lastDevice: null,
  customSwatches: [],
  activeTimer: null,
  timerSoftFadeDefault: true,
  hapticsEnabled: true,
  backgroundModeEnabled: true,
};

const VALID_MODES: readonly StripMode[] = [
  'static',
  'custom-dynamic',
  'circadian',
  'smooth',
  'pulse',
  'strobe',
  'cozy',
  'music',
];
const VALID_MUSIC_SOURCES: readonly AudioSourceKind[] = ['device', 'microphone'];
const VALID_MUSIC_SUBMODES: readonly MusicSubMode[] = ['pulse', 'rhythm', 'flow'];
const VALID_MUSIC_PALETTES: readonly MusicPaletteId[] = ['swatches', 'vinyl', 'club', 'contrast'];
const VALID_MUSIC_FOCUSES: readonly MusicFrequencyFocus[] = [
  'beat',
  'balance',
  'voice',
  'spectrum',
];
const VALID_PROTOCOLS: readonly ProtocolSelection[] = ['auto', 'elk-bledom', 'triones', 'zengge'];
const VALID_REAL_PROTOCOLS: readonly ProtocolId[] = ['elk-bledom', 'triones', 'zengge'];
const VALID_TIMER_MODES: readonly TimerMode[] = ['duration', 'clock'];
const VALID_CAL_PROFILES: readonly LedCalibrationProfile[] = [
  'grisard-rgb',
  'discrete-2835',
  'raw',
];
const VALID_TRANSITION_SPEEDS: readonly TransitionSpeedMode[] = ['smooth', 'fast', 'instant'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sanitizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  return null;
}

function sanitizeMusicTuningObj(raw: unknown): MusicTuningConfig {
  if (!isRecord(raw)) return { ...DEFAULT_MUSIC_TUNING };
  const focus: MusicFrequencyFocus = VALID_MUSIC_FOCUSES.includes(raw.focus as MusicFrequencyFocus)
    ? (raw.focus as MusicFrequencyFocus)
    : DEFAULT_MUSIC_TUNING.focus;
  return {
    focus,
    punch: clampPercent(
      typeof raw.punch === 'number' ? raw.punch : DEFAULT_MUSIC_TUNING.punch,
      0,
      100,
    ),
    floor: clampPercent(
      typeof raw.floor === 'number' ? raw.floor : DEFAULT_MUSIC_TUNING.floor,
      0,
      60,
    ),
    cooldownMs: clampPercent(
      typeof raw.cooldownMs === 'number' ? raw.cooldownMs : DEFAULT_MUSIC_TUNING.cooldownMs,
      85,
      260,
    ),
  };
}

export function loadPersistedState(): PersistedAppState {
  if (typeof window === 'undefined') return { ...DEFAULT_APP_STATE };

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_STATE };

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_APP_STATE };

    const theme: AppTheme = parsed.theme === 'light' ? 'light' : 'dark';
    const oledNightMode = typeof parsed.oledNightMode === 'boolean' ? parsed.oledNightMode : false;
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
    const mode: StripMode =
      parsedMode === 'music' || parsedMode === 'custom-dynamic' || parsedMode === 'circadian'
        ? 'static'
        : parsedMode;

    let calibration: LedCalibrationConfig = {
      profile: DEFAULT_CALIBRATION_CONFIG.profile,
      balance: { ...DEFAULT_CALIBRATION_CONFIG.balance },
    };
    if (isRecord(parsed.calibration)) {
      const profile: LedCalibrationProfile = VALID_CAL_PROFILES.includes(
        parsed.calibration.profile as LedCalibrationProfile,
      )
        ? (parsed.calibration.profile as LedCalibrationProfile)
        : 'grisard-rgb';
      const bal = isRecord(parsed.calibration.balance) ? parsed.calibration.balance : {};
      calibration = {
        profile,
        balance: {
          r: clampPercent(typeof bal.r === 'number' ? bal.r : 100, 50, 100),
          g: clampPercent(typeof bal.g === 'number' ? bal.g : 100, 50, 100),
          b: clampPercent(typeof bal.b === 'number' ? bal.b : 100, 50, 100),
        },
      };
    }

    const transitionSpeed: TransitionSpeedMode = VALID_TRANSITION_SPEEDS.includes(
      parsed.transitionSpeed as TransitionSpeedMode,
    )
      ? (parsed.transitionSpeed as TransitionSpeedMode)
      : 'smooth';

    const dynamicSource: 'custom' | 'hardware' =
      parsed.dynamicSource === 'hardware' ? 'hardware' : 'custom';

    const dynamicColors: string[] = [];
    if (Array.isArray(parsed.dynamicColors)) {
      for (const c of parsed.dynamicColors) {
        const hex = sanitizeHex(c);
        if (hex) dynamicColors.push(hex);
        if (dynamicColors.length >= 10) break;
      }
    }
    const safeDynamicColors =
      dynamicColors.length >= 2 ? dynamicColors : [...BUILTIN_DYNAMIC_PRESETS[0].colors];

    const dynamicStyle: DynamicTransitionStyle = VALID_DYNAMIC_STYLES.includes(
      parsed.dynamicStyle as DynamicTransitionStyle,
    )
      ? (parsed.dynamicStyle as DynamicTransitionStyle)
      : 'crossfade';

    const dynamicStepSeconds =
      typeof parsed.dynamicStepSeconds === 'number' && Number.isFinite(parsed.dynamicStepSeconds)
        ? Math.max(0.3, Math.min(15, Math.round(parsed.dynamicStepSeconds * 10) / 10))
        : 4.0;

    const dynamicDepth = clampPercent(
      typeof parsed.dynamicDepth === 'number' ? parsed.dynamicDepth : 72,
      0,
      100,
    );

    const dynamicBrightness = clampPercent(
      typeof parsed.dynamicBrightness === 'number' ? parsed.dynamicBrightness : brightness,
      1,
      100,
    );

    const savedDynamicPresets: CustomDynamicPreset[] = [];
    if (Array.isArray(parsed.savedDynamicPresets)) {
      for (const item of parsed.savedDynamicPresets) {
        if (!isRecord(item) || !Array.isArray(item.colors)) continue;
        const cols = item.colors.map(sanitizeHex).filter((h): h is string => h !== null);
        if (cols.length < 2) continue;
        const st: DynamicTransitionStyle = VALID_DYNAMIC_STYLES.includes(
          item.style as DynamicTransitionStyle,
        )
          ? (item.style as DynamicTransitionStyle)
          : 'crossfade';
        savedDynamicPresets.push({
          id: typeof item.id === 'string' ? item.id : `dyn-${savedDynamicPresets.length + 1}`,
          name:
            typeof item.name === 'string' && item.name.trim()
              ? item.name.trim().slice(0, 28)
              : `Эффект ${savedDynamicPresets.length + 1}`,
          colors: cols.slice(0, 10),
          style: st,
          stepSeconds:
            typeof item.stepSeconds === 'number' && Number.isFinite(item.stepSeconds)
              ? Math.max(0.3, Math.min(15, item.stepSeconds))
              : 4.0,
          depth: clampPercent(typeof item.depth === 'number' ? item.depth : 72, 0, 100),
          brightness: clampPercent(
            typeof item.brightness === 'number' ? item.brightness : 82,
            1,
            100,
          ),
        });
        if (savedDynamicPresets.length >= 24) break;
      }
    }

    const moments: RoomMoment[] = [];
    if (Array.isArray(parsed.moments)) {
      for (const item of parsed.moments) {
        if (!isRecord(item) || !isRecord(item.color)) continue;
        const mMode =
          item.mode === 'custom-dynamic' || item.mode === 'music' ? item.mode : 'static';
        const dCols = Array.isArray(item.dynamicColors)
          ? item.dynamicColors
              .map(sanitizeHex)
              .filter((h): h is string => h !== null)
              .slice(0, 10)
          : undefined;
        moments.push({
          id: typeof item.id === 'string' ? item.id : `mom-${moments.length + 1}`,
          name:
            typeof item.name === 'string' && item.name.trim()
              ? item.name.trim().slice(0, 24)
              : `Момент ${moments.length + 1}`,
          mode: mMode,
          color: {
            r: clampByte(Number(item.color.r)),
            g: clampByte(Number(item.color.g)),
            b: clampByte(Number(item.color.b)),
          },
          brightness: clampPercent(
            typeof item.brightness === 'number' ? item.brightness : 80,
            1,
            100,
          ),
          dynamicColors: dCols && dCols.length >= 2 ? dCols : undefined,
          dynamicStyle: VALID_DYNAMIC_STYLES.includes(item.dynamicStyle as DynamicTransitionStyle)
            ? (item.dynamicStyle as DynamicTransitionStyle)
            : undefined,
          dynamicStepSeconds:
            typeof item.dynamicStepSeconds === 'number'
              ? Math.max(0.3, Math.min(15, item.dynamicStepSeconds))
              : undefined,
          dynamicDepth:
            typeof item.dynamicDepth === 'number'
              ? clampPercent(item.dynamicDepth, 0, 100)
              : undefined,
          musicSubMode: VALID_MUSIC_SUBMODES.includes(item.musicSubMode as MusicSubMode)
            ? (item.musicSubMode as MusicSubMode)
            : undefined,
          musicTuning: item.musicTuning ? sanitizeMusicTuningObj(item.musicTuning) : undefined,
        });
        if (moments.length >= 16) break;
      }
    }

    const schedules = sanitizeSchedules(parsed.schedules);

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

    const musicTuning = sanitizeMusicTuningObj(parsed.musicTuning);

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

    const backgroundModeEnabled =
      typeof parsed.backgroundModeEnabled === 'boolean' ? parsed.backgroundModeEnabled : true;

    return {
      schemaVersion: 4,
      theme,
      oledNightMode,
      power,
      color,
      brightness,
      mode,
      speed,
      calibration,
      transitionSpeed,
      dynamicSource,
      dynamicColors: safeDynamicColors,
      dynamicStyle,
      dynamicStepSeconds,
      dynamicDepth,
      dynamicBrightness,
      savedDynamicPresets,
      musicSource,
      musicSubMode,
      musicPalette,
      musicSensitivity,
      musicTuning,
      moments,
      schedules,
      channelOrder,
      protocolOverride,
      lastDevice,
      customSwatches,
      activeTimer,
      timerSoftFadeDefault,
      hapticsEnabled,
      backgroundModeEnabled,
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
