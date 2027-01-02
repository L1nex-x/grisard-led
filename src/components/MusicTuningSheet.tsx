import { Layers, RotateCcw } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_MUSIC_TUNING,
  MUSIC_FOCUS_OPTIONS,
  MUSIC_PALETTE_LIST,
  MUSIC_TUNING_PRESETS,
  type MusicBackdrop,
  type MusicBaseMode,
  type MusicFrequencyFocus,
  type MusicPaletteId,
  type MusicTuningConfig,
} from '../audio/types';
import { BUILTIN_DYNAMIC_PRESETS } from '../ble/dynamicEngine';
import type { CustomDynamicPreset } from '../ble/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { PrecisionSlider } from './PrecisionSlider';

interface MusicTuningSheetProps {
  open: boolean;
  onClose: () => void;
  tuning: MusicTuningConfig;
  baseMode: MusicBaseMode;
  backdrop: MusicBackdrop | null;
  palette: MusicPaletteId;
  savedDynamicPresets: CustomDynamicPreset[];
  activeDynamicColors: string[];
  onChangeBaseMode: (mode: MusicBaseMode) => void;
  onChangePalette: (palette: MusicPaletteId) => void;
  onSelectDynamicForMusic: (preset: CustomDynamicPreset) => void;
  onOpenStudioFromMusic: () => void;
  onLiveChange: (patch: Partial<MusicTuningConfig>) => void;
  onCommitChange: (patch: Partial<MusicTuningConfig>) => void;
  onApplyPreset: (tuning: MusicTuningConfig, label: string) => void;
}

const BASE_MODE_OPTIONS: readonly { id: MusicBaseMode; label: string }[] = [
  { id: 'inherit', label: 'Текущий режим' },
  { id: 'color', label: 'Свой цвет' },
  { id: 'dynamic', label: 'Эффект' },
] as const;

const PALETTE_SHORT_LABELS: Record<MusicPaletteId, string> = {
  swatches: 'Свои',
  vinyl: 'Винил',
  club: 'Клуб',
  contrast: 'Контраст',
};

function tuningEquals(a: MusicTuningConfig, b: MusicTuningConfig): boolean {
  return (
    a.focus === b.focus &&
    a.punch === b.punch &&
    a.floor === b.floor &&
    a.cooldownMs === b.cooldownMs &&
    a.vibeDepth === b.vibeDepth
  );
}

/**
 * Нативная шторка кастомизации и тюнинга «Музыки» v1.7.0 («Monolith Dial»):
 * — Выбор цветовой базы (Текущий режим / Свой цвет / Эффект Динамики любой длины);
 * — Быстрый выбор любого шаблона или сохранённого эффекта + переход в Студию;
 * — 3 профиля ритма, 4 частотных фокуса и 3 прецизионных фейдера 120 Гц.
 */
