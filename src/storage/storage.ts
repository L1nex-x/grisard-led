import {
  type AudioSourceKind,
  DEFAULT_MUSIC_TUNING,
  type MusicBackdrop,
  type MusicBaseMode,
  type MusicFrequencyFocus,
  type MusicPaletteId,
  type MusicSubMode,
  type MusicTuningConfig,
} from '../audio/types';
import { CHANNEL_ORDERS, clampByte, clampPercent } from '../ble/channelOrder';
import {
  BUILTIN_DYNAMIC_PRESETS,
  MAX_SPECTRUM_CYCLE_SECONDS,
  MIN_DYNAMIC_STEP_SECONDS,
  VALID_DYNAMIC_STYLES,
} from '../ble/dynamicEngine';
import {
  DEFAULT_CALIBRATION_CONFIG,
  DEFAULT_TURN_ON_FLOOR_B,
  DEFAULT_TURN_ON_FLOOR_G,
  MAX_TURN_ON_FLOOR,
  MIN_TURN_ON_FLOOR,
} from '../ble/ledCalibration';
import type {
  ChannelOrder,
  ChipSpectrumStyle,
  CustomDynamicPreset,
  DynamicTransitionStyle,
  LedCalibrationConfig,
  LedCalibrationProfile,
  ProtocolId,
  ProtocolSelection,
  RgbColor,
  SavedDeviceRef,
  SpectrumSubMode,
  StreamSmoothnessMode,
  StripMode,
  TransitionSpeedMode,
} from '../ble/types';
import { type LedSchedule, sanitizeSchedules } from '../utils/scheduleMath';
import type { PersistedTimerState, TimerMode } from '../utils/timerMath';

export type AppTheme = 'dark' | 'light';

/** 6 авторских тем оформления «Ореол» v1.9.0 */
export type AppThemeId = 'obsidian' | 'ceramic' | 'oled' | 'graphite' | 'midnight' | 'warm-silk';

/** Акцент интерфейса: живой (подстраивается под свет ленты) или 5 фиксированных */
export type AppAccentMode = 'live' | 'amber' | 'ice' | 'jade' | 'rose' | 'mono';

/** Интенсивность верхнего светового купола (0 blur) */
export type DomeIntensity = 'rich' | 'subtle' | 'off';

/** Стиль 264° дуги яркости вокруг RGB-круга */
export type ArcStyle = 'classic' | 'slim' | 'bold';

/** Стартовая вкладка при открытии приложения */
export type StartTabPref = 'last' | 'light' | 'dynamic' | 'music' | 'scenes';

/** Уровень тактильного отклика */
export type HapticLevel = 'off' | 'soft' | 'crisp';

export type DockTabId = 'light' | 'dynamic' | 'music' | 'scenes';

export function isLightThemeId(id: AppThemeId): boolean {
  return id === 'ceramic' || id === 'warm-silk';
}

