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
 * Приборный 120 Гц фейдер с утопленным жёлобом, калиброванной шкалой и фрезерованной кареткой:
 * — Тап в любую точку мгновенно выставляет уровень;
 * — 0 React setState, 0 forced reflow, строго GPU scaleX + translate3d;
 * — Финальное значение фиксируется на pointerup.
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
      fillRef.current.style.transform = `scaleX(${Math.max(0.015, ratio).toFixed(4)})`;
    }
    if (thumbRef.current) {
      const pad = 11;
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
      className="w-full space-y-1 transition-opacity duration-200 ease-[var(--ease-out)]"
      style={{ opacity: dimmed ? 0.45 : 1 }}
    >
      <div className="flex items-baseline justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-muted">
          <Icon className="h-[15px] w-[15px] text-accent-bright" aria-hidden="true" />
          <span>{label}</span>
        </div>
        <span
          ref={valueLabelRef}
          data-testid={`${testId}-value`}
          className={`font-mono-tech font-semibold leading-none text-ink ${
            compact ? 'text-[16px]' : 'text-[19px]'
          }`}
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
        className={`recessed-well fader-ticks relative w-full cursor-pointer select-none overflow-hidden rounded-[9px] ${
          compact ? 'h-8' : 'h-10'
        }`}
        style={{ touchAction: 'none' }}
      >
        {/* Анодированная шкала заполнения (строго GPU scaleX) */}
        <div
          ref={fillRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 origin-left bg-accent/26 will-change-transform"
        />

        {/* Фрезерованная каретка-ползунок с центральной риской (строго GPU translate3d) */}
        <span
          ref={thumbRef}
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 left-0 flex w-[13px] items-center justify-center rounded-[4px] will-change-transform ${
            compact ? 'h-[20px]' : 'h-[26px]'
          }`}
          style={{
            backgroundColor: 'var(--fader-cap-bg)',
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.36)',
          }}
        >
          <span
            className={`w-[2px] rounded-[1px] ${compact ? 'h-2.5' : 'h-3.5'}`}
            style={{ backgroundColor: 'var(--fader-cap-groove)' }}
          />
        </span>
      </div>
    </div>
  );
});
