import type { RgbColor } from '../ble/types';

export type MusicSubMode = 'pulse' | 'rhythm' | 'flow';

export type MusicPaletteId = 'swatches' | 'vinyl' | 'club' | 'contrast';

/** Источник звука в музыкальном режиме: Устройство (по умолчанию) или Микрофон */
export type AudioSourceKind = 'device' | 'microphone';

/** Реальный активный канал захвата */
export type AudioCaptureChannel =
  'visualizer' | 'playbackCapture' | 'nativeMicrophone' | 'microphone' | 'demo';

export type AudioPermissionState = 'idle' | 'requesting' | 'granted' | 'denied' | 'unsupported';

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
  /** Текущая энергия драйвера (суб-бас 40–160 Гц + голос 160–2500 Гц для микрофона), 0..1 */
  bassEnergy: number;
  /** Адаптивный порог срабатывания бита, 0..1 */
  threshold: number;
  /** Плавная огибающая атаки/спада бита, 0..1 */
  envelope: number;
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
  palette: MusicPaletteId;
  sensitivity: number;
  beatsDetected: number;
  packetsSent: number;
  packetsSkippedByDeadband: number;
  /** true, если активен нативный фоновый Foreground Service */
  backgroundActive: boolean;
}
