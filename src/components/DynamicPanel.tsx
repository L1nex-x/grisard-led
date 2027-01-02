import { Plus, SlidersHorizontal } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_DYNAMIC_PRESETS,
  DYNAMIC_STYLES,
  FULL_SPECTRUM_PRESET,
  MAX_DYNAMIC_STEP_SECONDS,
  MAX_SPECTRUM_CYCLE_SECONDS,
  MIN_DYNAMIC_STEP_SECONDS,
  MIN_SPECTRUM_CYCLE_SECONDS,
} from '../ble/dynamicEngine';
import { CHIP_SPECTRUM_STYLES } from '../ble/protocols';
import type {
  ChipSpectrumStyle,
  CustomDynamicPreset,
  DynamicTransitionStyle,
  SpectrumSubMode,
  StripMode,
} from '../ble/types';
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
  spectrumMode: SpectrumSubMode;
  chipStyle: ChipSpectrumStyle;
  stepSeconds: number;
  depth: number;
  brightness: number;
  savedPresets: CustomDynamicPreset[];
  onChangeSource: (src: 'custom' | 'hardware') => void;
  onSelectColorStep: (index: number) => void;
  onAddColorStep: () => void;
  onChangeStyle: (style: DynamicTransitionStyle) => void;
  onChangeSpectrumMode: (mode: SpectrumSubMode) => void;
  onChangeChipStyle: (style: ChipSpectrumStyle) => void;
  onDragStepSeconds: (sec: number) => void;
  onCommitStepSeconds: (sec: number) => void;
  onDragDepth: (depth: number) => void;
  onCommitDepth: (depth: number) => void;
  onApplyPreset: (preset: CustomDynamicPreset) => void;
  onDeleteSavedPreset: (id: string) => void;
  onOpenStudio: () => void;
  onChangeHardwareMode: (mode: StripMode) => void;
  onDragSpeed: (speed: number) => void;
  onCommitSpeed: (speed: number) => void;
}

const LONG_PRESS_MS = 460;

