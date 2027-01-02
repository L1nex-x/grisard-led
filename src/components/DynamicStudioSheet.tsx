import {
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Copy,
  Eraser,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import {
  appendHarmonicSteps,
  BUILTIN_DYNAMIC_PRESETS,
  DYNAMIC_STYLES,
  FULL_SPECTRUM_PRESET,
  generateHarmonicPalette,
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
} from '../ble/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { hexToRgb } from '../utils/colorMath';
import { DynamicPreviewStrip } from './DynamicPreviewStrip';
import { PrecisionSlider } from './PrecisionSlider';

const STUDIO_QUICK_COLORS = [
  '#FF3B14',
  '#FF8429',
  '#FFD057',
  '#FFE6C4',
  '#2EE09A',
  '#14C4E8',
  '#2E6BFF',
  '#8B4BFF',
  '#FF2E82',
  '#F5F7FF',
] as const;

interface DynamicStudioSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  colors: string[];
  selectedIndex: number;
  style: DynamicTransitionStyle;
  spectrumMode?: SpectrumSubMode;
  chipStyle?: ChipSpectrumStyle;
  stepSeconds: number;
  depth: number;
  brightness: number;
  savedPresets: CustomDynamicPreset[];
  customSwatchHexes?: string[];
  onSelectColorStep: (index: number) => void;
  onUpdateStepColor: (index: number, hex: string) => void;
  onAddColorStep: () => void;
  onDuplicateColorStep: (index: number) => void;
  onRemoveColorStep: (index: number) => void;
  onMoveColorStep: (index: number, delta: -1 | 1) => void;
  onReplaceAllColors: (colors: string[]) => void;
  onChangeStyle: (style: DynamicTransitionStyle) => void;
  onChangeSpectrumMode?: (mode: SpectrumSubMode) => void;
  onChangeChipStyle?: (style: ChipSpectrumStyle) => void;
  onDragStepSeconds: (sec: number) => void;
  onCommitStepSeconds: (sec: number) => void;
  onDragDepth: (depth: number) => void;
  onCommitDepth: (depth: number) => void;
  onDragBrightness: (brightness: number) => void;
  onCommitBrightness: (brightness: number) => void;
  onApplyPreset: (preset: CustomDynamicPreset) => void;
  onSaveNamedPreset: (name: string) => void;
  onDeleteSavedPreset: (id: string) => void;
}

/**
 * Студия конструктора «Динамика» v1.7.0 (безлимитное число цветов + 30 с темп + OKLab-сплайн):
 * — 7 алгоритмов движения (Перелив, Дыхание, Пульс, Огонь, Искра, Смена, Строб);
 * — Компактная прокручиваемая сетка шагов для 2..100+ цветов (0 раздувания шторки, 0 Long Tasks);
 * — «Гармония», «+4 оттенка», «Из свотчей», «До 2», Темп до 30 с, Глубина, Яркость и библиотека.
 */
