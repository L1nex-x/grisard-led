import { Gauge } from 'lucide-react';
import { memo } from 'react';
import type { StripMode } from '../ble/types';
import { BrightnessBar } from './BrightnessBar';

const DYNAMIC_MODES: readonly { id: StripMode; label: string }[] = [
  { id: 'smooth', label: 'Плавная смена' },
  { id: 'pulse', label: 'Пульсация' },
  { id: 'strobe', label: 'Строб' },
  { id: 'cozy', label: 'Вечерний уют' },
] as const;

interface DynamicPanelProps {
  mode: StripMode;
  speed: number;
  dimmed: boolean;
  onChangeMode: (mode: StripMode) => void;
  onDragSpeed: (speed: number) => void;
  onCommitSpeed: (speed: number) => void;
}

/**
 * Контекстная панель «Динамика»: 4 режима в мягких плитках + монолитный бар скорости.
 */
export const DynamicPanel = memo(function DynamicPanel({
  mode,
  speed,
  dimmed,
  onChangeMode,
  onDragSpeed,
  onCommitSpeed,
}: DynamicPanelProps) {
  return (
    <section
      data-testid="dynamic-panel"
      aria-label="Динамические эффекты"
      className="animate-reveal space-y-2.5 rounded-[22px] bg-surface p-3"
    >
      <fieldset className="m-0 grid grid-cols-2 gap-1.5 border-0 p-0">
        <legend className="sr-only">Выбор динамического режима</legend>
        {DYNAMIC_MODES.map((item) => {
          const active = mode === item.id;
          return (
            <label
              key={item.id}
              data-testid={`mode-${item.id}`}
              className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-[14px] px-3 text-[13.5px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                active
                  ? 'bg-accent-soft font-semibold text-accent-bright'
                  : 'bg-surface-2 font-medium text-ink-muted'
              }`}
            >
              <input
                type="radio"
                name="dynamic-mode"
                value={item.id}
                checked={active}
                onChange={() => onChangeMode(item.id)}
                className="sr-only"
              />
              <span className="truncate">{item.label}</span>
            </label>
          );
        })}
      </fieldset>

      <div data-testid="speed-slider-container">
        <BrightnessBar
          label="Скорость"
          value={speed}
          min={1}
          max={100}
          icon={Gauge}
          testId="speed-slider"
          compact
          dimmed={dimmed}
          onDrag={onDragSpeed}
          onCommit={onCommitSpeed}
        />
      </div>
    </section>
  );
});
