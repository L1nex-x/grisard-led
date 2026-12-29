import { AlertCircle, Mic, Radio, SlidersHorizontal, Smartphone } from 'lucide-react';
import { memo } from 'react';
import {
  type AudioEngineSnapshot,
  type AudioSourceKind,
  MUSIC_PALETTE_LIST,
  type MusicPaletteId,
  type MusicSubMode,
} from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { isNativeAndroid } from '../utils/native';
import { BrightnessBar } from './BrightnessBar';
import { LightHorizonCanvas } from './LightHorizonCanvas';

interface MusicPanelProps {
  audio: AudioEngineSnapshot;
  selectedSource: AudioSourceKind;
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  dimmed: boolean;
  onChangeSource: (source: AudioSourceKind) => void;
  onChangeSubMode: (subMode: MusicSubMode) => void;
  onChangePalette: (palette: MusicPaletteId) => void;
  onDragSensitivity: (value: number) => void;
  onCommitSensitivity: (value: number) => void;
  onRetrySource: () => void;
  onStartPlaybackCapture: () => void;
  onStartDemoBeat: () => void;
}

const SUBMODE_OPTIONS: readonly { id: MusicSubMode; label: string }[] = [
  { id: 'pulse', label: 'Пульс' },
  { id: 'rhythm', label: 'Ритм' },
  { id: 'flow', label: 'Поток' },
] as const;

const PALETTE_SHORT_LABELS: Record<MusicPaletteId, string> = {
  swatches: 'Свои',
  vinyl: 'Винил',
  club: 'Клуб',
  contrast: 'Контраст',
};

/**
 * Контекстная панель «Музыка» (v1.1.1):
 * — Без столбиков VU и технического шума: органичный световой горизонт (LightHorizonCanvas);
 * — По умолчанию слушает внутренний звук Android-устройства («Устройство»), резерв «Микрофон»;
 * — 0 рамок-клеток, мягкая тональная карточка и монолитный бар чувствительности.
 */
