import type { LucideIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef } from 'react';

interface TactileSliderProps {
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
 * Широкий 120 Гц тактильный ползунок под большой палец (яркость / скорость):
 * — Тап в любую точку сразу выставляет нужное значение;
 * — Во время движения: 0 React setState, 0 изменения width/height, строго GPU scaleX + translate3d;
 * — Финальное значение отправляется на pointerup.
 */
export const TactileSlider = memo(function TactileSlider({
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
}: TactileSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const valueLabelRef = useRef<HTMLSpanElement | null>(null);

  const currentValRef = useRef<number>(value);
  const rectRef = useRef<DOMRect | null>(null);
  const trackWidthRef = useRef<number>(320);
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
    const width = trackWidthRef.current;

    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${Math.max(0.02, ratio).toFixed(4)})`;
    }
    if (thumbRef.current) {
      const pad = 10;
      const thumbX = pad + ratio * Math.max(1, width - pad * 2);
      thumbRef.current.style.transform = `translate3d(${thumbX.toFixed(1)}px, -50%, 0) translateX(-50%)`;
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
    const el = trackRef.current;
    if (!el) return;
    paintDom();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect.width > 0) {
          trackWidthRef.current = entry.contentRect.width;
          paintDom();
        }
      });
      ro.observe(el);
    }
    return () => {
      ro?.disconnect();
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
    const rect = e.currentTarget.getBoundingClientRect();
    rectRef.current = rect;
    if (rect.width > 0) trackWidthRef.current = rect.width;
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
      className={`w-full transition-opacity duration-200 ease-[var(--ease-out)] ${compact ? 'space-y-1.5' : 'space-y-1.5'}`}
      style={{ opacity: dimmed ? 0.48 : 1 }}
    >
      <div className="flex items-baseline justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2 text-[13.5px] font-semibold text-ink-muted">
          <Icon className="h-4 w-4 text-accent-bright" aria-hidden="true" />
          <span>{label}</span>
        </div>
        <span
          ref={valueLabelRef}
          data-testid={`${testId}-value`}
          className={`font-display font-semibold leading-none text-ink tabular-nums ${compact ? 'text-[18px]' : 'text-[21px]'}`}
        >
          {value}
          {unit}
        </span>
      </div>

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
        className={`surface-card relative w-full cursor-pointer select-none overflow-hidden ${compact ? 'h-9 rounded-[12px]' : 'h-10 rounded-[14px]'}`}
        style={{ touchAction: 'none' }}
      >
        {/* Заполненная часть дорожки (строго GPU scaleX) */}
        <div
          ref={fillRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 origin-left bg-accent/34 will-change-transform"
        />

        {/* Тактильный вертикальный ползунок-риска (строго GPU translate3d) */}
        <span
          ref={thumbRef}
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 left-0 w-1.5 rounded-full bg-accent-bright will-change-transform ${compact ? 'h-4' : 'h-5'}`}
          style={{ boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)' }}
        />
      </div>
    </div>
  );
});
