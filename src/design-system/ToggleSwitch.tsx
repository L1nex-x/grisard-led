import { memo } from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: () => void;
  label: string;
  testId?: string;
}

/** Аппаратный ползунковый переключатель (120 Гц, только GPU transform) */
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
      className={`pressable relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-[7px] border p-[3px] ${
        checked ? 'border-accent/80 bg-accent' : 'recessed-well border-line-strong'
      }`}
    >
      <span
        className={`block h-[18px] w-[18px] rounded-[4px] transition-transform duration-160 ease-[var(--ease-out)] ${
          checked ? 'translate-x-[20px] bg-accent-on' : 'translate-x-0 bg-ink-muted'
        }`}
      />
    </button>
  );
});