export function themeIdToBaseTheme(id: AppThemeId): AppTheme {
  return isLightThemeId(id) ? 'light' : 'dark';
}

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
  schemaVersion: 9;
  theme: AppTheme;
  oledNightMode: boolean;
  /** Персонализация «Ореол» v1.9.0 */
  themeId: AppThemeId;
  accentMode: AppAccentMode;
  domeIntensity: DomeIntensity;
  arcStyle: ArcStyle;
  customStripName: string;
  showColorCode: boolean;
  startTab: StartTabPref;
  lastDockTab: DockTabId;
  hapticLevel: HapticLevel;
  power: boolean;
  color: RgbColor;
  brightness: number;
  mode: StripMode;
  speed: number;
  calibration: LedCalibrationConfig;
  transitionSpeed: TransitionSpeedMode;
  /** Профиль плавности потоковых режимов: standard (20 Гц), ultra (30 Гц), adaptive (до 35 Гц) */
  streamSmoothness: StreamSmoothnessMode;
  /** Конструктор кастомной Динамики v1.9.1 (8 алгоритмов, безлимитные цвета + Весь RGB + Без BT чип) */
  dynamicSource: 'custom' | 'hardware';
  dynamicColors: string[];
  dynamicStyle: DynamicTransitionStyle;
  dynamicSpectrumMode: SpectrumSubMode;
  dynamicChipStyle: ChipSpectrumStyle;
  dynamicStepSeconds: number;
  dynamicDepth: number;
  dynamicBrightness: number;
  savedDynamicPresets: CustomDynamicPreset[];
  /** Музыкальный режим и сохранённый контекст (наследование базы при входе в Музыку) */
  musicSource: AudioSourceKind;
  musicSubMode: MusicSubMode;
  musicBaseMode: MusicBaseMode;
  musicBackdrop: MusicBackdrop | null;
  musicPalette: MusicPaletteId;
  musicSensitivity: number;
  musicTuning: MusicTuningConfig;
  /** Моменты и Расписания */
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
  schemaVersion: 9,
  theme: 'dark',
  oledNightMode: false,
  themeId: 'obsidian',
  accentMode: 'live',
  domeIntensity: 'subtle',
  arcStyle: 'classic',
  customStripName: '',
  showColorCode: false,
  startTab: 'last',
  lastDockTab: 'light',
  hapticLevel: 'soft',
  power: true,
  color: { r: 245, g: 146, b: 64 },
  brightness: 82,
  mode: 'static',
  speed: 48,
  calibration: {
    profile: DEFAULT_CALIBRATION_CONFIG.profile,
    balance: { ...DEFAULT_CALIBRATION_CONFIG.balance },
    staticDimming: 'software',
    turnOnFloorG: DEFAULT_TURN_ON_FLOOR_G,
    turnOnFloorB: DEFAULT_TURN_ON_FLOOR_B,
  },
  transitionSpeed: 'silk',
  streamSmoothness: 'ultra',
  dynamicSource: 'custom',
  dynamicColors: [...BUILTIN_DYNAMIC_PRESETS[0].colors],
  dynamicStyle: BUILTIN_DYNAMIC_PRESETS[0].style,
  dynamicSpectrumMode: 'gamut',
  dynamicChipStyle: 'smooth-rgb',
  dynamicStepSeconds: BUILTIN_DYNAMIC_PRESETS[0].stepSeconds,
  dynamicDepth: BUILTIN_DYNAMIC_PRESETS[0].depth ?? 78,
  dynamicBrightness: BUILTIN_DYNAMIC_PRESETS[0].brightness ?? 82,
  savedDynamicPresets: [],
  musicSource: 'device',
  musicSubMode: 'pulse',
  musicBaseMode: 'inherit',
  musicBackdrop: null,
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
const VALID_MUSIC_SUBMODES: readonly MusicSubMode[] = ['pulse', 'rhythm', 'boost', 'flow'];
const VALID_MUSIC_BASE_MODES: readonly MusicBaseMode[] = ['inherit', 'color', 'dynamic'];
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
const VALID_TRANSITION_SPEEDS: readonly TransitionSpeedMode[] = [
  'silk',
  'smooth',
  'fast',
  'instant',
];
const VALID_SMOOTHNESS: readonly StreamSmoothnessMode[] = ['standard', 'ultra', 'adaptive'];
const VALID_THEME_IDS: readonly AppThemeId[] = [
  'obsidian',
  'ceramic',
  'oled',
  'graphite',
  'midnight',
  'warm-silk',
];
const VALID_ACCENT_MODES: readonly AppAccentMode[] = [
  'live',
  'amber',
  'ice',
  'jade',
  'rose',
  'mono',
];
const VALID_DOME_INTENSITIES: readonly DomeIntensity[] = ['rich', 'subtle', 'off'];
const VALID_ARC_STYLES: readonly ArcStyle[] = ['classic', 'slim', 'bold'];
const VALID_START_TABS: readonly StartTabPref[] = ['last', 'light', 'dynamic', 'music', 'scenes'];
const VALID_DOCK_TABS: readonly DockTabId[] = ['light', 'dynamic', 'music', 'scenes'];
const VALID_HAPTIC_LEVELS: readonly HapticLevel[] = ['off', 'soft', 'crisp'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sanitizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  return null;
}

function sanitizeColorListUnlimited(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const hex = sanitizeHex(item);
    if (hex) out.push(hex);
  }
  return out;
}

