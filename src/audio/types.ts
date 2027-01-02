import type { DynamicTransitionStyle, RgbColor, SpectrumSubMode } from '../ble/types';

/**
 * 4 режима аудио-реакции поверх текущей базы (v1.7.0):
 * — `pulse`  (Пульс): базовый цвет или эффект идёт, бит добавляет вспышку яркости;
 * — `rhythm` (Шаг на бите): каждый чёткий бит плавно переводит цвет к следующему в цепочке;
 * — `boost`  (Разгон): активный эффект Динамики плавно ускоряется на битах/дропах;
 * — `flow`   (Поток): бархатное дыхание яркости базы синхронно с громкостью трека.
 */
export type MusicSubMode = 'pulse' | 'rhythm' | 'boost' | 'flow';

/** Цветовая база музыкального режима: наследование активного режима, свой цвет или эффект Динамики */
export type MusicBaseMode = 'inherit' | 'color' | 'dynamic';

export type MusicPaletteId = 'swatches' | 'vinyl' | 'club' | 'contrast';

/** Снимок режима, из которого пользователь перешёл во вкладку «Музыка» */
export interface MusicBackdrop {
  sourceTab: 'light' | 'dynamic' | 'scenes';
  kind: 'static' | 'scene' | 'dynamic';
  label: string;
  color: RgbColor;
  brightness: number;
  dynamicColors?: string[];
  dynamicStyle?: DynamicTransitionStyle;
  dynamicStepSeconds?: number;
  dynamicDepth?: number;
  dynamicSpectrumMode?: SpectrumSubMode;
  dynamicBrightness?: number;
}

/** Частотный акцент музыкального детектора */
export type MusicFrequencyFocus = 'beat' | 'balance' | 'voice' | 'spectrum';

/** Гибкие настройки отклика ленты под музыку и голос */
export interface MusicTuningConfig {
  /** Частотный акцент: Бит (35–140 Гц), Баланс, Голос (180–2600 Гц), Спектр (+ 2600–8000 Гц) */
  focus: MusicFrequencyFocus;
  /** Резкость удара (0..100): 0 = мягкий спад ~400 мс, 100 = сухой хлёсткий удар ~95 мс */
  punch: number;
  /** Минимальная яркость в паузах (0..60%): 0 = полное затемнение между битами */
  floor: number;
  /** Минимальный интервал между ударами (85..260 мс): меньше = частые, больше = только главные доли */
  cooldownMs: number;
  /** Вайб громкости (0..100%, v1.9.0): 0 = всегда до 100%, 70 = сбалансированный живой вайб, 100 = макс. контраст тихо ↔ дроп */
  vibeDepth: number;
}

export const DEFAULT_MUSIC_TUNING: MusicTuningConfig = {
  focus: 'balance',
  punch: 60,
  floor: 18,
  cooldownMs: 145,
  vibeDepth: 70,
};

export interface MusicTuningPreset {
  id: 'club-beat' | 'evening-chill' | 'vocal';
  label: string;
  tuning: MusicTuningConfig;
}

export const MUSIC_TUNING_PRESETS: readonly MusicTuningPreset[] = [
  {
    id: 'club-beat',
    label: 'Клуб / Бит',
    tuning: { focus: 'beat', punch: 85, floor: 5, cooldownMs: 130, vibeDepth: 85 },
  },
  {
    id: 'evening-chill',
    label: 'Вечер / Чилл',
    tuning: { focus: 'balance', punch: 30, floor: 30, cooldownMs: 185, vibeDepth: 65 },
  },
  {
    id: 'vocal',
    label: 'Голос',
    tuning: { focus: 'voice', punch: 60, floor: 15, cooldownMs: 135, vibeDepth: 55 },
  },
] as const;

export const MUSIC_FOCUS_OPTIONS: readonly {
  id: MusicFrequencyFocus;
  label: string;
  hint: string;
}[] = [
  { id: 'beat', label: 'Бит', hint: 'Суб-бас и бочка 35–140 Гц' },
  { id: 'balance', label: 'Баланс', hint: 'Бас и нижняя середина' },
  { id: 'voice', label: 'Голос', hint: 'Вокал и речь 180–2600 Гц' },
  { id: 'spectrum', label: 'Спектр', hint: 'Вся энергия трека до 8 кГц' },
] as const;