export const MusicPanel = memo(function MusicPanel({
  audio,
  selectedSource,
  theme,
  color,
  power,
  dimmed,
  onChangeSource,
  onChangeSubMode,
  onChangePalette,
  onDragSensitivity,
  onCommitSensitivity,
  onRetrySource,
  onStartPlaybackCapture,
  onStartDemoBeat,
}: MusicPanelProps) {
  const hasErrorBanner =
    !audio.running && (audio.permission === 'denied' || audio.permission === 'unsupported');
  const nativeAndroid = isNativeAndroid();

  return (
    <section
      data-testid="music-panel"
      aria-label="Синхронизация с музыкой"
      className="animate-reveal space-y-2.5 rounded-[22px] bg-surface p-3"
    >
      {/* Верхняя строка: подрежимы (Пульс / Ритм / Поток) + компактный переключатель источника */}
      <div className="flex items-center justify-between gap-2">
        <fieldset className="m-0 inline-grid flex-1 grid-cols-3 rounded-[12px] border-0 bg-canvas/55 p-0.5">
          <legend className="sr-only">Подрежим музыкального отклика</legend>
          {SUBMODE_OPTIONS.map((item) => {
            const active = audio.subMode === item.id;
            return (
              <label
                key={item.id}
                data-testid={`music-submode-${item.id}`}
                className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-[10px] text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                  active ? 'bg-surface-2 font-semibold text-ink' : 'font-medium text-ink-muted'
                }`}
              >
                <input
                  type="radio"
                  name="music-submode"
                  value={item.id}
                  checked={active}
                  onChange={() => onChangeSubMode(item.id)}
                  className="sr-only"
                />
                <span>{item.label}</span>
              </label>
            );
          })}
        </fieldset>

        <fieldset
          data-testid="music-source-switch"
          className="m-0 inline-grid shrink-0 grid-cols-2 rounded-[12px] border-0 bg-canvas/55 p-0.5"
        >
          <legend className="sr-only">Источник звука</legend>
          <label
            data-testid="music-source-device"
            title="Звук устройства"
            className={`pressable flex h-8 cursor-pointer items-center gap-1 rounded-[10px] px-2 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
              selectedSource === 'device'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-medium text-ink-muted'
            }`}
          >
            <input
              type="radio"
              name="music-source"
              value="device"
              checked={selectedSource === 'device'}
              onChange={() => onChangeSource('device')}
              className="sr-only"
            />
            <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Звук</span>
          </label>
          <label
            data-testid="music-source-microphone"
            title="Микрофон"
            className={`pressable flex h-8 cursor-pointer items-center gap-1 rounded-[10px] px-2 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
              selectedSource === 'microphone'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-medium text-ink-muted'
            }`}
          >
            <input
              type="radio"
              name="music-source"
              value="microphone"
              checked={selectedSource === 'microphone'}
              onChange={() => onChangeSource('microphone')}
              className="sr-only"
            />
            <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Мик</span>
          </label>
        </fieldset>
      </div>

      {hasErrorBanner ? (
        <div
          data-testid="music-permission-banner"
          className="animate-reveal space-y-2.5 rounded-[16px] bg-surface-2 p-3"
        >
          <div className="flex items-start gap-2">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-accent-bright"
              aria-hidden="true"
            />
            <p className="text-[13px] leading-snug text-ink-muted">
              {audio.error ??
                (selectedSource === 'device'
                  ? 'Нужно разрешение аудио, чтобы приложение считывало музыку с устройства.'
                  : 'Нужен доступ к микрофону, чтобы лента реагировала на внешнюю колонку.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="retry-mic-button"
              onClick={onRetrySource}
              className="btn-primary inline-flex h-9 flex-1 items-center justify-center rounded-[12px] px-3 text-[13px] font-semibold"
            >
              Повторить
            </button>
            {selectedSource === 'device' && nativeAndroid ? (
              <button
                type="button"
                data-testid="playback-capture-button"
                onClick={onStartPlaybackCapture}
                className="btn-tonal inline-flex h-9 items-center justify-center gap-1 rounded-[12px] px-3 text-[13px] font-semibold"
              >
                <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                Захват
              </button>
            ) : null}
            <button
              type="button"
              data-testid="fallback-demo-beat-button"
              onClick={onStartDemoBeat}
              className="btn-tonal inline-flex h-9 items-center justify-center rounded-[12px] px-3 text-[13px] font-semibold"
            >
              Тест ритма
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Живой органичный световой горизонт в цвете ленты (0 столбиков, 0 blur) */}
          <LightHorizonCanvas theme={theme} color={color} power={power} />

          {/* Подсказка при DRM-тишине на Android */}
          {audio.silenceHint && selectedSource === 'device' ? (
            <div
              data-testid="music-silence-hint"
              className="animate-reveal space-y-2 rounded-[14px] bg-surface-2 p-2.5 text-[13px] text-ink-muted"
            >
              <p className="leading-snug">
                Плеер ограничивает захват звука. Можно переключить на микрофон или режим захвата.
              </p>
              <div className="flex items-center gap-2">
                {nativeAndroid && audio.channel !== 'playbackCapture' ? (
                  <button
                    type="button"
                    data-testid="switch-playback-capture"
                    onClick={onStartPlaybackCapture}
                    className="btn-primary h-8 flex-1 rounded-[10px] px-2.5 text-[13px] font-semibold"
                  >
                    Захват аудио
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="switch-to-mic-hint"
                  onClick={() => onChangeSource('microphone')}
                  className="btn-tonal h-8 flex-1 rounded-[10px] px-2.5 text-[13px] font-semibold"
                >
                  Микрофон
                </button>
              </div>
            </div>
          ) : null}

          {/* Палитры в подрежиме «Ритм» */}
          {audio.subMode === 'rhythm' ? (
            <fieldset
              data-testid="music-palette-strip"
              className="animate-reveal m-0 grid grid-cols-4 gap-1 rounded-[12px] border-0 bg-canvas/55 p-0.5"
            >
              <legend className="sr-only">Палитра для режима Ритм</legend>
              {MUSIC_PALETTE_LIST.map((pal) => {
                const active = audio.palette === pal.id;
                return (
                  <label
                    key={pal.id}
                    data-testid={`music-palette-${pal.id}`}
                    aria-label={pal.label}
                    className={`pressable flex h-7 cursor-pointer items-center justify-center rounded-[10px] px-1 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                      active
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-medium text-ink-muted'
                    }`}
                  >
                    <input
                      type="radio"
                      name="music-palette"
                      value={pal.id}
                      checked={active}
                      onChange={() => onChangePalette(pal.id)}
                      className="sr-only"
                    />
                    <span className="truncate">{PALETTE_SHORT_LABELS[pal.id]}</span>
                  </label>
                );
              })}
            </fieldset>
          ) : null}

          <BrightnessBar
            label="Чувствительность"
            value={audio.sensitivity}
            min={1}
            max={100}
            icon={SlidersHorizontal}
            testId="sensitivity-slider"
            compact
            dimmed={dimmed}
            onDrag={onDragSensitivity}
            onCommit={onCommitSensitivity}
          />
        </>
      )}
    </section>
  );
});
