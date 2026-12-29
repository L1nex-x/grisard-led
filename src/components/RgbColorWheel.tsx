import { memo, useCallback, useEffect, useRef } from 'react';
import type { MusicSubMode } from '../audio/types';
import type { RgbColor, StripMode } from '../ble/types';
import { describeRgbColor, hsvToRgb, rgbToHex, rgbToHsv } from '../utils/colorMath';

interface RgbColorWheelProps {
  color: RgbColor;
  power: boolean;
  mode: StripMode;
  musicSubMode?: MusicSubMode;
  onDragColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
}

const WHEEL_SIZE = 194;
const WHEEL_RADIUS = WHEEL_SIZE / 2;
const SAT_GAMMA = 0.88;

const MODE_LABELS: Record<StripMode, string> = {
  static: 'Статика',
  smooth: 'Плавная смена',
  pulse: 'Пульсация',
  strobe: 'Строб',
  cozy: 'Вечерний уют',
  music: 'Музыка',
};

const MUSIC_SUB_LABELS: Record<MusicSubMode, string> = {
  pulse: 'Музыка · Пульс',
  rhythm: 'Музыка · Ритм',
  flow: 'Музыка · Поток',
};

/**
 * Единоразовая отрисовка 2D RGB цветового диска на Canvas (Hue по углу, Saturation по радиусу).
 * Центр — чистый белый, край — 100% насыщенный RGB-спектр с субпиксельным сглаживанием кромки.
 */
function drawStaticRgbDisc(canvas: HTMLCanvasElement): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxSize = Math.round(WHEEL_SIZE * dpr);
  canvas.width = pxSize;
  canvas.height = pxSize;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const image = ctx.createImageData(pxSize, pxSize);
  const data = image.data;
  const cx = pxSize / 2;
  const cy = pxSize / 2;
  const radius = pxSize / 2 - dpr;
  const feather = 1.5 * dpr;

  for (let y = 0; y < pxSize; y += 1) {
    const dy = y - cy;
    for (let x = 0; x < pxSize; x += 1) {
      const dx = x - cx;
      const dist = Math.hypot(dx, dy);
      const idx = (y * pxSize + x) * 4;

      if (dist > radius + feather) {
        data[idx + 3] = 0;
        continue;
      }

      const normDist = Math.min(1, dist / radius);
      const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
      const sat = Math.min(100, normDist ** SAT_GAMMA * 100);
      const { r, g, b } = hsvToRgb({ h: hue, s: sat, v: 100 });

      const alpha =
        dist <= radius ? 255 : Math.max(0, Math.round((1 - (dist - radius) / feather) * 255));

      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = alpha;
    }
  }

  ctx.putImageData(image, 0, 0);
}

function rgbToWheelPoint(rgb: RgbColor): { x: number; y: number } {
  const { h, s } = rgbToHsv(rgb);
  const normDist = Math.min(0.95, (s / 100) ** (1 / SAT_GAMMA));
  const rad = ((h - 90) * Math.PI) / 180;
  return {
    x: WHEEL_RADIUS + Math.cos(rad) * normDist * (WHEEL_RADIUS - 3),
    y: WHEEL_RADIUS + Math.sin(rad) * normDist * (WHEEL_RADIUS - 3),
  };
}

