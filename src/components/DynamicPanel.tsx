import { ArrowLeft, ArrowRight, BookmarkPlus, Plus, Trash2 } from 'lucide-react';
import { memo, useRef } from 'react';
import { BUILTIN_DYNAMIC_PRESETS } from '../ble/dynamicEngine';
import type { CustomDynamicPreset, DynamicTransitionStyle, StripMode } from '../ble/types';
import { PrecisionSlider } from './PrecisionSlider';

const HARDWARE_MODES: readonly { id: StripMode; label: string }[] = [
  { id: 'smooth', label: 'Плавная смена' },
  { id: 'pulse', label: 'Пульсация' },
  { id: 'strobe', label: 'Строб' },
  { id: 'cozy', label: 'Вечерний уют' },
] as const;

const DYNAMIC_STYLES: readonly { id: DynamicTransitionStyle; label: string }[] = [
  { id: 'crossfade', label: 'Перелив' },
  { id: 'breathe', label: 'Дыхание' },
  { id: 'step', label: 'Смена' },
] as const;

interface DynamicPanelProps {
  source: 'custom' | 'hardware';
  mode: StripMode;
  speed: number;
  dimmed: boolean;
  colors: string[];
  selectedIndex: number;
  runningIndex: number;
  style: DynamicTransitionStyle;
  stepSeconds: number;
  savedPresets: CustomDynamicPreset[];
  onChangeSource: (src: 'custom' | 'hardware') => void;
  onSelectColorStep: (index: number) => void;
  onAddColorStep: () => void;
  onRemoveColorStep: (index: number) => void;
  onMoveColorStep: (index: number, delta: -1 | 1) => void;
  onChangeStyle: (style: DynamicTransitionStyle) => void;
  onDragStepSeconds: (sec: number) => void;
  onCommitStepSeconds: (sec: number) => void;
  onApplyPreset: (preset: CustomDynamicPreset) => void;
  onSaveCurrentPreset: () => void;
  onDeleteSavedPreset: (id: string) => void;
  onChangeHardwareMode: (mode: StripMode) => void;
  onDragSpeed: (speed: number) => void;
  onCommitSpeed: (speed: number) => void;
}

const LONG_PRESS_MS = 460;

/**
 * Бескаркасная студийная консоль «Динамика» v1.3.0:
 * — Без серой скруглённой коробки-контейнера: чистые 1px швы, цепочка цветов 2..8,
 *   градиентные орбы наборов и прецизионный горизонтальный фейдер «Темп».
 */