/** Источник звука в музыкальном режиме: Устройство (по умолчанию) или Микрофон */
export type AudioSourceKind = 'device' | 'microphone';

/** Реальный активный канал захвата */
export type AudioCaptureChannel =
  'visualizer' | 'playbackCapture' | 'nativeMicrophone' | 'microphone' | 'demo';

export type AudioPermissionState = 'idle' | 'requesting' | 'granted' | 'denied' | 'unsupported';

export type AudioStreamHealth = 'idle' | 'active' | 'silent' | 'restarting';

export interface MusicPaletteMeta {
  id: MusicPaletteId;
  label: string;
  colors: readonly RgbColor[];
}

export const MUSIC_PALETTES: Record<MusicPaletteId, MusicPaletteMeta> = {
  swatches: {
    id: 'swatches',
    label: 'Свои',
    colors: [
      { r: 255, g: 225, b: 179 },
      { r: 255, g: 122, b: 20 },
      { r: 36, g: 107, b: 255 },
      { r: 142, g: 61, b: 255 },
      { r: 0, g: 207, b: 213 },
      { r: 46, g: 229, b: 157 },
    ],
  },
  vinyl: {
    id: 'vinyl',
    label: 'Тёплый винил',
    colors: [
      { r: 245, g: 168, b: 76 },
      { r: 217, g: 104, b: 70 },
      { r: 184, g: 59, b: 94 },
      { r: 255, g: 210, b: 138 },
    ],
  },
  club: {
    id: 'club',
    label: 'Холодный клуб',
    colors: [
      { r: 45, g: 107, b: 255 },
      { r: 124, g: 77, b: 255 },
      { r: 0, g: 184, b: 196 },
      { r: 220, g: 238, b: 255 },
    ],
  },
  contrast: {
    id: 'contrast',
    label: 'Контраст',
    colors: [
      { r: 240, g: 56, b: 56 },
      { r: 255, g: 228, b: 189 },
      { r: 59, g: 91, b: 255 },
      { r: 36, g: 217, b: 144 },
    ],
  },
};

export const MUSIC_PALETTE_LIST: readonly MusicPaletteMeta[] = [
  MUSIC_PALETTES.swatches,
  MUSIC_PALETTES.vinyl,
  MUSIC_PALETTES.club,
  MUSIC_PALETTES.contrast,
];

export interface BeatDetectorOutput {
  /** Общий нормализованный уровень громкости 0..1 */
  level: number;
  /** Текущая энергия драйвера (по выбранному фокусу частот), 0..1 */
  bassEnergy: number;
  /** Адаптивный порог срабатывания бита, 0..1 */
  threshold: number;
  /** Плавная огибающая атаки/спада бита, 0..1 */
  envelope: number;
  /** Макро-громкость трека относительно долгоживущего пика дропа, 0..1 (v1.9.0) */
  vibeEnergy: number;
  /** Итоговый коэффициент Вайба [0.18..1.00] с учётом vibeDepth (управляет потолком яркости и скоростью) */
  vibeFactor: number;
  /** Флаг срабатывания чёткого удара на текущем кадре */
  isBeat: boolean;
}

export interface AudioLiveFrame extends BeatDetectorOutput {
  timestamp: number;
  activeColor: RgbColor;
  targetBrightness: number;
  source: AudioSourceKind;
  channel: AudioCaptureChannel;
}

export interface AudioEngineSnapshot {
  running: boolean;
  source: AudioSourceKind;
  channel: AudioCaptureChannel;
  permission: AudioPermissionState;
  error: string | null;
  silenceHint: boolean;
  subMode: MusicSubMode;
  baseMode: MusicBaseMode;
  backdropLabel: string;
  palette: MusicPaletteId;
  sensitivity: number;
  tuning: MusicTuningConfig;
  beatsDetected: number;
  packetsSent: number;
  packetsSkippedByDeadband: number;
  /** true, если активен нативный фоновый Foreground Service */
  backgroundActive: boolean;
  /** Живой статус аудиопотока (для диагностики в DeviceSheet) */
  streamStatus: AudioStreamHealth;
  /** Число автоперезапусков аудиопотока watchdog-ом */
  audioRestarts: number;
}
