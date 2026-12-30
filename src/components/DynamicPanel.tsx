import { Plus, SlidersHorizontal } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_DYNAMIC_PRESETS,
  DYNAMIC_STYLES,
  MAX_DYNAMIC_STEP_SECONDS,
  MIN_DYNAMIC_STEP_SECONDS,
} from '../ble/dynamicEngine';
import type { CustomDynamicPreset, DynamicTransitionStyle, StripMode } from '../ble/types';
import { DynamicPreviewStrip } from './DynamicPreviewStrip';
import { PrecisionSlider } from './PrecisionSlider';

const HARDWARE_MODES: readonly { id: StripMode; label: string }[] = [
  { id: 'smooth', label: 'Плавная смена' },
  { id: 'pulse', label: 'Пульсация' },
  { id: 'strobe', label: 'Строб' },
  { id: 'cozy', label: 'Вечерний уют' },
] as const;

interface DynamicPanelProps {
  source: 'custom' | 'hardware';
  mode: StripMode;
  speed: number;
  dimmed: boolean;
  active: boolean;
  colors: string[];
  selectedIndex: number;
  runningIndex: number;
  style: DynamicTransitionStyle;
  stepSeconds: number;
  depth: number;
  brightness: number;
  savedPresets: CustomDynamicPreset[];
  onChangeSource: (src: 'custom' | 'hardware') => void;
  onSelectColorStep: (index: number) => void;
  onAddColorStep: () => void;
  onChangeStyle: (style: DynamicTransitionStyle) => void;
  onDragStepSeconds: (sec: number) => void;
  onCommitStepSeconds: (sec: number) => void;
  onApplyPreset: (preset: CustomDynamicPreset) => void;
  onDeleteSavedPreset: (id: string) => void;
  onOpenStudio: () => void;
  onChangeHardwareMode: (mode: StripMode) => void;
  onDragSpeed: (speed: number) => void;
  onCommitSpeed: (speed: number) => void;
}

const LONG_PRESS_MS = 460;

/**
 * Компактная консоль «Динамика» на главном экране v1.6.0 (посадка 390×844 без скролла):
 * — Живое 120 Гц превью, цепочка цветов (до 10), 6 шаблонов + библиотека, 7 алгоритмов,
 *   и кнопка «Студия» для глубокого конструктора с гармонией, глубиной и сохранением.
 */
export const DynamicPanel = memo(function DynamicPanel({
  source,
  mode,
  speed,
  dimmed,
  active,
  colors,
  selectedIndex,
  runningIndex,
  style,
  stepSeconds,
  depth,
  brightness,
  savedPresets,
  onChangeSource,
  onSelectColorStep,
  onAddColorStep,
  onChangeStyle,
  onDragStepSeconds,
  onCommitStepSeconds,
  onApplyPreset,
  onDeleteSavedPreset,
  onOpenStudio,
  onChangeHardwareMode,
  onDragSpeed,
  onCommitSpeed,
}: DynamicPanelProps) {
  const longPressRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const [chipsReady, setChipsReady] = useState(active);

  useEffect(() => {
    if (!active || chipsReady) return;
    const t = window.setTimeout(() => setChipsReady(true), 55);
    return () => window.clearTimeout(t);
  }, [active, chipsReady]);

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const allPresets = useMemo(() => [...BUILTIN_DYNAMIC_PRESETS, ...savedPresets], [savedPresets]);

  return (
    <section
      data-testid="dynamic-panel"
      aria-label="Динамические сценарии"
      className="flex w-full flex-col gap-2.5"
      style={{ contain: 'layout style' }}
    >
      {/* Верхняя строка: Свои / Встроенные + кнопка «Студия» */}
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
          <button
            type="button"
            data-testid="open-dynamic-studio"
            onClick={onOpenStudio}
            className="pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] bg-accent-soft px-3 text-[13px] font-semibold text-accent-bright"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Студия{colors.length > 5 ? ` · ${colors.length}` : ''}</span>
          </button>
        ) : null}
      </div>

      {source === 'custom' ? (
        <div data-testid="custom-dynamic-builder" className="space-y-2">
          {/* Живое 120 Гц превью + цепочка цветов в одну лёгкую пару */}
          <DynamicPreviewStrip
            colors={colors}
            style={style}
            stepSeconds={stepSeconds}
            depth={depth}
            brightness={brightness}
            active={active && !dimmed}
            height={11}
            testId="dynamic-preview-canvas"
          />

          <div
            data-testid="dynamic-color-chain"
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5"
            style={{ contain: 'layout style' }}
          >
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
                  className={`pressable relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                    isSelected ? 'ring-2 ring-ink ring-offset-2 ring-offset-canvas' : ''
                  }`}
                  style={{ backgroundColor: hex }}
                >
                  {isRunning ? (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-white ring-1 ring-black/45"
                    />
                  ) : null}
                </button>
              );
            })}

            <button
              type="button"
              data-testid="dynamic-add-step"
              aria-label="Добавить цвет в цепочку"
              onClick={onAddColorStep}
              className="pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-muted"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* 6 шаблонов + пользовательские сохранённые эффекты (подключаются через 55 мс после первого открытия) */}
          {chipsReady ? (
            <>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {allPresets.map((preset) => {
                  const isCur =
                    preset.style === style &&
                    preset.colors.length === colors.length &&
                    preset.colors.every((c, i) => c === colors[i]);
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
                      className={`pressable inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12.5px] ${
                        isCur
                          ? 'border-accent/50 bg-accent-soft font-semibold text-accent-bright'
                          : 'border-line bg-surface/60 font-normal text-ink-muted'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: preset.colors[0] ?? '#FF7A1F' }}
                      />
                      <span>{preset.name}</span>
                    </button>
                  );
                })}
              </div>

              {/* Быстрый выбор всех 7 алгоритмов в одну прокручиваемую полосу */}
              <div
                role="tablist"
                aria-label="Алгоритм динамики"
                data-testid="dynamic-style-switch"
                className="flex items-center gap-1 overflow-x-auto no-scrollbar"
              >
                {DYNAMIC_STYLES.map((item) => {
                  const selected = style === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`dynamic-style-${item.id}`}
                      onClick={() => onChangeStyle(item.id)}
                      className={`pressable flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border px-2.5 text-[12.5px] ${
                        selected
                          ? 'border-accent/45 bg-accent-soft font-semibold text-accent-bright'
                          : 'border-line bg-surface/55 font-normal text-ink-muted'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div aria-hidden="true" className="h-[64px]" />
          )}

          <PrecisionSlider
            label="Темп"
            value={stepSeconds}
            min={MIN_DYNAMIC_STEP_SECONDS}
            max={MAX_DYNAMIC_STEP_SECONDS}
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
              const selected = mode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`mode-${item.id}`}
                  onClick={() => onChangeHardwareMode(item.id)}
                  className={`pressable flex h-10 cursor-pointer items-center justify-center px-3 text-[13.5px] ${
                    selected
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