function pointToRgb(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { rgb: RgbColor; x: number; y: number } {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxR = Math.max(1, rect.width / 2 - 3);

  const dx = clientX - cx;
  const dy = clientY - cy;
  const rawDist = Math.hypot(dx, dy);
  const clampedRatio = Math.min(1, rawDist / maxR);
  const angle = Math.atan2(dy, dx);
  const hue = ((angle * 180) / Math.PI + 90 + 360) % 360;
  const sat = clampedRatio < 0.04 ? 0 : Math.min(100, clampedRatio ** SAT_GAMMA * 100);

  const rgb = hsvToRgb({ h: hue, s: sat, v: 100 });
  const visualRatio = Math.min(0.95, clampedRatio);
  const x = WHEEL_RADIUS + Math.cos(angle) * visualRatio * (WHEEL_RADIUS - 3);
  const y = WHEEL_RADIUS + Math.sin(angle) * visualRatio * (WHEEL_RADIUS - 3);
  return { rgb, x, y };
}

/**
 * Центральный 120 Гц RGB цветовой круг:
 * — Статический <canvas> рисуется ровно 1 раз при монтировании;
 * — Во время перетаскивания: 0 React setState, 0 мутаций :root, 0 getBoundingClientRect;
 * — Маркер и живой индикатор HEX/названия обновляются строго в одном rAF через translate3d и DOM-ref;
 * — Финальный цвет фиксируется на pointerup.
 */
export const RgbColorWheel = memo(function RgbColorWheel({
  color,
  power,
  mode,
  musicSubMode = 'pulse',
  onDragColor,
  onCommitColor,
}: RgbColorWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const swatchDotRef = useRef<HTMLSpanElement | null>(null);
  const colorNameRef = useRef<HTMLSpanElement | null>(null);
  const colorHexRef = useRef<HTMLSpanElement | null>(null);

  const currentRgbRef = useRef<RgbColor>(color);
  const currentPointRef = useRef<{ x: number; y: number }>(rgbToWheelPoint(color));
  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);
  const powerRef = useRef<boolean>(power);
  powerRef.current = power;
  const modeRef = useRef<StripMode>(mode);
  modeRef.current = mode;
  const musicSubRef = useRef<MusicSubMode>(musicSubMode);
  musicSubRef.current = musicSubMode;

  const paintDom = useCallback(() => {
    const rgb = currentRgbRef.current;
    const { x, y } = currentPointRef.current;
    const hex = rgbToHex(rgb);

    if (thumbRef.current) {
      thumbRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      thumbRef.current.style.backgroundColor = hex;
    }

    if (swatchDotRef.current) {
      swatchDotRef.current.style.backgroundColor = powerRef.current ? hex : 'var(--text-subtle)';
    }

    if (colorNameRef.current) {
      if (!powerRef.current && activePointerIdRef.current === null) {
        colorNameRef.current.textContent = 'Лента выключена';
      } else if (modeRef.current === 'music' && activePointerIdRef.current === null) {
        colorNameRef.current.textContent = MUSIC_SUB_LABELS[musicSubRef.current];
      } else if (modeRef.current !== 'static' && activePointerIdRef.current === null) {
        colorNameRef.current.textContent = MODE_LABELS[modeRef.current];
      } else {
        colorNameRef.current.textContent = describeRgbColor(rgb);
      }
    }

    if (colorHexRef.current) {
      colorHexRef.current.textContent = hex;
    }

    if (wheelRef.current) {
      const hsv = rgbToHsv(rgb);
      wheelRef.current.setAttribute('aria-valuenow', String(hsv.h));
      wheelRef.current.setAttribute('aria-valuetext', `${describeRgbColor(rgb)} ${hex}`);
    }
  }, []);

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
    if (canvasRef.current) {
      drawStaticRgbDisc(canvasRef.current);
    }
    paintDom();
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [paintDom]);

  useEffect(() => {
    if (activePointerIdRef.current !== null) return;
    currentRgbRef.current = color;
    currentPointRef.current = rgbToWheelPoint(color);
    paintDom();
  }, [color, power, mode, musicSubMode, paintDom]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null) return;
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    rectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);

    const next = pointToRgb(e.clientX, e.clientY, rectRef.current);
    currentRgbRef.current = next.rgb;
    currentPointRef.current = { x: next.x, y: next.y };
    schedulePaint();
    onDragColor(next.rgb);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !rectRef.current) return;
    const next = pointToRgb(e.clientX, e.clientY, rectRef.current);
    currentRgbRef.current = next.rgb;
    currentPointRef.current = { x: next.x, y: next.y };
    schedulePaint();
    onDragColor(next.rgb);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (rectRef.current) {
      const next = pointToRgb(e.clientX, e.clientY, rectRef.current);
      currentRgbRef.current = next.rgb;
      currentPointRef.current = { x: next.x, y: next.y };
    }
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
    onCommitColor(currentRgbRef.current);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const hsv = rgbToHsv(currentRgbRef.current);
    let nextH = hsv.h;
    let nextS = hsv.s;
    if (e.key === 'ArrowRight') nextH = (hsv.h + 12) % 360;
    else if (e.key === 'ArrowLeft') nextH = (hsv.h - 12 + 360) % 360;
    else if (e.key === 'ArrowUp') nextS = Math.min(100, hsv.s + 10);
    else if (e.key === 'ArrowDown') nextS = Math.max(0, hsv.s - 10);
    else return;

    e.preventDefault();
    const rgb = hsvToRgb({ h: nextH, s: nextS, v: 100 });
    currentRgbRef.current = rgb;
    currentPointRef.current = rgbToWheelPoint(rgb);
    paintDom();
    onCommitColor(rgb);
  };

  const initHex = rgbToHex(color);

  return (
    <section className="flex flex-col items-center gap-2.5" aria-label="Выбор цвета ленты">
      {/* Аппаратный корпус цветового круга (0 blur, изолированный GPU-слой 120 Гц) */}
      <div
        className="rounded-full border border-line bg-surface p-1.5 transition-opacity duration-200 ease-[var(--ease-out)]"
        style={{
          boxShadow: 'var(--wheel-bezel-shadow)',
          opacity: power ? 1 : 0.42,
          contain: 'layout style paint',
          transform: 'translateZ(0)',
        }}
      >
        <div
          ref={wheelRef}
          data-testid="color-wheel"
          role="slider"
          tabIndex={0}
          aria-label="Цветовой круг RGB"
          aria-valuemin={0}
          aria-valuemax={360}
          aria-valuenow={rgbToHsv(color).h}
          aria-valuetext={`${describeRgbColor(color)} ${initHex}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={handleKeyDown}
          className="relative cursor-pointer select-none rounded-full"
          style={{
            width: WHEEL_SIZE,
            height: WHEEL_SIZE,
            touchAction: 'none',
          }}
        >
          <canvas
            ref={canvasRef}
            className="pointer-events-none block h-full w-full rounded-full"
            style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}
          />

          {/* Тонкая аппаратная рамка поверх кромки диска */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-black/15"
          />

          {/* Тактильный маркер выбранной точки (строго translate3d на GPU) */}
          <span
            ref={thumbRef}
            data-testid="color-wheel-thumb"
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 h-8 w-8 rounded-full border-[3px] border-white will-change-transform"
            style={{
              backgroundColor: initHex,
              boxShadow: '0 2px 6px rgba(0, 0, 0, 0.42), inset 0 0 0 1px rgba(0, 0, 0, 0.2)',
            }}
          />
        </div>
      </div>

      {/* Спокойный живой индикатор текущего оттенка */}
      <div className="flex items-center justify-center gap-2.5">
        <span
          ref={swatchDotRef}
          data-testid="live-color-dot"
          className="h-4 w-4 shrink-0 rounded-full border border-line-strong"
          style={{ backgroundColor: power ? initHex : 'var(--text-subtle)' }}
          aria-hidden="true"
        />
        <span
          ref={colorNameRef}
          data-testid="live-color-name"
          className="text-[15px] font-semibold text-ink"
        >
          {!power
            ? 'Лента выключена'
            : mode === 'music'
              ? MUSIC_SUB_LABELS[musicSubMode]
              : mode !== 'static'
                ? MODE_LABELS[mode]
                : describeRgbColor(color)}
        </span>
        <span className="text-ink-subtle" aria-hidden="true">
          ·
        </span>
        <span
          ref={colorHexRef}
          data-testid="live-color-hex"
          className="tabular-nums text-[14px] font-medium text-ink-muted"
        >
          {initHex}
        </span>
      </div>
    </section>
  );
});