export const MusicTuningSheet = memo(function MusicTuningSheet({
  open,
  onClose,
  tuning,
  baseMode,
  backdrop,
  palette,
  savedDynamicPresets,
  activeDynamicColors,
  onChangeBaseMode,
  onChangePalette,
  onSelectDynamicForMusic,
  onOpenStudioFromMusic,
  onLiveChange,
  onCommitChange,
  onApplyPreset,
}: MusicTuningSheetProps) {
  const [mountStage, setMountStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    if (!open) {
      const reset = window.setTimeout(() => setMountStage(0), 260);
      return () => window.clearTimeout(reset);
    }
    const t1 = window.setTimeout(() => setMountStage(1), 65);
    const t2 = window.setTimeout(() => setMountStage(2), 135);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [open]);

  const activeFocusMeta =
    MUSIC_FOCUS_OPTIONS.find((item) => item.id === tuning.focus) ?? MUSIC_FOCUS_OPTIONS[1];
  const isModified = !tuningEquals(tuning, DEFAULT_MUSIC_TUNING);
  const allDynamicPresets = useMemo(
    () => [...BUILTIN_DYNAMIC_PRESETS, ...savedDynamicPresets],
    [savedDynamicPresets],
  );

  const handleSelectFocus = (focus: MusicFrequencyFocus) => {
    onCommitChange({ focus });
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Настройка музыки"
      subtitle="Цветовая база, отклик на ритм и резкость"
    >
      {() => (
        <div className="space-y-5" data-testid="music-tuning-sheet">
          {/* 1. Цветовая база музыки */}
          <section className="space-y-2.5" style={{ contain: 'layout style' }}>
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-ink">Цветовая база</h3>
              <span className="truncate text-[12px] text-ink-muted">
                {baseMode === 'inherit'
                  ? backdrop?.label || 'Наследуется при входе'
                  : baseMode === 'dynamic'
                    ? `${activeDynamicColors.length} цв. из Студии`
                    : 'Фиксируется кругом'}
              </span>
            </div>

            <div
              role="tablist"
              aria-label="Цветовая база в режиме Музыка"
              className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
            >
              {BASE_MODE_OPTIONS.map((opt) => {
                const active = baseMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`music-base-${opt.id}`}
                    onClick={() => onChangeBaseMode(opt.id)}
                    className={`pressable flex h-10 cursor-pointer items-center justify-center px-1.5 text-[12.5px] ${
                      active
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-normal text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {baseMode === 'dynamic' ? (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                  {allDynamicPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`music-dyn-preset-${preset.id}`}
                      onClick={() => onSelectDynamicForMusic(preset)}
                      className="pressable inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-line bg-surface-2 px-2.5 text-[12.5px] font-medium text-ink"
                    >
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: preset.colors[0] ?? '#FF7A1F' }}
                      />
                      <span>{preset.name}</span>
                      <span className="tabular-nums text-[11px] text-ink-subtle">
                        {preset.colors.length}
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-testid="music-tuning-open-studio"
                  onClick={onOpenStudioFromMusic}
                  className="btn-tonal flex h-9 w-full items-center justify-center gap-1.5 rounded-[9px] text-[13px] font-semibold text-accent-bright"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  Собрать свои цвета в Студии ({activeDynamicColors.length} цв.)
                </button>
              </div>
            ) : baseMode === 'color' ? (
              <div className="space-y-1.5">
                <p className="text-[12px] text-ink-muted">Палитра для режима «Шаг на бите»</p>
                <div
                  role="tablist"
                  aria-label="Палитра для режима Шаг на бите"
                  data-testid="music-palette-strip"
                  className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface-2"
                >
                  {MUSIC_PALETTE_LIST.map((pal) => {
                    const isSelected = palette === pal.id;
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        data-testid={`music-palette-${pal.id}`}
                        onClick={() => onChangePalette(pal.id)}
                        className={`pressable flex h-8 cursor-pointer items-center justify-center px-1 text-[12.5px] ${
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
              </div>
            ) : null}
          </section>

          {/* 2. Быстрые пресеты и фокус частот (волна 1) */}
          {mountStage >= 1 ? (
            <>
              <section
                className="space-y-2 border-t border-line pt-4"
                style={{ contain: 'layout style' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13.5px] font-medium text-ink-muted">Быстрые профили</h3>
                  {isModified ? (
                    <button
                      type="button"
                      data-testid="tuning-reset-button"
                      onClick={() => onApplyPreset({ ...DEFAULT_MUSIC_TUNING }, 'Стандартный ритм')}
                      className="inline-flex cursor-pointer items-center gap-1 text-[12.5px] font-semibold text-accent-bright"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      Сброс
                    </button>
                  ) : null}
                </div>

                <div
                  role="tablist"
                  aria-label="Готовые профили ритма"
                  className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
                >
                  {MUSIC_TUNING_PRESETS.map((preset) => {
                    const active = tuningEquals(tuning, preset.tuning);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`tuning-preset-${preset.id}`}
                        onClick={() => onApplyPreset({ ...preset.tuning }, preset.label)}
                        className={`pressable flex h-10 cursor-pointer items-center justify-center px-2 text-[13px] ${
                          active
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'font-normal text-ink'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section
                className="space-y-2 border-t border-line pt-4"
                style={{ contain: 'layout style' }}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[14px] font-semibold text-ink">Фокус частот</h3>
                  <span className="text-[12.5px] text-ink-muted">{activeFocusMeta.hint}</span>
                </div>

                <div
                  role="tablist"
                  aria-label="Частотный акцент детектора"
                  className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
                >
                  {MUSIC_FOCUS_OPTIONS.map((opt) => {
                    const active = tuning.focus === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`tuning-focus-${opt.id}`}
                        onClick={() => handleSelectFocus(opt.id)}
                        className={`pressable flex h-10 cursor-pointer items-center justify-center px-1 text-[13.5px] ${
                          active
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'font-normal text-ink'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </section>
            </>
          ) : null}

          {/* 3. Прецизионные параметры: Вайб громкости, Резкость, Пауза, Плотность бита (волна 2) */}
          {mountStage >= 2 ? (
            <section
              className="space-y-4 border-t border-line pt-4"
              style={{ contain: 'layout style' }}
            >
              <div className="space-y-1">
                <PrecisionSlider
                  label="Вайб громкости"
                  value={tuning.vibeDepth}
                  min={0}
                  max={100}
                  step={5}
                  unit="%"
                  formatValue={(v) =>
                    v === 0 ? '0% · всегда 100%' : v >= 95 ? `${v}% · макс.` : `${v}%`
                  }
                  testId="tuning-vibe-slider"
                  onDrag={(val) => onLiveChange({ vibeDepth: val })}
                  onCommit={(val) => onCommitChange({ vibeDepth: val })}
                />
                <div className="flex justify-between text-[12px] text-ink-subtle">
                  <span>Одинаково ярко</span>
                  <span>Тихий куплет ↔ Дроп</span>
                </div>
              </div>

              <div className="space-y-1">
                <PrecisionSlider
                  label="Резкость удара"
                  value={tuning.punch}
                  min={0}
                  max={100}
                  step={5}
                  unit="%"
                  testId="tuning-punch-slider"
                  onDrag={(val) => onLiveChange({ punch: val })}
                  onCommit={(val) => onCommitChange({ punch: val })}
                />
                <div className="flex justify-between text-[12px] text-ink-subtle">
                  <span>Мягкий спад</span>
                  <span>Сухой удар</span>
                </div>
              </div>

              <div className="space-y-1">
                <PrecisionSlider
                  label="Яркость в паузах"
                  value={tuning.floor}
                  min={0}
                  max={60}
                  step={1}
                  unit="%"
                  formatValue={(v) => (v === 0 ? '0% · тьма' : `${v}%`)}
                  testId="tuning-floor-slider"
                  onDrag={(val) => onLiveChange({ floor: val })}
                  onCommit={(val) => onCommitChange({ floor: val })}
                />
                <div className="flex justify-between text-[12px] text-ink-subtle">
                  <span>Полное затемнение</span>
                  <span>Фоновый свет</span>
                </div>
              </div>

              <div className="space-y-1">
                <PrecisionSlider
                  label="Плотность бита"
                  value={tuning.cooldownMs}
                  min={85}
                  max={260}
                  step={5}
                  unit=" мс"
                  testId="tuning-cooldown-slider"
                  onDrag={(val) => onLiveChange({ cooldownMs: val })}
                  onCommit={(val) => onCommitChange({ cooldownMs: val })}
                />
                <div className="flex justify-between text-[12px] text-ink-subtle">
                  <span>Частые удары</span>
                  <span>Только главные</span>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      )}
    </ModalDialog>
  );
});
