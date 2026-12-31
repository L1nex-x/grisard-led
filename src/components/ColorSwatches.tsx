import { Image as ImageIcon, Plus } from 'lucide-react';
import { memo, useRef } from 'react';
import type { RgbColor } from '../ble/types';
import type { CustomSwatch } from '../storage/storage';
import { hexToRgb, kelvinToRgb, rgbToHex } from '../utils/colorMath';

export interface PresetSwatch {
  id: string;
  name: string;
  hex: string;
}

export const PRESET_SWATCHES: readonly PresetSwatch[] = [
  { id: 'warm-white', name: 'Янтарный белый', hex: '#FFE0B5' },
  { id: 'cool-white', name: 'Дневной свет', hex: '#EBF4FF' },
  { id: 'coral', name: 'Янтарный коралл', hex: '#F48449' },
  { id: 'crimson', name: 'Малиновый', hex: '#F03E5E' },
  { id: 'blue', name: 'Кобальт', hex: '#3D7BFF' },
  { id: 'violet', name: 'Фиолетовый', hex: '#9452FF' },
  { id: 'mint', name: 'Изумрудная мята', hex: '#20D9B0' },
] as const;

const WARM_2700K_RGB = kelvinToRgb(2700, 0.86);
const WARM_2700K_HEX = rgbToHex(WARM_2700K_RGB);

interface ColorSwatchesProps {
  currentColor: RgbColor;
  customSwatches: CustomSwatch[];
  dimmed?: boolean;
  onSelectColor: (rgb: RgbColor) => void;
  onAddCurrent: () => void;
  onRemoveCustom: (id: string) => void;
  onOpenPhotoPalette: () => void;
  onQuickWarmWhite: (rgb: RgbColor) => void;
}

const LONG_PRESS_MS = 460;

/**
 * Воздушная палитра бусин «Ореол» v1.8.0 (вкладка «Цвет»):
 * — Крупные 34px бусины без рамок-коробок + кнопка «+» прямо в ряду;
 * — Ниже — пара мягких пилюль «Цвет по фото» и «Тёплый 2700K».
 */
export const ColorSwatches = memo(function ColorSwatches({
  currentColor,
  customSwatches,
  dimmed = false,
  onSelectColor,
  onAddCurrent,
  onRemoveCustom,
  onOpenPhotoPalette,
  onQuickWarmWhite,
}: ColorSwatchesProps) {
  const currentHex = rgbToHex(currentColor);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    startPosRef.current = null;
  };

  return (
    <section
      aria-label="Избранные цвета"
      className="flex w-full flex-col gap-3.5 transition-opacity duration-200 ease-[var(--ease-out)]"
      style={{ opacity: dimmed ? 0.38 : 1 }}
    >
      <div
        data-testid="swatches-rail"
        className="flex flex-wrap items-center justify-between gap-y-2.5 px-0.5"
      >
        {customSwatches.map((swatch) => {
          const active = swatch.hex === currentHex;
          return (
            <button
              key={swatch.id}
              type="button"
              data-testid={`swatch-custom-${swatch.id}`}
              data-custom-swatch="true"
              aria-label={`${swatch.name} (избранный, долгое нажатие удалит)`}
              aria-pressed={active}
              title="Долгое нажатие удалит цвет"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                longPressTriggeredRef.current = false;
                clearLongPress();
                startPosRef.current = { x: e.clientX, y: e.clientY };
                longPressTimerRef.current = window.setTimeout(() => {
                  longPressTriggeredRef.current = true;
                  longPressTimerRef.current = null;
                  onRemoveCustom(swatch.id);
                }, LONG_PRESS_MS);
              }}
              onPointerMove={(e) => {
                if (!startPosRef.current) return;
                if (
                  Math.hypot(e.clientX - startPosRef.current.x, e.clientY - startPosRef.current.y) >
                  10
                ) {
                  clearLongPress();
                }
              }}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onPointerLeave={clearLongPress}
              onClick={() => {
                if (longPressTriggeredRef.current) {
                  longPressTriggeredRef.current = false;
                  return;
                }
                onSelectColor(hexToRgb(swatch.hex));
              }}
              className={`pressable relative flex h-[36px] w-[36px] shrink-0 cursor-pointer select-none items-center justify-center rounded-full ${
                active
                  ? 'scale-[1.06] ring-2 ring-ink ring-offset-2 ring-offset-canvas'
                  : 'ring-1 ring-line-strong'
              }`}
              style={{ backgroundColor: swatch.hex, WebkitTouchCallout: 'none' }}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-black/45" />
            </button>
          );
        })}

        {PRESET_SWATCHES.map((swatch) => {
          const active = swatch.hex === currentHex;
          return (
            <button
              key={swatch.id}
              type="button"
              data-testid={`swatch-${swatch.id}`}
              aria-label={swatch.name}
              aria-pressed={active}
              onClick={() => onSelectColor(hexToRgb(swatch.hex))}
              className={`pressable h-[36px] w-[36px] shrink-0 cursor-pointer rounded-full ${
                active
                  ? 'scale-[1.06] ring-2 ring-ink ring-offset-2 ring-offset-canvas'
                  : 'ring-1 ring-line-strong'
              }`}
              style={{ backgroundColor: swatch.hex }}
            />
          );
        })}

        <button
          type="button"
          data-testid="add-swatch-button"
          aria-label="Сохранить текущий цвет в избранное"
          title="Сохранить текущий цвет"
          onClick={onAddCurrent}
          className="pressable flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-line-strong bg-surface text-ink-muted"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Пара быстрых 1-тап действий: Тёплый белый и Цвет по фото */}
      <div className="flex items-center justify-center gap-2.5">
        <button
          type="button"
          data-testid="quick-warm-2700k"
          aria-pressed={currentHex === WARM_2700K_HEX}
          onClick={() => onQuickWarmWhite(WARM_2700K_RGB)}
          className={`pressable inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border px-4 text-[13.5px] font-medium ${
            currentHex === WARM_2700K_HEX
              ? 'border-accent/50 bg-accent-soft text-accent-bright'
              : 'border-line bg-surface text-ink'
          }`}
        >
          <span
            aria-hidden="true"
            className="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/20"
            style={{ backgroundColor: WARM_2700K_HEX }}
          />
          <span>Тёплый белый</span>
        </button>

        <button
          type="button"
          data-testid="open-photo-palette"
          onClick={onOpenPhotoPalette}
          className="pressable inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border border-line bg-surface px-4 text-[13.5px] font-medium text-ink"
        >
          <ImageIcon className="h-4 w-4 text-accent-bright" aria-hidden="true" />
          <span>Цвет по фото</span>
        </button>
      </div>
    </section>
  );
});
