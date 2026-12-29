import { Check, TimerOff } from 'lucide-react';
import { memo } from 'react';
import { ModalDialog } from '../design-system/ModalDialog';

export interface TimerPreset {
  minutes: number;
  label: string;
}

const TIMER_PRESETS: readonly TimerPreset[] = [
  { minutes: 0, label: 'Выкл' },
  { minutes: 15, label: '15 мин' },
  { minutes: 30, label: '30 мин' },
  { minutes: 60, label: '1 час' },
  { minutes: 120, label: '2 часа' },
] as const;

interface TimerSheetProps {
  open: boolean;
  onClose: () => void;
  activePresetMinutes: number;
  remainingSec: number | null;
  onSelectMinutes: (minutes: number) => void;
}

function formatRemaining(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h} ч ${String(m).padStart(2, '0')} мин ${String(s).padStart(2, '0')} с`;
  }
  return `${m} мин ${String(s).padStart(2, '0')} с`;
}

export const TimerSheet = memo(function TimerSheet({
  open,
  onClose,
  activePresetMinutes,
  remainingSec,
  onSelectMinutes,
}: TimerSheetProps) {
  const isRunning = remainingSec !== null && remainingSec > 0;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Таймер выключения"
      subtitle={
        isRunning
          ? `Лента выключится через ${formatRemaining(remainingSec)}`
          : 'Автоматически погасит ленту в заданное время'
      }
    >
      {() => (
        <fieldset className="m-0 space-y-2 border-0 p-0">
          <legend className="sr-only">Таймер выключения ленты</legend>
          {TIMER_PRESETS.map((preset) => {
            const selected = isRunning
              ? activePresetMinutes === preset.minutes
              : preset.minutes === 0;
            return (
              <label
                key={preset.minutes}
                data-testid={`timer-option-${preset.minutes}`}
                className={`pressable flex h-12 w-full cursor-pointer items-center justify-between rounded-2xl border px-4 text-[14.5px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                  selected
                    ? 'border-accent/60 bg-accent-soft text-accent-bright'
                    : 'border-line bg-surface-raised/55 text-ink'
                }`}
              >
                <input
                  type="radio"
                  name="sleep-timer"
                  value={preset.minutes}
                  checked={selected}
                  onClick={() => {
                    if (selected) onClose();
                  }}
                  onChange={() => {
                    onSelectMinutes(preset.minutes);
                    onClose();
                  }}
                  className="sr-only"
                />
                <span className="flex items-center gap-2.5">
                  {preset.minutes === 0 ? (
                    <TimerOff className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  ) : null}
                  {preset.label}
                </span>
                {selected ? <Check className="h-4 w-4 stroke-[2.6]" aria-hidden="true" /> : null}
              </label>
            );
          })}
        </fieldset>
      )}
    </ModalDialog>
  );
});
