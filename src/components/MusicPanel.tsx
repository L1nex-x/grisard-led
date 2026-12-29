import { Mic, SlidersHorizontal } from 'lucide-react';
import { memo } from 'react';
import {
  type AudioEngineSnapshot,
  MUSIC_PALETTE_LIST,
  type MusicPaletteId,
  type MusicSubMode,
} from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { TactileSlider } from './TactileSlider';
import { VuMeterCanvas } from './VuMeterCanvas';

interface MusicPanelProps {
  audio: AudioEngineSnapshot;
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  dimmed: boolean;
  onChangeSubMode: (subMode: MusicSubMode) => void;
  onChangePalette: (palette: MusicPaletteId) => void;
  onDragSensitivity: (value: number) => void;
  onCommitSensitivity: (value: number) => void;
  onRetryMicrophone: () => void;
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
 * Контекстная студийная панель режима «Музыка» (появляется только при активном режиме).
 * Содержит 24-сегментный VU-метр, переключатель подрежимов, палитру для «Ритма» и чувствительность.
 */
export const MusicPanel = memo(function MusicPanel({
  audio,
  theme,
  color,
  power,
  dimmed,
  onChangeSubMode,
  onChangePalette,
  onDragSensitivity,
  onCommitSensitivity,
  onRetryMicrophone,
  onStartDemoBeat,
}: MusicPanelProps) {
  const needsMicPermission =
    !audio.running && (audio.permission === 'denied' || audio.permission === 'unsupported');

  if (needsMicPermission) {
    return (
      <div
        data-testid="music-permission-banner"
        className="animate-reveal space-y-2.5 rounded-2xl border border-line bg-surface p-3.5"
      >
        <div className="flex items-start gap-2.5">
          <Mic className="mt-0.5 h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
          <p className="text-[13px] leading-snug text-ink-muted">
            {audio.error ??
              'Нужен доступ к микрофону, чтобы лента реагировала на музыку в комнате.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="retry-mic-button"
            onClick={onRetryMicrophone}
            className="btn-primary inline-flex h-9 flex-1 items-center justify-center rounded-full px-3.5 text-[13px] font-semibold"
          >
            Разрешить микрофон
          </button>
          <button
            type="button"
            data-testid="fallback-demo-beat-button"
            onClick={onStartDemoBeat}
            className="btn-subtle inline-flex h-9 items-center justify-center rounded-full px-3.5 text-[13px] font-semibold"
          >
            Тест 124 BPM
          </button>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="music-panel" className="animate-reveal space-y-2 border-t border-line pt-2.5">
      <VuMeterCanvas theme={theme} source={audio.source} color={color} power={power} />

      {/* Переключатель подрежима: Пульс / Ритм / Поток */}
      <fieldset className="m-0 grid grid-cols-3 gap-1 rounded-[14px] border border-line bg-surface p-1">
        <legend className="sr-only">Подрежим музыкального отклика</legend>
        {SUBMODE_OPTIONS.map((item) => {
          const active = audio.subMode === item.id;
          return (
            <label
              key={item.id}
              data-testid={`music-submode-${item.id}`}
              className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-[10px] text-[13px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                active ? 'bg-accent-soft text-accent-bright' : 'text-ink-muted'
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

      {/* Палитра переключения оттенков (только в подрежиме «Ритм») */}
      {audio.subMode === 'rhythm' ? (
        <fieldset
          data-testid="music-palette-strip"
          className="animate-reveal m-0 grid grid-cols-4 gap-1 border-0 p-0"
        >
          <legend className="sr-only">Палитра для режима Ритм</legend>
          {MUSIC_PALETTE_LIST.map((pal) => {
            const active = audio.palette === pal.id;
            return (
              <label
                key={pal.id}
                data-testid={`music-palette-${pal.id}`}
                aria-label={pal.label}
                className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-xl border text-[13px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                  active
                    ? 'border-accent/60 bg-accent-soft text-accent-bright'
                    : 'border-line bg-surface text-ink-muted'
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
                <span className="truncate px-1">{PALETTE_SHORT_LABELS[pal.id]}</span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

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
    </div>
  );
});
