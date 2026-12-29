import { memo } from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: () => void;
  label: string;
  testId?: string;
}

/** Мягкий минималистичный переключатель (Apple Home / 120 Гц GPU transform) */
export const ToggleSwitch = memo(function ToggleSwitch({
  checked,
  onChange,
  label,
  testId,
}: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`pressable relative inline-flex h-[28px] w-[48px] shrink-0 items-center rounded-full p-[3px] ${
        checked ? 'bg-accent' : 'bg-surface-pressed'
      }`}
    >
      <span
        className={`block h-[22px] w-[22px] rounded-full transition-transform duration-180 ease-[var(--ease-out)] ${
          checked ? 'translate-x-[20px] bg-accent-on' : 'translate-x-0 bg-ink-muted'
        }`}
      />
    </button>
  );
});
