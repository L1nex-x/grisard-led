import type { LucideIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef } from 'react';

interface BrightnessBarProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  formatValue?: (val: number) => string;
  icon: LucideIcon;
  testId: string;
  compact?: boolean;
  dimmed?: boolean;
  onDrag: (value: number) => void;
  onCommit: (value: number) => void;
}

/**
 * Монолитный тактильный бар яркости / темпа / скорости / чувствительности (120 Гц, 0 setState в драге).
 * Поддерживает дробные шаги (например, step = 0.1 для темпа динамики 0.8..15 с).
 */
export const BrightnessBar = memo(function BrightnessBar({
  label,
  value,
  min = 1,
  max = 100,
  step = 1,
  unit = '%',
  formatValue,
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

  const snapVal = useCallback(
    (v: number) => {
      const clamped = Math.max(min, Math.min(max, v));
      if (step >= 1) return Math.round(clamped / step) * step;
      const snapped = Math.round(clamped / step) * step;
      return Math.round(snapped * 100) / 100;
    },
    [min, max, step],
  );

  const displayText = useCallback(
    (v: number) => (formatValue ? formatValue(v) : `${v}${unit}`),
    [formatValue, unit],
  );

  const paintDom = useCallback(() => {
    const val = currentValRef.current;
    const ratio = (val - min) / Math.max(0.0001, max - min);

    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${Math.max(0.02, ratio).toFixed(4)})`;
    }
    if (valueLabelRef.current) {
      valueLabelRef.current.textContent = displayText(val);
    }
    if (trackRef.current) {
      trackRef.current.setAttribute('aria-valuenow', String(val));
    }
  }, [min, max, displayText]);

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

  const mountedRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (activePointerIdRef.current !== null) return;
    currentValRef.current = snapVal(value);
    paintDom();
  }, [value, snapVal, paintDom]);

  const valueFromClientX = useCallback(
    (clientX: number): number => {
      const rect = rectRef.current;
      if (!rect || rect.width <= 0) return currentValRef.current;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return snapVal(min + ratio * (max - min));
    },
    [min, max, snapVal],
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
    const keyStep = step >= 1 ? 5 : step * 5;
    let delta = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = keyStep;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -keyStep;
    else if (e.key === 'Home') delta = min - currentValRef.current;
    else if (e.key === 'End') delta = max - currentValRef.current;
    else return;

    e.preventDefault();
    const next = snapVal(currentValRef.current + delta);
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
      <div
        ref={fillRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 origin-left bg-accent/32 will-change-transform"
        style={{
          transform: `scaleX(${Math.max(0.02, (value - min) / Math.max(0.0001, max - min)).toFixed(4)})`,
        }}
      />

      <div className="pointer-events-none relative z-10 flex h-full items-center justify-between px-4">
        <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <Icon className="h-[17px] w-[17px] text-accent-bright" aria-hidden="true" />
          <span>{label}</span>
        </div>
        <span
          ref={valueLabelRef}
          data-testid={`${testId}-value`}
          className={`font-display tabular-nums font-semibold leading-none text-ink ${
            compact ? 'text-[16px]' : 'text-[20px]'
          }`}
        >
          {displayText(value)}
        </span>
      </div>
    </div>
  );
});
