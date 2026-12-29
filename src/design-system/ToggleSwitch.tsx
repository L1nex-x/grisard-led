import { memo } from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: () => void;
  label: string;
}

/** Редакционный контурный переключатель в стиле «Формы» (120 Гц, только GPU transform) */
export const ToggleSwitch = memo(function ToggleSwitch({
  checked,
  onChange,
  label,
}: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`pressable relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full border-[1.5px] p-[3px] ${
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-transparent'
      }`}
    >
      <span
        className={`block h-[17px] w-[17px] rounded-full transition-transform duration-180 ease-[var(--ease-out)] ${
          checked ? 'translate-x-[20px] bg-accent-on' : 'translate-x-0 bg-ink'
        }`}
      />
    </button>
  );
});
