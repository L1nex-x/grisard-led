import { Image as ImageIcon, Plus } from 'lucide-react';
import { memo, useRef } from 'react';
import type { RgbColor } from '../ble/types';
import type { CustomSwatch } from '../storage/storage';
import { hexToRgb, rgbToHex } from '../utils/colorMath';

export interface PresetSwatch {
  id: string;
  name: string;
  hex: string;
}

export const PRESET_SWATCHES: readonly PresetSwatch[] = [
  { id: 'warm-white', name: 'Тёплый белый', hex: '#FFE1B3' },
  { id: 'cool-white', name: 'Холодный белый', hex: '#E8F3FF' },
  { id: 'red', name: 'Красный', hex: '#FF3B30' },
  { id: 'orange', name: 'Оранжевый', hex: '#FF8426' },
  { id: 'blue', name: 'Синий', hex: '#2B72FF' },
  { id: 'violet', name: 'Фиолетовый', hex: '#9347FF' },
  { id: 'turquoise', name: 'Бирюзовый', hex: '#0CD0D6' },
  { id: 'mint', name: 'Мятный', hex: '#34E39B' },
] as const;

interface ColorSwatchesProps {
  currentColor: RgbColor;
  customSwatches: CustomSwatch[];
  dimmed?: boolean;
  onSelectColor: (rgb: RgbColor) => void;
  onAddCurrent: () => void;
  onRemoveCustom: (id: string) => void;
  onOpenPhotoPalette: () => void;
}

const LONG_PRESS_MS = 460;

/**
 * Студийная палитра избранного v1.3.0 (вкладка «Цвет»):
 * — Крупные 34px цветовые диски без коробки-контейнера;
 * — Под палитрой — чёткая архитектурная пара инструментов: «Сохранить оттенок» и «Подобрать по фото».
 */
export const ColorSwatches = memo(function ColorSwatches({
  currentColor,
  customSwatches,
  dimmed = false,
  onSelectColor,
  onAddCurrent,
  onRemoveCustom,
  onOpenPhotoPalette,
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
      className="flex w-full flex-col gap-4 transition-opacity duration-200 ease-[var(--ease-out)]"
      style={{ opacity: dimmed ? 0.38 : 1 }}
    >
      <div
        data-testid="swatches-rail"
        className="flex flex-wrap items-center justify-between gap-y-2.5"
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
              className={`pressable relative flex h-[34px] w-[34px] shrink-0 select-none items-center justify-center rounded-full ${
                active ? 'scale-[1.08] ring-2 ring-ink ring-offset-2 ring-offset-canvas' : ''
              }`}
              style={{ backgroundColor: swatch.hex, WebkitTouchCallout: 'none' }}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-black/50" />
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
              className={`pressable h-[34px] w-[34px] shrink-0 rounded-full ${
                active ? 'scale-[1.08] ring-2 ring-ink ring-offset-2 ring-offset-canvas' : ''
              }`}
              style={{ backgroundColor: swatch.hex }}
            />
          );
        })}
      </div>

      {/* Инструментальная строка с hairline-разделителем (без плавающих серых карточек) */}
      <div className="grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface/65">
        <button
          type="button"
          data-testid="add-swatch-button"
          onClick={onAddCurrent}
          className="pressable flex h-10 cursor-pointer items-center justify-center gap-2 px-3 text-[13.5px] font-medium text-ink"
        >
          <Plus className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          <span>В избранное</span>
        </button>

        <button
          type="button"
          data-testid="open-photo-palette"
          onClick={onOpenPhotoPalette}
          className="pressable flex h-10 cursor-pointer items-center justify-center gap-2 px-3 text-[13.5px] font-medium text-ink"
        >
          <ImageIcon className="h-4 w-4 text-accent-bright" aria-hidden="true" />
          <span>По фото</span>
        </button>
      </div>
    </section>
  );
});
