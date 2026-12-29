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
        className="recessed-well flex flex-wrap items-center justify-center gap-[5px] rounded-[10px] p-1.5"
      >
        {/* Пользовательские избранные клавиши (долгое нажатие 460 мс удаляет) */}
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
              className={`pressable relative flex h-[29px] w-[29px] shrink-0 select-none items-center justify-center rounded-[6px] border ${
                active
                  ? 'scale-[1.06] border-ink ring-2 ring-ink ring-offset-1 ring-offset-well'
                  : 'border-black/25'
              }`}
              style={{
                backgroundColor: swatch.hex,
                WebkitTouchCallout: 'none',
                boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.28)',
              }}
            >
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] rounded-[2px] bg-black/50 ring-1 ring-white/75"
              />
            </button>
          );
        })}

        {/* 8 тактильных цветовых клавиш-свотчей */}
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
              className={`pressable h-[29px] w-[29px] shrink-0 rounded-[6px] border ${
                active
                  ? 'scale-[1.06] border-ink ring-2 ring-ink ring-offset-1 ring-offset-well'
                  : 'border-black/25'
              }`}
              style={{
                backgroundColor: swatch.hex,
                boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.28)',
              }}
            />
          );
        })}

        {/* Клавиша «+» для сохранения текущего оттенка в лоток */}
        <button
          type="button"
          data-testid="add-swatch-button"
          aria-label="Сохранить текущий цвет в избранные"
          onClick={onAddCurrent}
          className="hw-key flex h-[29px] w-[29px] shrink-0 items-center justify-center rounded-[6px] text-ink"
        >
          <Plus className="h-[16px] w-[16px]" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
});
