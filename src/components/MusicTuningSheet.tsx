import { RotateCcw } from 'lucide-react';
import { memo } from 'react';
import {
  DEFAULT_MUSIC_TUNING,
  MUSIC_FOCUS_OPTIONS,
  MUSIC_TUNING_PRESETS,
  type MusicFrequencyFocus,
  type MusicTuningConfig,
} from '../audio/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { PrecisionSlider } from './PrecisionSlider';

interface MusicTuningSheetProps {
  open: boolean;
  onClose: () => void;
  tuning: MusicTuningConfig;
  onLiveChange: (patch: Partial<MusicTuningConfig>) => void;
  onCommitChange: (patch: Partial<MusicTuningConfig>) => void;
  onApplyPreset: (tuning: MusicTuningConfig, label: string) => void;
}

function tuningEquals(a: MusicTuningConfig, b: MusicTuningConfig): boolean {
  return (
    a.focus === b.focus &&
    a.punch === b.punch &&
    a.floor === b.floor &&
    a.cooldownMs === b.cooldownMs
  );
}

/**
 * Нативная шторка тюнинга музыкального отклика v1.5.0 («Monolith Dial»):
 * — 3 пресета в 1 тап («Клуб / Бит», «Вечер / Чилл», «Голос»);
 * — Выбор частотного акцента (Бит / Баланс / Голос / Спектр);
 * — 3 прецизионных фейдера на 120 Гц с применением на лету без рестарта потока.
 */
export const MusicTuningSheet = memo(function MusicTuningSheet({
  open,
  onClose,
  tuning,
  onLiveChange,
  onCommitChange,
  onApplyPreset,
}: MusicTuningSheetProps) {
  const activeFocusMeta =
    MUSIC_FOCUS_OPTIONS.find((item) => item.id === tuning.focus) ?? MUSIC_FOCUS_OPTIONS[1];
  const isModified = !tuningEquals(tuning, DEFAULT_MUSIC_TUNING);

  const handleSelectFocus = (focus: MusicFrequencyFocus) => {
    onCommitChange({ focus });
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Тюнинг ритма"
      subtitle="Настройка отклика ленты под жанр и громкость"
    >
      {() => (
        <div className="space-y-5" data-testid="music-tuning-sheet">
          {/* 1. Быстрые пресеты в 1 тап */}
          <section className="space-y-2">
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

          {/* 2. Частотный акцент (Бит / Баланс / Голос / Спектр) */}
          <section className="space-y-2 border-t border-line pt-4">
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

          {/* 3. Прецизионные параметры: Резкость, Пауза, Плотность бита */}
          <section className="space-y-4 border-t border-line pt-4">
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
        </div>
      )}
    </ModalDialog>
  );
});
