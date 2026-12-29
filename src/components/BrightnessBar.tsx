import type { LucideIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef } from 'react';

interface BrightnessBarProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  icon: LucideIcon;
  testId: string;
  compact?: boolean;
  dimmed?: boolean;
  onDrag: (value: number) => void;
  onCommit: (value: number) => void;
}

/**
 * Монолитный тактильный бар яркости / скорости / чувствительности (Apple Home / iOS Control Center):
 * — Без рамок, без делений и без внешних подписей: иконка, название и крупный процент живут прямо внутри бара;
 * — Тап в любую точку сразу ставит уровень;
 * — 0 React setState в драге, строго GPU scaleX + translate3d на 120 Гц + ResizeObserver.
 */
export const BrightnessBar = memo(function BrightnessBar({
  label,
  value,
  min = 1,
  max = 100,
  unit = '%',
  icon: Icon,
  testId,
  compact = false,
  dimmed = false,
  onDrag,
  onCommit,
}: BrightnessBarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const valueLabelRef = useRef<HTMLSpanElement | null>(null);

  const currentValRef = useRef<number>(value);
  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);

  const clampVal = useCallback(
    (v: number) => Math.max(min, Math.min(max, Math.round(v))),
    [min, max],
  );

  const paintDom = useCallback(() => {
    const val = currentValRef.current;
    const ratio = (val - min) / Math.max(1, max - min);

    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${Math.max(0.02, ratio).toFixed(4)})`;
    }
    if (valueLabelRef.current) {
      valueLabelRef.current.textContent = `${val}${unit}`;
    }
    if (trackRef.current) {
      trackRef.current.setAttribute('aria-valuenow', String(val));
    }
  }, [min, max, unit]);

  const schedulePaint = useCallback(() => {
    dirtyRef.current = true;
    if (rafRef.current !== 0) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      paintDom();
    });
  }, [paintDom]);

  useEffect(() => {
    paintDom();
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [paintDom]);

  useEffect(() => {
    if (activePointerIdRef.current !== null) return;
    currentValRef.current = clampVal(value);
    paintDom();
  }, [value, clampVal, paintDom]);

  const valueFromClientX = useCallback(
    (clientX: number): number => {
      const rect = rectRef.current;
      if (!rect || rect.width <= 0) return currentValRef.current;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return clampVal(min + ratio * (max - min));
    },
    [min, max, clampVal],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null) return;
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    rectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);

    const next = valueFromClientX(e.clientX);
    currentValRef.current = next;
    schedulePaint();
    onDrag(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const next = valueFromClientX(e.clientX);
    if (next === currentValRef.current) return;
    currentValRef.current = next;
    schedulePaint();
    onDrag(next);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const next = valueFromClientX(e.clientX);
    currentValRef.current = next;
    activePointerIdRef.current = null;
    rectRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    dirtyRef.current = false;
    paintDom();
    onCommit(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = 5;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -5;
    else if (e.key === 'Home') delta = min - currentValRef.current;
    else if (e.key === 'End') delta = max - currentValRef.current;
    else return;

    e.preventDefault();
    const next = clampVal(currentValRef.current + delta);
    currentValRef.current = next;
    paintDom();
    onCommit(next);
  };

  return (
    <div
      ref={trackRef}
      data-testid={testId}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
      className={`relative w-full cursor-pointer select-none overflow-hidden transition-opacity duration-200 ease-[var(--ease-out)] ${
        compact ? 'h-[42px] rounded-[14px] bg-surface-2' : 'h-[54px] rounded-[20px] bg-surface'
      }`}
      style={{
        opacity: dimmed ? 0.42 : 1,
        touchAction: 'none',
      }}
    >
      {/* Живая заливка в цвете света (строго GPU scaleX, чистый срез без палочек поверх иконок) */}
      <div
        ref={fillRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 origin-left bg-accent/34 will-change-transform"
      />

      {/* Подпись и крупный процент прямо внутри монолитного бара */}
      <div className="pointer-events-none relative z-10 flex h-full items-center justify-between px-4">
        <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <Icon className="h-[17px] w-[17px] text-accent-bright" aria-hidden="true" />
          <span>{label}</span>
        </div>
        <span
          ref={valueLabelRef}
          data-testid={`${testId}-value`}
          className={`tabular-nums font-semibold leading-none text-ink ${
            compact ? 'text-[15px]' : 'text-[18px]'
          }`}
        >
          {value}
          {unit}
        </span>
      </div>
    </div>
  );
});