export const DynamicPanel = memo(function DynamicPanel({
  source,
  mode,
  speed,
  dimmed,
  colors,
  selectedIndex,
  runningIndex,
  style,
  stepSeconds,
  savedPresets,
  onChangeSource,
  onSelectColorStep,
  onAddColorStep,
  onRemoveColorStep,
  onMoveColorStep,
  onChangeStyle,
  onDragStepSeconds,
  onCommitStepSeconds,
  onApplyPreset,
  onSaveCurrentPreset,
  onDeleteSavedPreset,
  onChangeHardwareMode,
  onDragSpeed,
  onCommitSpeed,
}: DynamicPanelProps) {
  const longPressRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const canAdd = colors.length < 8;
  const canDelete = colors.length > 2;
  const canMoveLeft = selectedIndex > 0;
  const canMoveRight = selectedIndex < colors.length - 1;
  const allPresets = [...BUILTIN_DYNAMIC_PRESETS, ...savedPresets];

  return (
    <section
      data-testid="dynamic-panel"
      aria-label="Динамические сценарии"
      className="flex w-full flex-col gap-3"
      style={{ contain: 'layout style' }}
    >
      {/* Верхняя строка: типографический свитч Свои / Встроенные + плоские действия редактора */}
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Тип динамического режима"
          data-testid="dynamic-source-switch"
          className="inline-grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/65"
        >
          <button
            type="button"
            role="tab"
            aria-selected={source === 'custom'}
            data-testid="dynamic-source-custom"
            onClick={() => onChangeSource('custom')}
            className={`pressable flex h-8 cursor-pointer items-center justify-center whitespace-nowrap px-3 text-[13px] ${
              source === 'custom'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-normal text-ink-muted'
            }`}
          >
            Свои
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === 'hardware'}
            data-testid="dynamic-source-hardware"
            onClick={() => onChangeSource('hardware')}
            className={`pressable flex h-8 cursor-pointer items-center justify-center whitespace-nowrap px-3 text-[13px] ${
              source === 'hardware'
                ? 'bg-accent-soft font-semibold text-accent-bright'
                : 'font-normal text-ink-muted'
            }`}
          >
            Встроенные
          </button>
        </div>

        {source === 'custom' ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="dynamic-step-left"
              disabled={!canMoveLeft}
              aria-label="Сдвинуть цвет влево"
              onClick={() => onMoveColorStep(selectedIndex, -1)}
              className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] border border-line bg-surface/65 text-ink-muted disabled:opacity-30"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="dynamic-step-right"
              disabled={!canMoveRight}
              aria-label="Сдвинуть цвет вправо"
              onClick={() => onMoveColorStep(selectedIndex, 1)}
              className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] border border-line bg-surface/65 text-ink-muted disabled:opacity-30"
            >
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="dynamic-step-delete"
              disabled={!canDelete}
              aria-label="Удалить выбранный цвет из цепочки"
              onClick={() => onRemoveColorStep(selectedIndex)}
              className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] border border-line bg-surface/65 text-terracotta-bright disabled:opacity-30"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="dynamic-save-preset"
              aria-label="Сохранить текущую цепочку цветов"
              title="Сохранить набор"
              onClick={onSaveCurrentPreset}
              className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] bg-accent-soft text-accent-bright"
            >
              <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {source === 'custom' ? (
        <div data-testid="custom-dynamic-builder" className="space-y-2.5">
          {/* Цепочка шагов (2..8 цветов) */}
          <div data-testid="dynamic-color-chain" className="flex items-center gap-2 py-0.5">
            {colors.map((hex, idx) => {
              const isSelected = idx === selectedIndex;
              const isRunning = idx === runningIndex;
              return (
                <button
                  key={`${idx}-${hex}`}
                  type="button"
                  data-testid={`dynamic-color-step-${idx}`}
                  aria-label={`Шаг ${idx + 1}: ${hex}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectColorStep(idx)}
                  className={`pressable relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                    isSelected ? 'ring-2 ring-ink ring-offset-2 ring-offset-canvas' : ''
                  }`}
                  style={{ backgroundColor: hex }}
                >
                  {isRunning ? (
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full bg-white ring-1 ring-black/45"
                    />
                  ) : null}
                </button>
              );
            })}

            {canAdd ? (
              <button
                type="button"
                data-testid="dynamic-add-step"
                aria-label="Добавить цвет в цепочку"
                onClick={onAddColorStep}
                className="pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong text-ink-muted"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {/* Наборы + стиль перехода */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {allPresets.map((preset) => {
              const active =
                preset.colors.length === colors.length &&
                preset.colors.every((c, i) => c === colors[i]);
              const orbBg = `linear-gradient(135deg, ${preset.colors.slice(0, 3).join(', ')})`;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`dynamic-preset-${preset.id}`}
                  onContextMenu={(e) => {
                    if (!preset.builtIn) e.preventDefault();
                  }}
                  onPointerDown={() => {
                    if (preset.builtIn) return;
                    longPressedRef.current = false;
                    clearLongPress();
                    longPressRef.current = window.setTimeout(() => {
                      longPressedRef.current = true;
                      longPressRef.current = null;
                      onDeleteSavedPreset(preset.id);
                    }, LONG_PRESS_MS);
                  }}
                  onPointerUp={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onPointerLeave={clearLongPress}
                  onClick={() => {
                    if (longPressedRef.current) {
                      longPressedRef.current = false;
                      return;
                    }
                    onApplyPreset(preset);
                  }}
                  className={`pressable inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border px-2.5 text-[13px] ${
                    active
                      ? 'border-accent/50 bg-accent-soft font-semibold text-accent-bright'
                      : 'border-line bg-surface/60 font-normal text-ink-muted'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundImage: orbBg }}
                  />
                  <span>{preset.name}</span>
                </button>
              );
            })}
          </div>

          <div
            role="tablist"
            aria-label="Характер смены цветов"
            data-testid="dynamic-style-switch"
            className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface/60"
          >
            {DYNAMIC_STYLES.map((item) => {
              const active = style === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`dynamic-style-${item.id}`}
                  onClick={() => onChangeStyle(item.id)}
                  className={`pressable flex h-8 cursor-pointer items-center justify-center text-[13px] ${
                    active
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <PrecisionSlider
            label="Темп перелива"
            value={stepSeconds}
            min={0.8}
            max={15}
            step={0.1}
            formatValue={(v) => `${v.toFixed(1)} с`}
            testId="dynamic-tempo-slider"
            dimmed={dimmed}
            onDrag={onDragStepSeconds}
            onCommit={onCommitStepSeconds}
          />
        </div>
      ) : (
        <div data-testid="hardware-dynamic-panel" className="space-y-3">
          <div
            role="tablist"
            aria-label="Встроенные эффекты контроллера"
            className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line"
          >
            {HARDWARE_MODES.map((item) => {
              const active = mode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`mode-${item.id}`}
                  onClick={() => onChangeHardwareMode(item.id)}
                  className={`pressable flex h-10 cursor-pointer items-center justify-center px-3 text-[13.5px] ${
                    active
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'bg-surface font-normal text-ink-muted'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div data-testid="speed-slider-container">
            <PrecisionSlider
              label="Скорость эффекта"
              value={speed}
              min={1}
              max={100}
              testId="speed-slider"
              dimmed={dimmed}
              onDrag={onDragSpeed}
              onCommit={onCommitSpeed}
            />
          </div>
        </div>
      )}
    </section>
  );
});
