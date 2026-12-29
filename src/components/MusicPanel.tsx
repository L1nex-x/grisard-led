import { AlertCircle, Mic, Radio, SlidersHorizontal, Smartphone } from 'lucide-react';
import { memo, useRef } from 'react';
import { DEMO_BPM } from '../audio/demoBeatSynth';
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
import { TactileSlider } from './TactileSlider';
import { VuMeterCanvas } from './VuMeterCanvas';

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
 * Аппаратная консоль режима «Музыка» (появляется только в режиме Музыка).
 * По умолчанию слушает внутренний звук Android-устройства («Устройство»),
 * с быстрым переключателем на резервный «Микрофон» и подсказкой для DRM-плееров.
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
  const beatDotRef = useRef<HTMLSpanElement | null>(null);

  const channelCaption =
    audio.channel === 'demo'
      ? `Тест ${DEMO_BPM} BPM`
      : audio.channel === 'playbackCapture'
        ? 'Захват аудио'
        : audio.channel === 'visualizer'
          ? '40–160 Гц'
          : 'Микрофон';

  const hasErrorBanner =
    !audio.running && (audio.permission === 'denied' || audio.permission === 'unsupported');

  const nativeAndroid = isNativeAndroid();

  return (
    <div data-testid="music-panel" className="animate-reveal space-y-2 border-t border-line pt-2">
      {/* Верхняя приборная строка: живой LED-индикатор бита + переключатель источника [Устройство | Микрофон] */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            ref={beatDotRef}
            aria-hidden="true"
            className="h-[7px] w-[7px] shrink-0 rounded-full bg-accent-bright"
            style={{ opacity: 0.28 }}
          />
          <span
            data-testid="music-channel-caption"
            className="font-mono-tech truncate text-[13px] font-medium text-ink-muted"
          >
            {channelCaption}
          </span>
        </div>

        <fieldset
          data-testid="music-source-switch"
          className="m-0 inline-grid shrink-0 grid-cols-2 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-deck p-0"
        >
          <legend className="sr-only">Источник звука</legend>
          <label
            data-testid="music-source-device"
            className={`pressable flex h-[28px] cursor-pointer items-center gap-1 px-2 text-[13px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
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
            <span>Устройство</span>
          </label>
          <label
            data-testid="music-source-microphone"
            className={`pressable flex h-[28px] cursor-pointer items-center gap-1 px-2 text-[13px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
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
            <span>Микрофон</span>
          </label>
        </fieldset>
      </div>

      {/* Если нет доступа к выбранному источнику — спокойная карточка с действиями */}
      {hasErrorBanner ? (
        <div
          data-testid="music-permission-banner"
          className="animate-reveal space-y-2 rounded-[10px] border border-line bg-deck p-3"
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
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="retry-mic-button"
              onClick={onRetrySource}
              className="btn-primary inline-flex h-8 flex-1 items-center justify-center rounded-[8px] px-3 text-[13px] font-semibold"
            >
              Повторить
            </button>
            {selectedSource === 'device' && nativeAndroid ? (
              <button
                type="button"
                data-testid="playback-capture-button"
                onClick={onStartPlaybackCapture}
                className="btn-subtle inline-flex h-8 items-center justify-center gap-1 rounded-[8px] px-3 text-[13px] font-semibold"
              >
                <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                Захват аудио
              </button>
            ) : null}
            <button
              type="button"
              data-testid="fallback-demo-beat-button"
              onClick={onStartDemoBeat}
              className="btn-subtle inline-flex h-8 items-center justify-center rounded-[8px] px-3 text-[13px] font-semibold"
            >
              Тест 124 BPM
            </button>
          </div>
        </div>
      ) : (
        <>
          <VuMeterCanvas theme={theme} color={color} power={power} beatDotRef={beatDotRef} />

          {/* DRM / тишина более 3 секунд на Android: спокойная подсказка без модалок */}
          {audio.silenceHint && selectedSource === 'device' ? (
            <div
              data-testid="music-silence-hint"
              className="animate-reveal flex flex-col gap-1.5 rounded-[9px] border border-line bg-deck px-2.5 py-2 text-[13px] text-ink-muted"
            >
              <p className="leading-snug">
                Этот плеер блокирует захват звука. Можно переключить на Микрофон или режим Захват
                аудио.
              </p>
              <div className="flex items-center gap-1.5">
                {nativeAndroid && audio.channel !== 'playbackCapture' ? (
                  <button
                    type="button"
                    data-testid="switch-playback-capture"
                    onClick={onStartPlaybackCapture}
                    className="btn-primary h-7 flex-1 rounded-[7px] px-2.5 text-[13px] font-semibold"
                  >
                    Захват аудио
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="switch-to-mic-hint"
                  onClick={() => onChangeSource('microphone')}
                  className="btn-subtle h-7 flex-1 rounded-[7px] px-2.5 text-[13px] font-semibold"
                >
                  Микрофон
                </button>
              </div>
            </div>
          ) : null}

          {/* Монолитный аппаратный блок подрежимов (+ интегрированная полоса палитр в «Ритме») */}
          <div className="divide-y divide-line overflow-hidden rounded-[9px] border border-line bg-deck">
            <fieldset className="m-0 grid grid-cols-3 divide-x divide-line border-0 p-0">
              <legend className="sr-only">Подрежим музыкального отклика</legend>
              {SUBMODE_OPTIONS.map((item) => {
                const active = audio.subMode === item.id;
                return (
                  <label
                    key={item.id}
                    data-testid={`music-submode-${item.id}`}
                    className={`pressable flex h-8 cursor-pointer items-center justify-center text-[13px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
                      active
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-medium text-ink-muted'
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

            {audio.subMode === 'rhythm' ? (
              <fieldset
                data-testid="music-palette-strip"
                className="animate-reveal m-0 grid grid-cols-4 divide-x divide-line border-0 bg-well/65 p-0"
              >
                <legend className="sr-only">Палитра для режима Ритм</legend>
                {MUSIC_PALETTE_LIST.map((pal) => {
                  const active = audio.palette === pal.id;
                  return (
                    <label
                      key={pal.id}
                      data-testid={`music-palette-${pal.id}`}
                      aria-label={pal.label}
                      className={`pressable flex h-[28px] cursor-pointer items-center justify-center px-1 text-[13px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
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
          </div>

          <TactileSlider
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
    </div>
  );
});
