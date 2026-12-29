import { AlertCircle, Mic, Radio, SlidersHorizontal, Smartphone } from 'lucide-react';
import { memo } from 'react';
import {
  type AudioEngineSnapshot,
  type AudioSourceKind,
  MUSIC_FOCUS_OPTIONS,
  MUSIC_PALETTE_LIST,
  type MusicPaletteId,
  type MusicSubMode,
} from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { isNativeAndroid } from '../utils/native';
import { LightHorizonCanvas } from './LightHorizonCanvas';
import { PrecisionSlider } from './PrecisionSlider';

interface MusicPanelProps {
  audio: AudioEngineSnapshot;
  selectedSource: AudioSourceKind;
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  dimmed: boolean;
  active?: boolean;
  onChangeSource: (source: AudioSourceKind) => void;
  onChangeSubMode: (subMode: MusicSubMode) => void;
  onChangePalette: (palette: MusicPaletteId) => void;
  onDragSensitivity: (value: number) => void;
  onCommitSensitivity: (value: number) => void;
  onRetrySource: () => void;
  onStartPlaybackCapture: () => void;
  onStartDemoBeat: () => void;
  onOpenTuningSheet: () => void;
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
 * Бескаркасная студийная консоль «Музыка» v1.3.0:
 * — Разделена чёткими 1px линиями без серой коробки-карточки;
 * — Широкий органический световой горизонт (LightHorizonCanvas) + плоский фейдер «Чувствительность».
 */
export const MusicPanel = memo(function MusicPanel({
  audio,
  selectedSource,
  theme,
  color,
  power,
  dimmed,
  active = true,
  onChangeSource,
  onChangeSubMode,
  onChangePalette,
  onDragSensitivity,
  onCommitSensitivity,
  onRetrySource,
  onStartPlaybackCapture,
  onStartDemoBeat,
  onOpenTuningSheet,
}: MusicPanelProps) {
  const hasErrorBanner =
    !audio.running && (audio.permission === 'denied' || audio.permission === 'unsupported');
  const nativeAndroid = isNativeAndroid();
  const focusLabel =
    MUSIC_FOCUS_OPTIONS.find((opt) => opt.id === audio.tuning.focus)?.label ?? 'Баланс';

  return (
    <section
      data-testid="music-panel"
      aria-label="Синхронизация с музыкой"
      className="flex w-full flex-col gap-3"
      style={{ contain: 'layout style' }}
    >
      {/* Верхняя строка: подрежимы (Пульс / Ритм / Поток) + источник (Звук / Мик) */}
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Подрежим музыкального отклика"
          className="inline-grid flex-1 grid-cols-3 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/65"
        >
          {SUBMODE_OPTIONS.map((item) => {
            const isSelected = audio.subMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`music-submode-${item.id}`}
                onClick={() => onChangeSubMode(item.id)}
                className={`pressable flex h-8 cursor-pointer items-center justify-center text-[13px] ${
                  isSelected
                    ? 'bg-accent-soft font-semibold text-accent-bright'
                    : 'font-normal text-ink-muted'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div
          role="tablist"
          aria-label="Источник звука"
          data-testid="music-source-switch"
          className="inline-grid shrink-0 grid-cols-2 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/65"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedSource === 'device'}
            data-testid="music-source-device"
            title="Звук устройства"
            onClick={() => onChangeSource('device')}
            className={`pressable flex h-8 cursor-pointer items-center gap-1 px-2.5 text-[13px] ${
              selectedSource === 'device'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-normal text-ink-muted'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Звук</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedSource === 'microphone'}
            data-testid="music-source-microphone"
            title="Микрофон"
            onClick={() => onChangeSource('microphone')}
            className={`pressable flex h-8 cursor-pointer items-center gap-1 px-2.5 text-[13px] ${
              selectedSource === 'microphone'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-normal text-ink-muted'
            }`}
          >
            <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Мик</span>
          </button>
        </div>
      </div>

      {hasErrorBanner ? (
        <div
          data-testid="music-permission-banner"
          className="space-y-2.5 rounded-[10px] border border-line bg-surface p-3"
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
              className="btn-primary inline-flex h-9 flex-1 items-center justify-center rounded-[8px] px-3 text-[13px] font-semibold"
            >
              Повторить
            </button>
            {selectedSource === 'device' && nativeAndroid ? (
              <button
                type="button"
                data-testid="playback-capture-button"
                onClick={onStartPlaybackCapture}
                className="btn-tonal inline-flex h-9 items-center justify-center gap-1 rounded-[8px] px-3 text-[13px] font-semibold"
              >
                <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                Захват
              </button>
            ) : null}
            <button
              type="button"
              data-testid="fallback-demo-beat-button"
              onClick={onStartDemoBeat}
              className="btn-tonal inline-flex h-9 items-center justify-center rounded-[8px] px-3 text-[13px] font-semibold"
            >
              Тест ритма
            </button>
          </div>
        </div>
      ) : (
        <>
          <LightHorizonCanvas theme={theme} color={color} power={power} active={active} />

          {audio.silenceHint && selectedSource === 'device' ? (
            <div
              data-testid="music-silence-hint"
              className="space-y-2 rounded-[10px] border border-line bg-surface p-2.5 text-[13px] text-ink-muted"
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
                    className="btn-primary h-8 flex-1 rounded-[8px] px-2.5 text-[13px] font-semibold"
                  >
                    Захват аудио
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="switch-to-mic-hint"
                  onClick={() => onChangeSource('microphone')}
                  className="btn-tonal h-8 flex-1 rounded-[8px] px-2.5 text-[13px] font-semibold"
                >
                  Микрофон
                </button>
              </div>
            </div>
          ) : null}

          {audio.subMode === 'rhythm' ? (
            <div
              role="tablist"
              aria-label="Палитра для режима Ритм"
              data-testid="music-palette-strip"
              className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/60"
            >
              {MUSIC_PALETTE_LIST.map((pal) => {
                const isSelected = audio.palette === pal.id;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    data-testid={`music-palette-${pal.id}`}
                    aria-label={pal.label}
                    onClick={() => onChangePalette(pal.id)}
                    className={`pressable flex h-7 cursor-pointer items-center justify-center px-1 text-[13px] ${
                      isSelected
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-normal text-ink-muted'
                    }`}
                  >
                    <span className="truncate">{PALETTE_SHORT_LABELS[pal.id]}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="flex items-end gap-2.5">
            <div className="min-w-0 flex-1">
              <PrecisionSlider
                label="Чувствительность"
                value={audio.sensitivity}
                min={1}
                max={100}
                testId="sensitivity-slider"
                dimmed={dimmed}
                onDrag={onDragSensitivity}
                onCommit={onCommitSensitivity}
              />
            </div>

            <button
              type="button"
              data-testid="music-tuning-button"
              onClick={onOpenTuningSheet}
              aria-label={`Тюнинг ритма: фокус ${focusLabel}`}
              title="Настройка ритма, резкости и пауз"
              className="pressable inline-flex h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-line bg-surface px-2.5 text-[13px] font-medium text-ink"
            >
              <SlidersHorizontal
                className="h-3.5 w-3.5 shrink-0 text-accent-bright"
                aria-hidden="true"
              />
              <span>{focusLabel}</span>
            </button>
          </div>
        </>
      )}
    </section>
  );
});
