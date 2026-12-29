import { Plus } from 'lucide-react';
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
  { id: 'red', name: 'Красный', hex: '#FF2D20' },
  { id: 'orange', name: 'Оранжевый', hex: '#FF7A14' },
  { id: 'blue', name: 'Синий', hex: '#246BFF' },
  { id: 'violet', name: 'Фиолетовый', hex: '#8E3DFF' },
  { id: 'turquoise', name: 'Бирюзовый', hex: '#00CFD5' },
  { id: 'mint', name: 'Мятный', hex: '#2EE59D' },
] as const;

interface ColorSwatchesProps {
  currentColor: RgbColor;
  customSwatches: CustomSwatch[];
  onSelectColor: (rgb: RgbColor) => void;
  onAddCurrent: () => void;
  onRemoveCustom: (id: string) => void;
}

const LONG_PRESS_MS = 460;

export const ColorSwatches = memo(function ColorSwatches({
  currentColor,
  customSwatches,
  onSelectColor,
  onAddCurrent,
  onRemoveCustom,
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
    <section aria-label="Быстрые цвета" className="w-full">
      <div
        data-testid="swatches-rail"
        className="flex flex-wrap items-center justify-center gap-x-[6px] gap-y-2.5 py-1"
      >
        {/* Пользовательские избранные цвета (долгое нажатие — удалить) */}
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
              className={`pressable relative flex h-[33px] w-[33px] shrink-0 select-none items-center justify-center rounded-full border ${
                active
                  ? 'scale-[1.06] border-ink ring-2 ring-ink ring-offset-2 ring-offset-canvas'
                  : 'border-line-strong'
              }`}
              style={{ backgroundColor: swatch.hex, WebkitTouchCallout: 'none' }}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-black/45 ring-1 ring-white/70"
              />
            </button>
          );
        })}

        {/* 8 базовых цветовых свотчей в эстетике «Формы» */}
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
              className={`pressable h-[33px] w-[33px] shrink-0 rounded-full border ${
                active
                  ? 'scale-[1.06] border-ink ring-2 ring-ink ring-offset-2 ring-offset-canvas'
                  : 'border-line-strong'
              }`}
              style={{ backgroundColor: swatch.hex }}
            />
          );
        })}

        {/* Кнопка «+» для сохранения текущего цвета в 1 тап */}
        <button
          type="button"
          data-testid="add-swatch-button"
          aria-label="Сохранить текущий цвет в избранные"
          onClick={onAddCurrent}
          className="pressable surface-pill flex h-[33px] w-[33px] shrink-0 items-center justify-center rounded-full text-ink"
        >
          <Plus className="h-[17px] w-[17px]" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
});