function clampStepSec(raw: unknown, fallback = 4.0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(
    MIN_DYNAMIC_STEP_SECONDS,
    Math.min(MAX_SPECTRUM_CYCLE_SECONDS, Math.round(raw * 10) / 10),
  );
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
    vibeDepth: clampPercent(
      typeof raw.vibeDepth === 'number' ? raw.vibeDepth : DEFAULT_MUSIC_TUNING.vibeDepth,
      0,
      100,
    ),
  };
}

function sanitizeMusicBackdrop(raw: unknown): MusicBackdrop | null {
  if (!isRecord(raw) || !isRecord(raw.color)) return null;
  const sourceTab =
    raw.sourceTab === 'dynamic' || raw.sourceTab === 'scenes' ? raw.sourceTab : 'light';
  const kind = raw.kind === 'dynamic' || raw.kind === 'scene' ? raw.kind : 'static';
  const dynCols = sanitizeColorListUnlimited(raw.dynamicColors);
  return {
    sourceTab,
    kind,
    label:
      typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 36) : 'Цвет',
    color: {
      r: clampByte(Number(raw.color.r)),
      g: clampByte(Number(raw.color.g)),
      b: clampByte(Number(raw.color.b)),
    },
    brightness: clampPercent(typeof raw.brightness === 'number' ? raw.brightness : 82, 1, 100),
    dynamicColors: dynCols.length >= 2 ? dynCols : undefined,
    dynamicStyle: VALID_DYNAMIC_STYLES.includes(raw.dynamicStyle as DynamicTransitionStyle)
      ? (raw.dynamicStyle as DynamicTransitionStyle)
      : undefined,
    dynamicStepSeconds:
      typeof raw.dynamicStepSeconds === 'number' ? clampStepSec(raw.dynamicStepSeconds) : undefined,
    dynamicDepth:
      typeof raw.dynamicDepth === 'number' ? clampPercent(raw.dynamicDepth, 0, 100) : undefined,
    dynamicSpectrumMode:
      raw.dynamicSpectrumMode === 'ring' || raw.dynamicSpectrumMode === 'gamut'
        ? raw.dynamicSpectrumMode
        : undefined,
    dynamicBrightness:
      typeof raw.dynamicBrightness === 'number'
        ? clampPercent(raw.dynamicBrightness, 1, 100)
        : undefined,
  };
}

