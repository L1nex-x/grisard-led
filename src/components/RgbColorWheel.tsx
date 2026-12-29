import { memo, useCallback, useEffect, useRef } from 'react';
import type { AudioSourceKind, MusicSubMode } from '../audio/types';
import type { RgbColor, StripMode } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { describeRgbColor, hsvToRgb, rgbToHex, rgbToHsv } from '../utils/colorMath';

interface RgbColorWheelProps {
  color: RgbColor;
  power: boolean;
  theme: AppTheme;
  mode: StripMode;
  musicSubMode?: MusicSubMode;
  musicSource?: AudioSourceKind;
  onDragColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
}

const DIAL_SIZE = 208;
const DIAL_CENTER = DIAL_SIZE / 2;
const DISC_RADIUS = 89;
const TICK_INNER = DISC_RADIUS + 4;
const TICK_OUTER_MINOR = DISC_RADIUS + 9;
const TICK_OUTER_MAJOR = DISC_RADIUS + 12;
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
  pulse: 'Пульс',
  rhythm: 'Ритм',
  flow: 'Поток',
};

/**
 * Единоразовая отрисовка 2D RGB цветового диска + 12 гравированных радиальных делений циферблата.
 * Рисуется 1 раз при монтировании и при переключении темы (0 перерисовок во время драга на 120 Гц).
 */
