import { memo } from 'react';
import type { StripMode } from '../ble/types';

export interface ModeOption {
  id: StripMode;
  label: string;
}

export const MODE_OPTIONS: readonly ModeOption[] = [
  { id: 'static', label: 'Статика' },
  { id: 'music', label: 'Музыка' },
  { id: 'smooth', label: 'Плавная смена' },
  { id: 'pulse', label: 'Пульсация' },
  { id: 'strobe', label: 'Строб' },
  { id: 'cozy', label: 'Вечерний уют' },
] as const;

interface ModeStripProps {
  mode: StripMode;
  onChange: (mode: StripMode) => void;
}

export const ModeStrip = memo(function ModeStrip({ mode, onChange }: ModeStripProps) {
  return (
    <fieldset className="m-0 w-full space-y-1.5 border-0 p-0">
      <legend className="px-0.5 text-[13.5px] font-semibold text-ink-muted">Режим</legend>
      <div data-testid="mode-strip" className="flex flex-wrap items-center gap-1.5">
        {MODE_OPTIONS.map((item) => {
          const active = item.id === mode;
          return (
            <label
              key={item.id}
              data-testid={`mode-${item.id}`}
              className={`pressable inline-flex h-[34px] shrink-0 cursor-pointer items-center rounded-full border px-3 text-[13px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                active
                  ? 'border-accent/60 bg-accent-soft text-accent-bright'
                  : 'border-line bg-surface text-ink-muted'
              }`}
            >
              <input
                type="radio"
                name="strip-mode"
                value={item.id}
                checked={active}
                onChange={() => onChange(item.id)}
                className="sr-only"
              />
              <span>{item.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
});