/**
 * Компактная консоль «Динамика» в стиле «Ореол» v1.8.0 (посадка 390×844 без скролла):
 * — 12-LED живое превью, режим «Весь RGB» (полный 360° проход 5–120 с + насыщенность),
 *   безлимитная цепочка цветов (2..∞), шаблоны + библиотека, 8 алгоритмов и «Студия».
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
  spectrumMode,
  chipStyle,
  stepSeconds,
  depth,
  brightness,
  savedPresets,
  onChangeSource,
  onSelectColorStep,
  onAddColorStep,
  onChangeStyle,
  onChangeSpectrumMode,
  onChangeChipStyle,
  onDragStepSeconds,
  onCommitStepSeconds,
  onDragDepth,
  onCommitDepth,
  onApplyPreset,
  onDeleteSavedPreset,
  onOpenStudio,
  onChangeHardwareMode,
  onDragSpeed,
  onCommitSpeed,
}: DynamicPanelProps) {
  const longPressRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const [panelStage, setPanelStage] = useState<0 | 1 | 2>(active ? 2 : 0);

  useEffect(() => {
    if (!active || panelStage >= 2) return;
    const t1 = window.setTimeout(() => setPanelStage((p) => Math.max(p, 1) as 0 | 1 | 2), 48);
    const t2 = window.setTimeout(() => setPanelStage(2), 110);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [active, panelStage]);

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const allPresets = useMemo(
    () => [FULL_SPECTRUM_PRESET, ...BUILTIN_DYNAMIC_PRESETS, ...savedPresets],
    [savedPresets],
  );
  const isSpectrum = style === 'spectrum';

  return (
    <section
      data-testid="dynamic-panel"
      aria-label="Динамические сценарии"
      className="flex w-full flex-col gap-1.5"
      style={{ contain: 'layout style' }}
    >
      {/* Верхняя строка: Свои / Встроенные + кнопка «Студия» */}
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Тип динамического режима"
          data-testid="dynamic-source-switch"
          className="inline-grid grid-cols-2 overflow-hidden rounded-full border border-line bg-surface p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={source === 'custom'}
            data-testid="dynamic-source-custom"
            onClick={() => onChangeSource('custom')}
            className={`pressable flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13px] ${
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
            className={`pressable flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13px] ${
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
            className="pressable inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-accent-soft px-3.5 text-[13px] font-semibold text-accent-bright"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Студия{!isSpectrum && colors.length > 5 ? ` · ${colors.length}` : ''}</span>
          </button>
        ) : null}
      </div>

      {source === 'custom' ? (
        <div data-testid="custom-dynamic-builder" className="space-y-1.5">
          {/* Живое 120 Гц превью (стартует на 2-й волне после открытия вкладки — 0 Long Tasks на 4× CPU) */}
          <DynamicPreviewStrip
            colors={colors}
            style={style}
            spectrumMode={spectrumMode}
            stepSeconds={stepSeconds}
            depth={depth}
            brightness={brightness}
            active={active && panelStage >= 2 && !dimmed}
            height={10}
            testId="dynamic-preview-canvas"
          />

          {/* Для пользовательских палитр — цепочка бусин; для «Весь RGB» — Макс. цветов | Чистый круг | Без BT */}
          {isSpectrum ? (
            <div data-testid="full-rgb-controls" className="space-y-1.5">
              <div
                role="tablist"
                aria-label="Режим охвата Весь RGB"
                data-testid="full-rgb-submode-switch"
                className="grid grid-cols-3 overflow-hidden rounded-full border border-line bg-surface p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={spectrumMode === 'gamut'}
                  data-testid="full-rgb-mode-gamut"
                  onClick={() => onChangeSpectrumMode('gamut')}
                  className={`pressable flex h-6.5 cursor-pointer items-center justify-center truncate rounded-full px-1.5 text-[11.5px] ${
                    spectrumMode === 'gamut'
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  Макс. цветов
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={spectrumMode === 'ring'}
                  data-testid="full-rgb-mode-ring"
                  onClick={() => onChangeSpectrumMode('ring')}
                  className={`pressable flex h-6.5 cursor-pointer items-center justify-center truncate rounded-full px-1.5 text-[11.5px] ${
                    spectrumMode === 'ring'
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  Чистый круг
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={spectrumMode === 'chip'}
                  data-testid="full-rgb-mode-chip"
                  onClick={() => onChangeSpectrumMode('chip')}
                  className={`pressable flex h-6.5 cursor-pointer items-center justify-center truncate rounded-full px-1.5 text-[11.5px] ${
                    spectrumMode === 'chip'
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  Без BT
                </button>
              </div>

              {spectrumMode === 'chip' ? (
                <div data-testid="chip-mode-controls" className="space-y-1">
                  <div
                    role="tablist"
                    aria-label="Стиль чипа ленты"
                    data-testid="chip-style-switch"
                    className="grid grid-cols-3 gap-1"
                  >
                    {CHIP_SPECTRUM_STYLES.map((item) => {
                      const activeChip = chipStyle === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={activeChip}
                          data-testid={`chip-style-${item.id}`}
                          onClick={() => onChangeChipStyle(item.id)}
                          className={`pressable flex h-7 cursor-pointer items-center justify-center truncate rounded-full border px-1.5 text-[11.5px] ${
                            activeChip
                              ? 'border-accent/50 bg-accent-soft font-semibold text-accent-bright'
                              : 'border-line bg-surface font-normal text-ink-muted'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                  <p
                    data-testid="chip-mode-hint"
                    className="truncate px-0.5 text-[11px] leading-tight text-ink-muted"
                  >
                    Крутится в чипе ленты · работает без Bluetooth
                  </p>
                </div>
              ) : (
                <PrecisionSlider
                  label={spectrumMode === 'gamut' ? 'Охват пастели' : 'Насыщенность'}
                  value={depth}
                  min={0}
                  max={100}
                  step={1}
                  formatValue={(v) => `${Math.round(v)}%`}
                  testId="full-rgb-saturation-slider"
                  dimmed={dimmed}
                  onDrag={onDragDepth}
                  onCommit={onCommitDepth}
                />
              )}
            </div>
          ) : (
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
                    className={`pressable relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full ${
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
                className="pressable flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-line-strong bg-surface text-ink-muted"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Шаблоны (волна 1) + 8 алгоритмов (волна 2) для строгого 0 Long Tasks на 4× CPU */}
          {panelStage >= 1 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {allPresets.map((preset) => {
                const isCur =
                  preset.style === 'spectrum'
                    ? style === 'spectrum'
                    : preset.style === style &&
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
                    className={`pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12.5px] ${
                      isCur
                        ? 'border-accent/50 bg-accent-soft font-semibold text-accent-bright'
                        : 'border-line bg-surface font-normal text-ink-muted'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={
                        preset.style === 'spectrum'
                          ? {
                              backgroundImage:
                                'linear-gradient(135deg, #FF4D4D 0%, #20D9B0 50%, #8A48FF 100%)',
                            }
                          : { backgroundColor: preset.colors[0] ?? '#FF7A1F' }
                      }
                    />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div aria-hidden="true" className="h-[32px]" />
          )}

          {panelStage >= 2 ? (
            <div
              role="tablist"
              aria-label="Алгоритм динамики"
              data-testid="dynamic-style-switch"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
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
                    className={`pressable flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-full border px-3 text-[12.5px] ${
                      selected
                        ? 'border-accent/45 bg-accent-soft font-semibold text-accent-bright'
                        : 'border-line bg-surface font-normal text-ink-muted'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div aria-hidden="true" className="h-[32px]" />
          )}

          <PrecisionSlider
            label={
              isSpectrum
                ? spectrumMode === 'chip'
                  ? 'Темп чипа'
                  : spectrumMode === 'gamut'
                    ? 'Темп витка'
                    : 'Полный круг 360°'
                : 'Темп'
            }
            value={
              isSpectrum
                ? Math.max(
                    MIN_SPECTRUM_CYCLE_SECONDS,
                    Math.min(MAX_SPECTRUM_CYCLE_SECONDS, stepSeconds),
                  )
                : Math.max(
                    MIN_DYNAMIC_STEP_SECONDS,
                    Math.min(MAX_DYNAMIC_STEP_SECONDS, stepSeconds),
                  )
            }
            min={isSpectrum ? MIN_SPECTRUM_CYCLE_SECONDS : MIN_DYNAMIC_STEP_SECONDS}
            max={isSpectrum ? MAX_SPECTRUM_CYCLE_SECONDS : MAX_DYNAMIC_STEP_SECONDS}
            step={isSpectrum ? 1 : 0.1}
            formatValue={(v) => (isSpectrum ? `${Math.round(v)} с` : `${v.toFixed(1)} с`)}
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
            className="grid grid-cols-2 gap-1.5"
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
                  className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-[14px] border px-3 text-[13.5px] ${
                    selected
                      ? 'border-accent/50 bg-accent-soft font-semibold text-accent-bright'
                      : 'border-line bg-surface font-normal text-ink-muted'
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
