import {
  AlertCircle,
  Layers,
  Mic,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
} from 'lucide-react';
import { memo } from 'react';
import {
  type AudioEngineSnapshot,
  type AudioSourceKind,
  MUSIC_FOCUS_OPTIONS,
  type MusicBackdrop,
  type MusicBaseMode,
  type MusicSubMode,
} from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { rgbToHex } from '../utils/colorMath';
import { isNativeAndroid } from '../utils/native';
import { LightHorizonCanvas } from './LightHorizonCanvas';
import { PrecisionSlider } from './PrecisionSlider';

interface MusicPanelProps {
  audio: AudioEngineSnapshot;
  selectedSource: AudioSourceKind;
  baseMode: MusicBaseMode;
  backdrop: MusicBackdrop | null;
  dynamicColorsCount: number;
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  dimmed: boolean;
  active?: boolean;
  onChangeSource: (source: AudioSourceKind) => void;
  onChangeSubMode: (subMode: MusicSubMode) => void;
  onRestoreBackdrop: () => void;
  onOpenMusicStudio: () => void;
  onDragSensitivity: (value: number) => void;
  onCommitSensitivity: (value: number) => void;
  onRetrySource: () => void;
  onStartPlaybackCapture: () => void;
  onStartDemoBeat: () => void;
  onOpenTuningSheet: () => void;
}

const SUBMODE_OPTIONS: readonly { id: MusicSubMode; label: string }[] = [
  { id: 'pulse', label: 'Пульс' },
  { id: 'rhythm', label: 'Шаг' },
  { id: 'boost', label: 'Разгон' },
  { id: 'flow', label: 'Поток' },
] as const;

/**
 * Студийная консоль «Музыка» v1.7.0 («Monolith Dial», строгая посадка в 390×844):
 * — 4 реакции поверх активного режима (Пульс / Шаг / Разгон / Поток) + компактный источник Звук/Мик;
 * — 1-строчный бар «База» с отображением унаследованного режима (Цвет / Сцена / Эффект на ∞ цветов)
 *   и мгновенным возвратом или открытием Студии прямо из Музыки.
 */
export const MusicPanel = memo(function MusicPanel({
  audio,
  selectedSource,
  baseMode,
  backdrop,
  dynamicColorsCount,
  theme,
  color,
  power,
  dimmed,
  active = true,
  onChangeSource,
  onChangeSubMode,
  onRestoreBackdrop,
  onOpenMusicStudio,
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

  const canRestoreInherited =
    baseMode === 'color' && backdrop !== null && backdrop.kind !== 'static';
  const baseDotColor =
    baseMode === 'dynamic'
      ? 'var(--accent)'
      : backdrop && baseMode === 'inherit'
        ? rgbToHex(backdrop.color)
        : rgbToHex(color);

  const baseDisplayLabel =
    baseMode === 'color'
      ? 'Свой цвет'
      : baseMode === 'dynamic'
        ? `Эффект · ${dynamicColorsCount} цв.`
        : audio.backdropLabel || backdrop?.label || 'Текущий режим';

  return (
    <section
      data-testid="music-panel"
      aria-label="Синхронизация с музыкой"
      className="flex w-full flex-col gap-2.5"
      style={{ contain: 'layout style' }}
    >
      {/* Верхняя строка: 4 режима реакции (Пульс / Шаг / Разгон / Поток) + компактный источник */}
      <div className="flex items-center justify-between gap-1.5">
        <div
          role="tablist"
          aria-label="Режим музыкальной реакции"
          className="inline-grid min-w-0 flex-1 grid-cols-4 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/65"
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
                className={`pressable flex h-8 cursor-pointer items-center justify-center px-1 text-[12.5px] ${
                  isSelected
                    ? 'bg-accent-soft font-semibold text-accent-bright'
                    : 'font-normal text-ink-muted'
                }`}
              >
                <span className="truncate">{item.label}</span>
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
            aria-label="Звук устройства"
            title="Звук устройства"
            onClick={() => onChangeSource('device')}
            className={`pressable flex h-8 w-8 cursor-pointer items-center justify-center ${
              selectedSource === 'device' ? 'bg-accent-soft text-accent-bright' : 'text-ink-muted'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedSource === 'microphone'}
            data-testid="music-source-microphone"
            aria-label="Микрофон"
            title="Микрофон"
            onClick={() => onChangeSource('microphone')}
            className={`pressable flex h-8 w-8 cursor-pointer items-center justify-center ${
              selectedSource === 'microphone'
                ? 'bg-accent-soft text-accent-bright'
                : 'text-ink-muted'
            }`}
          >
            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 1-строчная панель цветовой базы (унаследованный режим / возврат в 1 тап / Студия) */}
      <div
        data-testid="music-backdrop-bar"
        className="flex items-center justify-between gap-2 rounded-[8px] border border-line bg-surface/55 px-2.5 py-1.5"
      >
        <button
          type="button"
          data-testid="music-backdrop-chip"
          onClick={canRestoreInherited ? onRestoreBackdrop : onOpenTuningSheet}
          className="pressable flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          title={
            canRestoreInherited
              ? `Вернуть унаследованную базу: ${backdrop?.label ?? ''}`
              : 'Настроить базу музыки'
          }
        >
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: baseDotColor }}
          />
          <span className="truncate text-[12.5px] font-medium text-ink">
            {canRestoreInherited ? (
              <>
                <span className="text-ink-muted">Свой цвет · </span>
                <span className="text-accent-bright">вернуть {backdrop?.label}</span>
              </>
            ) : (
              <>
                <span className="text-ink-muted">База: </span>
                <span>{baseDisplayLabel}</span>
              </>
            )}
          </span>
          {canRestoreInherited ? (
            <RotateCcw className="h-3 w-3 shrink-0 text-accent-bright" aria-hidden="true" />
          ) : null}
        </button>

        <button
          type="button"
          data-testid="music-open-studio-button"
          onClick={onOpenMusicStudio}
          className="pressable inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] bg-accent-soft px-2 text-[12px] font-semibold text-accent-bright"
        >
          <Layers className="h-3 w-3" aria-hidden="true" />
          <span>Эффект</span>
        </button>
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
              title="Настройка базы, ритма, резкости и пауз"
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
