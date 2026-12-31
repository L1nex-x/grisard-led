import { memo, useCallback, useEffect, useRef } from 'react';

interface PrecisionSliderProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  formatValue?: (val: number) => string;
  testId: string;
  dimmed?: boolean;
  onDrag: (value: number) => void;
  onCommit: (value: number) => void;
}

/**
 * Прецизионный студийный горизонтальный фейдер v1.3.0 (для Темпа, Скорости, Чувствительности):
 * — Без пухлой овальной капсулы: чёткая подпись + значение и утопленный 10px канал с вертикальной кареткой;
 * — 120 Гц, 0 React setState в драге, строго GPU scaleX + translate3d.
 */
export const PrecisionSlider = memo(function PrecisionSlider({
  label,
  value,
  min = 1,
  max = 100,
  step = 1,
  unit = '%',
  formatValue,
  testId,
  dimmed = false,
  onDrag,
  onCommit,
}: PrecisionSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const valueLabelRef = useRef<HTMLSpanElement | null>(null);

  const currentValRef = useRef<number>(value);
  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragLockedRef = useRef<boolean>(false);
  const rafRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(false);

  const snapVal = useCallback(
    (v: number) => {
      const clamped = Math.max(min, Math.min(max, v));
      if (step >= 1) return Math.round(clamped / step) * step;
      return Math.round(Math.round(clamped / step) * step * 100) / 100;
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
    const isTouch = e.pointerType === 'touch';
    activePointerIdRef.current = e.pointerId;
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    rectRef.current = e.currentTarget.getBoundingClientRect();

    if (isTouch) {
      // На тач-экране откладываем захват до горизонтального движения > 8px,
      // чтобы вертикальный скролл панели никогда не сбивал значение ползунка!
      dragLockedRef.current = false;
      return;
    }

    e.preventDefault();
    dragLockedRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const next = valueFromClientX(e.clientX);
    currentValRef.current = next;
    schedulePaint();
    onDrag(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;

    if (!dragLockedRef.current) {
      const dx = Math.abs(e.clientX - pointerStartRef.current.x);
      const dy = Math.abs(e.clientY - pointerStartRef.current.y);
      if (Math.hypot(dx, dy) < 8) return;
      if (dy > dx) {
        // Пользователь скроллит вертикально — мгновенно отпускаем ползунок без изменения значения
        activePointerIdRef.current = null;
        rectRef.current = null;
        return;
      }
      dragLockedRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    const next = valueFromClientX(e.clientX);
    if (next === currentValRef.current) return;
    currentValRef.current = next;
    schedulePaint();
    onDrag(next);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const wasLocked = dragLockedRef.current;
    const isCancel = e.type === 'pointercancel';

    activePointerIdRef.current = null;
    dragLockedRef.current = false;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    dirtyRef.current = false;

    // Если браузер перехватил касание под вертикальный скролл (pointercancel до горизонтального lock) — не меняем!
    if (isCancel && !wasLocked) {
      rectRef.current = null;
      return;
    }

    const next = valueFromClientX(e.clientX);
    rectRef.current = null;
    currentValRef.current = next;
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

  const initialRatio = Math.max(0.02, (value - min) / Math.max(0.0001, max - min));

  return (
    <div
      className="space-y-1.5 transition-opacity duration-200 ease-[var(--ease-out)]"
      style={{ opacity: dimmed ? 0.4 : 1 }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-ink-muted">{label}</span>
        <span
          ref={valueLabelRef}
          data-testid={`${testId}-value`}
          className="font-display tabular-nums text-[14px] font-medium text-ink"
        >
          {displayText(value)}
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
        className="relative flex h-7 w-full cursor-pointer select-none items-center"
        style={{ touchAction: 'pan-y' }}
      >
        <div className="relative h-2.5 w-full overflow-hidden rounded-[6px] border border-line bg-well">
          <div
            ref={fillRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 origin-left bg-accent will-change-transform"
            style={{ transform: `scaleX(${initialRatio.toFixed(4)})` }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-[25%] w-[1px] bg-canvas/35"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-[50%] w-[1px] bg-canvas/45"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-[75%] w-[1px] bg-canvas/35"
          />
        </div>
      </div>
    </div>
  );
});
