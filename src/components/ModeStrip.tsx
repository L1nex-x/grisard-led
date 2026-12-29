import { memo } from 'react';
import type { StripMode } from '../ble/types';

export interface ModeOption {
  id: StripMode;
  label: string;
}

export const MODE_OPTIONS: readonly ModeOption[] = [
  { id: 'static', label: 'Статика' },
  { id: 'music', label: 'Музыка' },
  { id: 'smooth', label: 'Плавная' },
  { id: 'pulse', label: 'Пульсация' },
  { id: 'strobe', label: 'Строб' },
  { id: 'cozy', label: 'Уют' },
] as const;

interface ModeStripProps {
  mode: StripMode;
  onChange: (mode: StripMode) => void;
}

/**
 * Архитектурная аппаратная матрица режимов 3×2 без pill-супа.
 * Каждая клавиша — ячейка фрезерованной панели с микро-светодиодом активного состояния.
 */
export const ModeStrip = memo(function ModeStrip({ mode, onChange }: ModeStripProps) {
  return (
    <fieldset className="m-0 w-full border-0 p-0">
      <legend className="sr-only">Режим свечения ленты</legend>
      <div
        data-testid="mode-strip"
        className="grid grid-cols-3 gap-px overflow-hidden rounded-[10px] border border-line bg-line"
      >
        {MODE_OPTIONS.map((item) => {
          const active = item.id === mode;
          return (
            <label
              key={item.id}
              data-testid={`mode-${item.id}`}
              className={`pressable relative flex h-[34px] cursor-pointer items-center justify-center gap-1.5 px-2 text-[13px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
                active
                  ? 'bg-accent-soft font-semibold text-accent-bright'
                  : 'bg-deck font-medium text-ink-muted'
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
              <span
                aria-hidden="true"
                className={`h-[5px] w-[5px] shrink-0 rounded-full ${
                  active ? 'bg-accent-bright' : 'bg-line-strong'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
});