function drawStaticDialCanvas(canvas: HTMLCanvasElement, theme: AppTheme): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxSize = Math.round(DIAL_SIZE * dpr);
  canvas.width = pxSize;
  canvas.height = pxSize;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const image = ctx.createImageData(pxSize, pxSize);
  const data = image.data;
  const cx = pxSize / 2;
  const cy = pxSize / 2;
  const radius = DISC_RADIUS * dpr;
  const feather = 1.4 * dpr;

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

  // 12 выгравированных радиальных рисок по периметру фрезерованной чаши (каждые 30°)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const isDark = theme === 'dark';
  ctx.lineCap = 'round';

  for (let i = 0; i < 12; i += 1) {
    const isCardinal = i % 3 === 0;
    const rad = ((i * 30 - 90) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rOuter = isCardinal ? TICK_OUTER_MAJOR : TICK_OUTER_MINOR;

    ctx.beginPath();
    ctx.moveTo(DIAL_CENTER + cos * TICK_INNER, DIAL_CENTER + sin * TICK_INNER);
    ctx.lineTo(DIAL_CENTER + cos * rOuter, DIAL_CENTER + sin * rOuter);
    ctx.lineWidth = isCardinal ? 1.5 : 1;
    ctx.strokeStyle = isDark
      ? isCardinal
        ? 'rgba(242, 240, 234, 0.38)'
        : 'rgba(242, 240, 234, 0.16)'
      : isCardinal
        ? 'rgba(22, 23, 26, 0.4)'
        : 'rgba(22, 23, 26, 0.18)';
    ctx.stroke();
  }

  // Тонкая кромка посадки диска
  ctx.beginPath();
  ctx.arc(DIAL_CENTER, DIAL_CENTER, DISC_RADIUS, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(22, 23, 26, 0.16)';
  ctx.stroke();
}

function rgbToWheelPoint(rgb: RgbColor): { x: number; y: number } {
  const { h, s } = rgbToHsv(rgb);
  const normDist = Math.min(0.95, (s / 100) ** (1 / SAT_GAMMA));
  const rad = ((h - 90) * Math.PI) / 180;
  const usableR = DISC_RADIUS - 3;
  return {
    x: DIAL_CENTER + Math.cos(rad) * normDist * usableR,
    y: DIAL_CENTER + Math.sin(rad) * normDist * usableR,
  };
}

function pointToRgb(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { rgb: RgbColor; x: number; y: number } {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const scale = rect.width / DIAL_SIZE;
  const maxR = Math.max(1, (DISC_RADIUS - 3) * scale);

  const dx = clientX - cx;
  const dy = clientY - cy;
  const rawDist = Math.hypot(dx, dy);
  const clampedRatio = Math.min(1, rawDist / maxR);
  const angle = Math.atan2(dy, dx);
  const hue = ((angle * 180) / Math.PI + 90 + 360) % 360;
  const sat = clampedRatio < 0.045 ? 0 : Math.min(100, clampedRatio ** SAT_GAMMA * 100);

  const rgb = hsvToRgb({ h: hue, s: sat, v: 100 });
  const visualRatio = Math.min(0.95, clampedRatio);
  const usableR = DISC_RADIUS - 3;
  const x = DIAL_CENTER + Math.cos(angle) * visualRatio * usableR;
  const y = DIAL_CENTER + Math.sin(angle) * visualRatio * usableR;
  return { rgb, x, y };
}

/**
 * Центральный 120 Гц приборный цветовой циферблат:
 * — Асимметричная швейцарская строка телеметрии (образец + название слева, #HEX в моноширинном справа);
 * — Фрезерованная чаша с 12 радиальными делениями и оптическим прицелом-ретиклом;
 * — 0 React setState и 0 forced reflow во время движения пальца (строго rAF + translate3d).
 */
export const RgbColorWheel = memo(function RgbColorWheel({
  color,
  power,
  theme,
  mode,
  musicSubMode = 'pulse',
  musicSource = 'device',
  onDragColor,
  onCommitColor,
}: RgbColorWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const swatchChipRef = useRef<HTMLSpanElement | null>(null);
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
  const musicSourceRef = useRef<AudioSourceKind>(musicSource);
  musicSourceRef.current = musicSource;

  const paintDom = useCallback(() => {
    const rgb = currentRgbRef.current;
    const { x, y } = currentPointRef.current;
    const hex = rgbToHex(rgb);

    if (thumbRef.current) {
      thumbRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      thumbRef.current.style.backgroundColor = hex;
    }

    if (swatchChipRef.current) {
      swatchChipRef.current.style.backgroundColor = powerRef.current ? hex : 'var(--text-subtle)';
    }

    if (colorNameRef.current) {
      if (!powerRef.current && activePointerIdRef.current === null) {
        colorNameRef.current.textContent = 'Лента выключена';
      } else if (modeRef.current === 'music' && activePointerIdRef.current === null) {
        const srcLabel = musicSourceRef.current === 'device' ? 'Звук' : 'Микрофон';
        colorNameRef.current.textContent = `${srcLabel} · ${MUSIC_SUB_LABELS[musicSubRef.current]}`;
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
      drawStaticDialCanvas(canvasRef.current, theme);
    }
    paintDom();
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [theme, paintDom]);

  useEffect(() => {
    if (activePointerIdRef.current !== null) return;
    currentRgbRef.current = color;
    currentPointRef.current = rgbToWheelPoint(color);
    paintDom();
  }, [color, power, mode, musicSubMode, musicSource, paintDom]);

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
    <section className="flex w-full flex-col items-center gap-2" aria-label="Выбор цвета ленты">
      {/* Асимметричная швейцарская строка телеметрии цвета */}
      <div className="flex w-full items-baseline justify-between gap-3 px-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            ref={swatchChipRef}
            data-testid="live-color-dot"
            className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-line-strong"
            style={{ backgroundColor: power ? initHex : 'var(--text-subtle)' }}
            aria-hidden="true"
          />
          <span
            ref={colorNameRef}
            data-testid="live-color-name"
            className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink"
          >
            {!power
              ? 'Лента выключена'
              : mode === 'music'
                ? `${musicSource === 'device' ? 'Звук' : 'Микрофон'} · ${MUSIC_SUB_LABELS[musicSubMode]}`
                : mode !== 'static'
                  ? MODE_LABELS[mode]
                  : describeRgbColor(color)}
          </span>
        </div>

        <span
          ref={colorHexRef}
          data-testid="live-color-hex"
          className="font-mono-tech shrink-0 text-[13.5px] font-medium text-ink-muted"
        >
          {initHex}
        </span>
      </div>

      {/* Фрезерованная чаша цветового циферблата (0 blur, изолированный GPU-слой) */}
      <div
        className="recessed-well rounded-full p-[6px] transition-opacity duration-200 ease-[var(--ease-out)]"
        style={{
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
            width: DIAL_SIZE,
            height: DIAL_SIZE,
            touchAction: 'none',
          }}
        >
          <canvas
            ref={canvasRef}
            className="pointer-events-none block h-full w-full rounded-full"
            style={{ width: DIAL_SIZE, height: DIAL_SIZE }}
          />

          {/* Оптический прицел-ретикл (строго translate3d на GPU) */}
          <span
            ref={thumbRef}
            data-testid="color-wheel-thumb"
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 flex h-[30px] w-[30px] items-center justify-center rounded-full border-[2.5px] border-white will-change-transform"
            style={{
              backgroundColor: initHex,
              boxShadow: '0 2px 5px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(0, 0, 0, 0.28)',
            }}
          >
            <span className="h-[5px] w-[5px] rounded-full bg-white ring-1 ring-black/45" />
          </span>
        </div>
      </div>
    </section>
  );
});