export const DynamicStudioSheet = memo(function DynamicStudioSheet({
  open,
  onClose,
  title = 'Студия динамики',
  colors,
  selectedIndex,
  style,
  spectrumMode = 'gamut',
  chipStyle = 'smooth-rgb',
  stepSeconds,
  depth,
  brightness,
  savedPresets,
  customSwatchHexes = [],
  onSelectColorStep,
  onUpdateStepColor,
  onAddColorStep,
  onDuplicateColorStep,
  onRemoveColorStep,
  onMoveColorStep,
  onReplaceAllColors,
  onChangeStyle,
  onChangeSpectrumMode,
  onChangeChipStyle,
  onDragStepSeconds,
  onCommitStepSeconds,
  onDragDepth,
  onCommitDepth,
  onDragBrightness,
  onCommitBrightness,
  onApplyPreset,
  onSaveNamedPreset,
  onDeleteSavedPreset,
}: DynamicStudioSheetProps) {
  const [presetName, setPresetName] = useState('');
  const [mountStage, setMountStage] = useState<0 | 1 | 2 | 3 | 4>(0);
  const harmonyVariantRef = useRef(0);

  useEffect(() => {
    if (!open) {
      const reset = window.setTimeout(() => setMountStage(0), 260);
      return () => window.clearTimeout(reset);
    }
    const t1 = window.setTimeout(() => setMountStage(1), 55);
    const t2 = window.setTimeout(() => setMountStage(2), 115);
    const t3 = window.setTimeout(() => setMountStage(3), 175);
    const t4 = window.setTimeout(() => setMountStage(4), 240);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
    };
  }, [open]);

  const safeIdx = Math.max(0, Math.min(colors.length - 1, selectedIndex));
  const selectedHex = colors[safeIdx] ?? '#FF8429';
  const activeStyleMeta = DYNAMIC_STYLES.find((s) => s.id === style) ?? DYNAMIC_STYLES[0];

  const handleGenerateHarmony = () => {
    const nextPalette = generateHarmonicPalette(hexToRgb(selectedHex), harmonyVariantRef.current++);
    onReplaceAllColors(nextPalette);
  };

  const handleAppendHarmony = () => {
    const expanded = appendHarmonicSteps(colors, harmonyVariantRef.current++);
    onReplaceAllColors(expanded);
  };

  const handleImportSwatches = () => {
    if (customSwatchHexes.length >= 2) {
      onReplaceAllColors([...customSwatchHexes]);
    }
  };

  const handleTrimToTwo = () => {
    if (colors.length > 2) {
      onReplaceAllColors(colors.slice(0, 2));
      onSelectColorStep(0);
    }
  };

  const handleSave = () => {
    const trimmed = presetName.trim();
    onSaveNamedPreset(trimmed || `${activeStyleMeta.label} ${savedPresets.length + 1}`);
    setPresetName('');
  };

  const isSpectrum = style === 'spectrum';

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={title}
      subtitle={
        isSpectrum
          ? spectrumMode === 'chip'
            ? 'Весь RGB · автономно в чипе (Без BT)'
            : spectrumMode === 'ring'
              ? 'Весь RGB · чистый 360° круг'
              : 'Весь RGB · макс. цветов (весь охват)'
          : `${activeStyleMeta.label} · ${colors.length} цв.`
      }
    >
      {() => (
        <div data-testid="dynamic-studio-sheet" className="space-y-4">
          {/* 1. Живое 120 Гц превью (12 GPU-диодов O(1) для любого числа цветов) */}
          <DynamicPreviewStrip
            colors={colors}
            style={style}
            spectrumMode={spectrumMode}
            stepSeconds={stepSeconds}
            depth={depth}
            brightness={brightness}
            active={open && mountStage >= 4}
            height={26}
            testId="studio-preview-canvas"
          />

          {/* 2. Алгоритм движения (7 режимов) */}
          <section className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="shrink-0 text-[13px] font-semibold text-ink">Алгоритм</p>
              <span className="truncate text-right text-[12px] text-ink-muted">
                {activeStyleMeta.hint}
              </span>
            </div>
            <div
              role="tablist"
              aria-label="Алгоритмы динамики"
              data-testid="studio-algorithm-grid"
              className="grid grid-cols-4 gap-1.5"
            >
              {DYNAMIC_STYLES.map((item) => {
                const active = style === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`studio-style-${item.id}`}
                    onClick={() => onChangeStyle(item.id)}
                    className={`pressable flex h-9 cursor-pointer items-center justify-center rounded-[8px] border text-[13px] ${
                      active
                        ? 'border-accent/55 bg-accent-soft font-semibold text-accent-bright'
                        : 'border-line bg-surface-2 font-normal text-ink-muted'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Подрежим «Весь RGB» прямо в Студии */}
          {mountStage >= 1 && isSpectrum && onChangeSpectrumMode ? (
            <section className="space-y-2" style={{ contain: 'layout style' }}>
              <p className="text-[13px] font-semibold text-ink">Охват спектра</p>
              <div
                role="tablist"
                aria-label="Подрежим Весь RGB"
                className="grid grid-cols-3 rounded-full border border-line bg-surface-2 p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={spectrumMode === 'gamut'}
                  onClick={() => onChangeSpectrumMode('gamut')}
                  className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-full px-1 text-[12px] ${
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
                  onClick={() => onChangeSpectrumMode('ring')}
                  className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-full px-1 text-[12px] ${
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
                  onClick={() => onChangeSpectrumMode('chip')}
                  className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-full px-1 text-[12px] ${
                    spectrumMode === 'chip'
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  Без BT
                </button>
              </div>
              {spectrumMode === 'chip' && onChangeChipStyle ? (
                <div className="space-y-1.5">
                  <div
                    role="tablist"
                    aria-label="Стиль чипа в Студии"
                    className="grid grid-cols-3 gap-1.5"
                  >
                    {CHIP_SPECTRUM_STYLES.map((item) => {
                      const activeChip = chipStyle === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={activeChip}
                          onClick={() => onChangeChipStyle(item.id)}
                          className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-[8px] border px-1.5 text-[12px] ${
                            activeChip
                              ? 'border-accent/55 bg-accent-soft font-semibold text-accent-bright'
                              : 'border-line bg-surface-2 font-normal text-ink-muted'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11.5px] leading-snug text-ink-muted">
                    Крутится в чипе ленты · работает без Bluetooth и при закрытом Ореоле
                  </p>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 3. Безлимитная цепочка цветов (2..∞) + быстрые инструменты (скрыто в режиме «Весь RGB») */}
          {mountStage >= 1 && !isSpectrum ? (
            <section
              className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3"
              style={{ contain: 'layout style' }}
            >
              <div className="flex items-center justify-between gap-2">
                <p
                  data-testid="studio-color-count"
                  className="tabular-nums text-[13px] font-semibold text-ink"
                >
                  Палитра · {colors.length} цв.
                </p>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="studio-step-dup"
                    aria-label="Дублировать выбранный цвет"
                    onClick={() => onDuplicateColorStep(safeIdx)}
                    className="pressable flex h-7 w-7 items-center justify-center rounded-[7px] border border-line bg-surface text-ink-muted"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={safeIdx <= 0}
                    aria-label="Сдвинуть влево"
                    onClick={() => onMoveColorStep(safeIdx, -1)}
                    className="pressable flex h-7 w-7 items-center justify-center rounded-[7px] border border-line bg-surface text-ink-muted disabled:opacity-30"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={safeIdx >= colors.length - 1}
                    aria-label="Сдвинуть вправо"
                    onClick={() => onMoveColorStep(safeIdx, 1)}
                    className="pressable flex h-7 w-7 items-center justify-center rounded-[7px] border border-line bg-surface text-ink-muted disabled:opacity-30"
                  >
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-testid="studio-step-delete"
                    disabled={colors.length <= 2}
                    aria-label="Удалить шаг"
                    onClick={() => onRemoveColorStep(safeIdx)}
                    className="pressable flex h-7 w-7 items-center justify-center rounded-[7px] border border-line bg-surface text-terracotta-bright disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Компактная прокручиваемая сетка шагов — спокойно вмещает 20..100+ цветов без перегруза */}
              <div
                data-testid="studio-color-grid"
                className="flex max-h-[126px] flex-wrap items-center gap-1.5 overflow-y-auto py-1 pr-0.5"
                style={{ contain: 'layout style' }}
              >
                {colors.map((hex, idx) => {
                  const isSel = idx === safeIdx;
                  return (
                    <button
                      key={`${idx}-${hex}`}
                      type="button"
                      data-testid={`studio-color-step-${idx}`}
                      aria-label={`Шаг ${idx + 1}: ${hex}`}
                      aria-pressed={isSel}
                      onClick={() => onSelectColorStep(idx)}
                      className={`pressable relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                        isSel ? 'ring-2 ring-ink ring-offset-2 ring-offset-surface-2' : ''
                      }`}
                      style={{ backgroundColor: hex }}
                    >
                      {colors.length >= 10 && isSel ? (
                        <span className="tabular-nums text-[10px] font-bold text-black/80">
                          {idx + 1}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                <button
                  type="button"
                  data-testid="studio-add-color"
                  aria-label="Добавить цвет"
                  onClick={onAddColorStep}
                  className="pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-muted"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {/* Быстрые массовые действия: Гармония / +4 оттенка / Из свотчей / До 2 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="studio-harmony-button"
                  onClick={handleGenerateHarmony}
                  className="pressable inline-flex h-7 items-center gap-1 rounded-[7px] bg-accent-soft px-2 text-[12px] font-semibold text-accent-bright"
                >
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  Гармония
                </button>
                <button
                  type="button"
                  data-testid="studio-extend-harmony-button"
                  onClick={handleAppendHarmony}
                  className="pressable inline-flex h-7 items-center gap-1 rounded-[7px] border border-line bg-surface px-2 text-[12px] font-medium text-ink"
                >
                  <Plus className="h-3 w-3 text-accent-bright" aria-hidden="true" />4 оттенка
                </button>
                {customSwatchHexes.length >= 2 ? (
                  <button
                    type="button"
                    data-testid="studio-import-swatches-button"
                    onClick={handleImportSwatches}
                    className="pressable inline-flex h-7 items-center gap-1 rounded-[7px] border border-line bg-surface px-2 text-[12px] font-medium text-ink-muted"
                  >
                    <Palette className="h-3 w-3" aria-hidden="true" />
                    Из свотчей
                  </button>
                ) : null}
                {colors.length > 2 ? (
                  <button
                    type="button"
                    data-testid="studio-trim-two-button"
                    onClick={handleTrimToTwo}
                    className="pressable ml-auto inline-flex h-7 items-center gap-1 rounded-[7px] border border-line bg-surface px-2 text-[12px] font-medium text-ink-muted"
                  >
                    <Eraser className="h-3 w-3" aria-hidden="true" />
                    До 2
                  </button>
                ) : null}
              </div>

              {/* Выбор цвета для активного шага прямо в Студии */}
              <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5">
                <div className="flex flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                  {STUDIO_QUICK_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Установить цвет ${hex} для шага ${safeIdx + 1}`}
                      onClick={() => onUpdateStepColor(safeIdx, hex)}
                      className={`pressable h-6 w-6 shrink-0 rounded-full ${
                        selectedHex.toUpperCase() === hex
                          ? 'ring-2 ring-ink ring-offset-1 ring-offset-surface-2'
                          : 'ring-1 ring-black/15'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                {mountStage >= 3 ? (
                  <label
                    className="pressable flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2 text-[12px] font-medium text-ink"
                    title="Точный цвет шага"
                  >
                    <span
                      aria-hidden="true"
                      className="h-3.5 w-3.5 rounded-full ring-1 ring-line-strong"
                      style={{ backgroundColor: selectedHex }}
                    />
                    <span>Свой</span>
                    <input
                      type="color"
                      value={selectedHex}
                      onChange={(e) => onUpdateStepColor(safeIdx, e.target.value.toUpperCase())}
                      className="sr-only"
                    />
                  </label>
                ) : null}
              </div>
            </section>
          ) : null}

          {/* 4. Регуляторы Темп (до 30 с или 5..180 с для «Весь RGB») / Глубина (волна 2) */}
          {mountStage >= 2 ? (
            <section className="space-y-3" style={{ contain: 'layout style' }}>
              <PrecisionSlider
                label={
                  isSpectrum
                    ? spectrumMode === 'chip'
                      ? 'Темп чипа'
                      : spectrumMode === 'ring'
                        ? 'Полный круг 360°'
                        : 'Темп витка'
                    : 'Темп эффекта'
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
                testId="studio-tempo-slider"
                onDrag={onDragStepSeconds}
                onCommit={onCommitStepSeconds}
              />
              {!(isSpectrum && spectrumMode === 'chip') ? (
                <PrecisionSlider
                  label={
                    isSpectrum
                      ? spectrumMode === 'ring'
                        ? 'Насыщенность спектра'
                        : 'Охват пастели'
                      : 'Глубина и контраст'
                  }
                  value={depth}
                  min={0}
                  max={100}
                  step={1}
                  formatValue={(v) => `${Math.round(v)}%`}
                  testId="studio-depth-slider"
                  onDrag={onDragDepth}
                  onCommit={onCommitDepth}
                />
              ) : null}
            </section>
          ) : null}

          {/* 5. Яркость эффекта + сохранение именованного эффекта (волна 3) */}
          {mountStage >= 3 ? (
            <section className="space-y-3" style={{ contain: 'layout style' }}>
              <PrecisionSlider
                label="Яркость эффекта"
                value={brightness}
                min={1}
                max={100}
                step={1}
                formatValue={(v) => `${Math.round(v)}%`}
                testId="studio-brightness-slider"
                onDrag={onDragBrightness}
                onCommit={onCommitBrightness}
              />
              <div className="space-y-2 border-t border-line pt-3.5">
                <p className="text-[13px] font-semibold text-ink">Сохранить в библиотеку</p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    data-testid="studio-save-name-input"
                    maxLength={28}
                    placeholder="Например: Уютный вечер"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSave();
                    }}
                    className="h-10 min-w-0 flex-1 rounded-[9px] border border-line bg-surface-2 px-3 text-[13.5px] text-ink placeholder:text-ink-subtle outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    data-testid="studio-save-button"
                    onClick={handleSave}
                    className="btn-primary inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[9px] px-3.5 text-[13.5px] font-semibold"
                  >
                    <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                    Сохранить
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          {/* 6. 6 готовых шаблонов + пользовательская библиотека (волна 4) */}
          {mountStage >= 4 ? (
            <section
              className="space-y-2 border-t border-line pt-3.5"
              style={{ contain: 'layout style' }}
            >
              <p className="text-[13px] font-semibold text-ink">Шаблоны и библиотека</p>
              <div className="grid grid-cols-2 gap-1.5">
                {[FULL_SPECTRUM_PRESET, ...BUILTIN_DYNAMIC_PRESETS].map((preset) => {
                  const orbBg =
                    preset.style === 'spectrum'
                      ? 'conic-gradient(#FF2E4D, #FF9B26, #E8F530, #18E08A, #18B8FF, #8A48FF, #FF2E4D)'
                      : `linear-gradient(135deg, ${preset.colors.slice(0, 3).join(', ')})`;
                  const active =
                    preset.style === 'spectrum'
                      ? style === 'spectrum'
                      : preset.style === style &&
                        preset.colors.length === colors.length &&
                        preset.colors.every((c, i) => c === colors[i]);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`studio-template-${preset.id}`}
                      onClick={() => onApplyPreset(preset)}
                      className={`pressable flex h-10 items-center gap-2 rounded-[9px] border px-2.5 text-left ${
                        active
                          ? 'border-accent/55 bg-accent-soft text-accent-bright'
                          : 'border-line bg-surface-2 text-ink'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/20"
                        style={{ backgroundImage: orbBg }}
                      />
                      <span className="truncate text-[13px] font-medium">{preset.name}</span>
                    </button>
                  );
                })}
              </div>

              {savedPresets.length > 0 ? (
                <div className="space-y-1.5 pt-1" data-testid="studio-saved-list">
                  {savedPresets.map((preset) => {
                    const orbBg = `linear-gradient(135deg, ${preset.colors.slice(0, 3).join(', ')})`;
                    return (
                      <div
                        key={preset.id}
                        className="flex items-center justify-between gap-2 rounded-[9px] border border-line bg-surface-2 px-2.5 py-1.5"
                      >
                        <button
                          type="button"
                          data-testid={`studio-saved-${preset.id}`}
                          onClick={() => onApplyPreset(preset)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 rounded-full"
                            style={{ backgroundImage: orbBg }}
                          />
                          <span className="truncate text-[13px] font-medium text-ink">
                            {preset.name}
                          </span>
                          <span className="tabular-nums shrink-0 text-[11.5px] text-ink-subtle">
                            {preset.colors.length} цв.
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Удалить ${preset.name}`}
                          onClick={() => onDeleteSavedPreset(preset.id)}
                          className="pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-ink-muted"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </ModalDialog>
  );
});