export function loadPersistedState(): PersistedAppState {
  if (typeof window === 'undefined') return { ...DEFAULT_APP_STATE };

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_STATE };

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_APP_STATE };

    const prevSchema = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 5;
    const legacyTheme: AppTheme = parsed.theme === 'light' ? 'light' : 'dark';
    const legacyOled = typeof parsed.oledNightMode === 'boolean' ? parsed.oledNightMode : false;
    const themeId: AppThemeId = VALID_THEME_IDS.includes(parsed.themeId as AppThemeId)
      ? (parsed.themeId as AppThemeId)
      : legacyOled
        ? 'oled'
        : legacyTheme === 'light'
          ? 'ceramic'
          : 'obsidian';
    const theme: AppTheme = themeIdToBaseTheme(themeId);
    const oledNightMode = themeId === 'oled';

    const accentMode: AppAccentMode = VALID_ACCENT_MODES.includes(
      parsed.accentMode as AppAccentMode,
    )
      ? (parsed.accentMode as AppAccentMode)
      : 'live';
    const domeIntensity: DomeIntensity = VALID_DOME_INTENSITIES.includes(
      parsed.domeIntensity as DomeIntensity,
    )
      ? (parsed.domeIntensity as DomeIntensity)
      : 'subtle';
    const arcStyle: ArcStyle = VALID_ARC_STYLES.includes(parsed.arcStyle as ArcStyle)
      ? (parsed.arcStyle as ArcStyle)
      : 'classic';
    const customStripName =
      typeof parsed.customStripName === 'string' ? parsed.customStripName.trim().slice(0, 28) : '';
    const showColorCode = typeof parsed.showColorCode === 'boolean' ? parsed.showColorCode : false;
    const startTab: StartTabPref = VALID_START_TABS.includes(parsed.startTab as StartTabPref)
      ? (parsed.startTab as StartTabPref)
      : 'last';
    const lastDockTab: DockTabId = VALID_DOCK_TABS.includes(parsed.lastDockTab as DockTabId)
      ? (parsed.lastDockTab as DockTabId)
      : 'light';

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
    // Сохраняем custom-dynamic при перезапуске (не сбрасываем Динамику в статику!); музыка и циркад стартуют безопасно
    const mode: StripMode =
      parsedMode === 'music' || parsedMode === 'circadian' ? 'static' : parsedMode;

    let calibration: LedCalibrationConfig = {
      profile: DEFAULT_CALIBRATION_CONFIG.profile,
      balance: { ...DEFAULT_CALIBRATION_CONFIG.balance },
      staticDimming: 'software',
      turnOnFloorG: DEFAULT_TURN_ON_FLOOR_G,
      turnOnFloorB: DEFAULT_TURN_ON_FLOOR_B,
    };
    if (isRecord(parsed.calibration)) {
      const savedProfile: LedCalibrationProfile = VALID_CAL_PROFILES.includes(
        parsed.calibration.profile as LedCalibrationProfile,
      )
        ? (parsed.calibration.profile as LedCalibrationProfile)
        : 'grisard-rgb';
      // При миграции на v1.8.4 (schemaVersion < 8) автоматически включаем откалиброванный профиль «Ореол 20м» (G=8, B=9, software)
      const profile: LedCalibrationProfile = prevSchema >= 8 ? savedProfile : 'grisard-rgb';
      const bal = isRecord(parsed.calibration.balance) ? parsed.calibration.balance : {};
      const staticDimming =
        prevSchema >= 8
          ? parsed.calibration.staticDimming === 'hardware'
            ? 'hardware'
            : 'software'
          : 'software';
      const turnOnFloorG =
        prevSchema >= 8
          ? clampPercent(
              typeof parsed.calibration.turnOnFloorG === 'number'
                ? parsed.calibration.turnOnFloorG
                : DEFAULT_TURN_ON_FLOOR_G,
              MIN_TURN_ON_FLOOR,
              MAX_TURN_ON_FLOOR,
            )
          : DEFAULT_TURN_ON_FLOOR_G;
      const turnOnFloorB =
        prevSchema >= 8
          ? clampPercent(
              typeof parsed.calibration.turnOnFloorB === 'number'
                ? parsed.calibration.turnOnFloorB
                : DEFAULT_TURN_ON_FLOOR_B,
              MIN_TURN_ON_FLOOR,
              MAX_TURN_ON_FLOOR,
            )
          : DEFAULT_TURN_ON_FLOOR_B;
      calibration = {
        profile,
        balance: {
          r: clampPercent(typeof bal.r === 'number' ? bal.r : 100, 50, 100),
          g: clampPercent(typeof bal.g === 'number' ? bal.g : 100, 50, 100),
          b: clampPercent(typeof bal.b === 'number' ? bal.b : 100, 50, 100),
        },
        staticDimming,
        turnOnFloorG,
        turnOnFloorB,
      };
    }

    const dynamicSpectrumMode: SpectrumSubMode =
      parsed.dynamicSpectrumMode === 'chip'
        ? 'chip'
        : parsed.dynamicSpectrumMode === 'ring'
          ? 'ring'
          : 'gamut';

    const dynamicChipStyle: ChipSpectrumStyle =
      parsed.dynamicChipStyle === 'rainbow-step'
        ? 'rainbow-step'
        : parsed.dynamicChipStyle === 'soft-breath'
          ? 'soft-breath'
          : 'smooth-rgb';

    const savedTransitionSpeed: TransitionSpeedMode = VALID_TRANSITION_SPEEDS.includes(
      parsed.transitionSpeed as TransitionSpeedMode,
    )
      ? (parsed.transitionSpeed as TransitionSpeedMode)
      : 'silk';
    // Мягкая миграция v1.9.0: прошлый дефолт 'smooth' переводится на новый флагманский 'silk'
    const transitionSpeed: TransitionSpeedMode =
      prevSchema < 9 && savedTransitionSpeed === 'smooth' ? 'silk' : savedTransitionSpeed;

    const streamSmoothness: StreamSmoothnessMode = VALID_SMOOTHNESS.includes(
      parsed.streamSmoothness as StreamSmoothnessMode,
    )
      ? (parsed.streamSmoothness as StreamSmoothnessMode)
      : 'ultra';

    const dynamicSource: 'custom' | 'hardware' =
      parsed.dynamicSource === 'hardware' ? 'hardware' : 'custom';

    const dynamicColors = sanitizeColorListUnlimited(parsed.dynamicColors);
    const safeDynamicColors =
      dynamicColors.length >= 2 ? dynamicColors : [...BUILTIN_DYNAMIC_PRESETS[0].colors];

    const dynamicStyle: DynamicTransitionStyle = VALID_DYNAMIC_STYLES.includes(
      parsed.dynamicStyle as DynamicTransitionStyle,
    )
      ? (parsed.dynamicStyle as DynamicTransitionStyle)
      : 'crossfade';

    const dynamicStepSeconds = clampStepSec(parsed.dynamicStepSeconds, 4.0);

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
        const cols = sanitizeColorListUnlimited(item.colors);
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
          colors: cols,
          style: st,
          stepSeconds: clampStepSec(item.stepSeconds, 4.0),
          depth: clampPercent(typeof item.depth === 'number' ? item.depth : 72, 0, 100),
          brightness: clampPercent(
            typeof item.brightness === 'number' ? item.brightness : 82,
            1,
            100,
          ),
        });
      }
    }

    const moments: RoomMoment[] = [];
    if (Array.isArray(parsed.moments)) {
      for (const item of parsed.moments) {
        if (!isRecord(item) || !isRecord(item.color)) continue;
        const mMode =
          item.mode === 'custom-dynamic' || item.mode === 'music' ? item.mode : 'static';
        const dCols = sanitizeColorListUnlimited(item.dynamicColors);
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
          dynamicColors: dCols.length >= 2 ? dCols : undefined,
          dynamicStyle: VALID_DYNAMIC_STYLES.includes(item.dynamicStyle as DynamicTransitionStyle)
            ? (item.dynamicStyle as DynamicTransitionStyle)
            : undefined,
          dynamicStepSeconds:
            typeof item.dynamicStepSeconds === 'number'
              ? clampStepSec(item.dynamicStepSeconds)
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
        if (moments.length >= 24) break;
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

    const musicBaseMode: MusicBaseMode = VALID_MUSIC_BASE_MODES.includes(
      parsed.musicBaseMode as MusicBaseMode,
    )
      ? (parsed.musicBaseMode as MusicBaseMode)
      : 'inherit';

    const musicBackdrop = sanitizeMusicBackdrop(parsed.musicBackdrop);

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

    const legacyHaptics = typeof parsed.hapticsEnabled === 'boolean' ? parsed.hapticsEnabled : true;
    const hapticLevel: HapticLevel = VALID_HAPTIC_LEVELS.includes(parsed.hapticLevel as HapticLevel)
      ? (parsed.hapticLevel as HapticLevel)
      : legacyHaptics
        ? 'soft'
        : 'off';
    const hapticsEnabled = hapticLevel !== 'off';

    const backgroundModeEnabled =
      typeof parsed.backgroundModeEnabled === 'boolean' ? parsed.backgroundModeEnabled : true;

    return {
      schemaVersion: 9,
      theme,
      oledNightMode,
      themeId,
      accentMode,
      domeIntensity,
      arcStyle,
      customStripName,
      showColorCode,
      startTab,
      lastDockTab,
      hapticLevel,
      power,
      color,
      brightness,
      mode,
      speed,
      calibration,
      transitionSpeed,
      streamSmoothness,
      dynamicSource,
      dynamicColors: safeDynamicColors,
      dynamicStyle,
      dynamicSpectrumMode,
      dynamicChipStyle,
      dynamicStepSeconds,
      dynamicDepth,
      dynamicBrightness,
      savedDynamicPresets,
      musicSource,
      musicSubMode,
      musicBaseMode,
      musicBackdrop,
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
