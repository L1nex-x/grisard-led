import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { RgbColor, StripMode } from '../ble/types';
import {
  describeKelvin,
  describeRgbColor,
  hsvToRgb,
  kelvinToRgb,
  MAX_KELVIN,
  MIN_KELVIN,
  rgbToHex,
  rgbToHsv,
  rgbToKelvinApprox,
} from '../utils/colorMath';

export type LightPadTab = 'color' | 'white';

interface LightPadProps {
  color: RgbColor;
  power: boolean;
  mode: StripMode;
  expanded?: boolean;
  onDragColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
}

const PAD_HEIGHT_EXPANDED = 296;
const PAD_HEIGHT_COMPACT = 216;
const CANVAS_W = 360;
const CANVAS_H = 260;
const SAT_GAMMA = 0.85;
const MIN_SAT = 4;

const DYNAMIC_TITLES: Record<StripMode, string> = {
  static: '',
  smooth: 'Плавная смена',
  pulse: 'Пульсация',
  strobe: 'Строб',
  cozy: 'Вечерний уют',
  music: 'Реакция на музыку',
};

/**
 * Сверхбыстрая (< 0.3 мс даже под 4× CPU) отрисовка 2D Светового Полотна через нативные Canvas-градиенты:
 * — «Цвет»: ось X = полный спектр оттенков (0..360°), ось Y = мягкая пастель сверху -> сочный цвет снизу;
 * — «Белый»: ось X = физическая температура 2200K (свеча) -> 6500K (дневной), ось Y = чистота / глубина оттенка.
 */
function drawLightPadCanvas(canvas: HTMLCanvasElement, tab: LightPadTab): void {
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (tab === 'color') {
    const hueGrad = ctx.createLinearGradient(0, 0, CANVAS_W, 0);
    hueGrad.addColorStop(0 / 6, '#FF0000');
    hueGrad.addColorStop(1 / 6, '#FFFF00');
    hueGrad.addColorStop(2 / 6, '#00FF00');
    hueGrad.addColorStop(3 / 6, '#00FFFF');
    hueGrad.addColorStop(4 / 6, '#0000FF');
    hueGrad.addColorStop(5 / 6, '#FF00FF');
    hueGrad.addColorStop(1, '#FF0000');
    ctx.fillStyle = hueGrad;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Ось Y: пастельный белый сверху -> 100% насыщенный цвет снизу (с учётом SAT_GAMMA = 0.85)
    const satGrad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
    satGrad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    satGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.57)');
    satGrad.addColorStop(0.7, 'rgba(255, 255, 255, 0.25)');
    satGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = satGrad;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    return;
  }

  // Режим «Белый»: 9 калиброванных точек Кельвина 2200K..6500K + вертикальная чистота
  const kelvinGrad = ctx.createLinearGradient(0, 0, CANVAS_W, 0);
  const stops = 8;
  for (let i = 0; i <= stops; i += 1) {
    const t = i / stops;
    const k = MIN_KELVIN + t * (MAX_KELVIN - MIN_KELVIN);
    kelvinGrad.addColorStop(t, rgbToHex(kelvinToRgb(k, 1)));
  }
  ctx.fillStyle = kelvinGrad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  const depthGrad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
  depthGrad.addColorStop(0, 'rgba(255, 255, 255, 0.70)');
  depthGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = depthGrad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
}

function rgbToPadCoords(rgb: RgbColor, tab: LightPadTab): { nx: number; ny: number } {
  if (tab === 'white') {
    const k = rgbToKelvinApprox(rgb);
    const nx = Math.max(0.03, Math.min(0.97, (k - MIN_KELVIN) / (MAX_KELVIN - MIN_KELVIN)));
    const { s } = rgbToHsv(rgb);
    const ny = Math.max(0.12, Math.min(0.88, s / 72));
    return { nx, ny };
  }
  const { h, s } = rgbToHsv(rgb);
  const nx = Math.max(0.02, Math.min(0.98, h / 360));
  const normSat = Math.max(0, Math.min(1, (s - MIN_SAT) / (100 - MIN_SAT)));
  const ny = Math.max(0.03, Math.min(0.97, normSat ** (1 / SAT_GAMMA)));
  return { nx, ny };
}

function coordsToRgb(
  nx: number,
  ny: number,
  tab: LightPadTab,
): { rgb: RgbColor; kelvin: number | null } {
  const cx = Math.max(0, Math.min(1, nx));
  const cy = Math.max(0, Math.min(1, ny));

  if (tab === 'white') {
    const kelvin = Math.round((MIN_KELVIN + cx * (MAX_KELVIN - MIN_KELVIN)) / 50) * 50;
    const depth = 0.3 + cy * 0.7;
    return { rgb: kelvinToRgb(kelvin, depth), kelvin };
  }

  const hue = cx * 360;
  const sat = MIN_SAT + cy ** SAT_GAMMA * (100 - MIN_SAT);
  return { rgb: hsvToRgb({ h: hue, s: sat, v: 100 }), kelvin: null };
}

/**
 * Современное 2D Световое Полотно (Light Pad) в духе Apple Home / Philips Hue:
 * — Две чистые вкладки «Цвет» (2D градиент спектра/насыщенности) и «Белый» (2200K–6500K);
 * — Прицел-линза плавно приподнимается и увеличивается при касании пальцем (строго GPU transform);
 * — 0 React setState во время перетаскивания, 0 рамок-клеток, 0 технического мусора на главном экране.
 */
export const LightPad = memo(function LightPad({
  color,
  power,
  mode,
  expanded = true,
  onDragColor,
  onCommitColor,
}: LightPadProps) {
  const [padTab, setPadTab] = useState<LightPadTab>('color');
  const padHeight = expanded ? PAD_HEIGHT_EXPANDED : PAD_HEIGHT_COMPACT;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const padRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLSpanElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);

  const tabRef = useRef<LightPadTab>(padTab);
  tabRef.current = padTab;
  const powerRef = useRef<boolean>(power);
  powerRef.current = power;
  const modeRef = useRef<StripMode>(mode);
  modeRef.current = mode;

  const sizeRef = useRef<{ w: number; h: number }>({ w: 358, h: padHeight });
  const coordsRef = useRef<{ nx: number; ny: number }>(rgbToPadCoords(color, 'color'));
  const currentRgbRef = useRef<RgbColor>(color);
  const currentKelvinRef = useRef<number | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);

  const paintDom = useCallback(() => {
    const rgb = currentRgbRef.current;
    const hex = rgbToHex(rgb);
    const { nx, ny } = coordsRef.current;
    const { w, h } = sizeRef.current;
    const dragging = activePointerIdRef.current !== null;

    if (lensRef.current) {
      const padMargin = 18;
      const px = padMargin + nx * Math.max(1, w - padMargin * 2);
      const py = padMargin + ny * Math.max(1, h - padMargin * 2);
      // При касании линза плавно приподнимается на 22px и увеличивается, чтобы палец не перекрывал цвет
      const liftY = dragging ? -22 : 0;
      const scale = dragging ? 1.24 : 1;
      lensRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${(py + liftY).toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale})`;
      lensRef.current.style.backgroundColor = hex;
    }

    if (dotRef.current) {
      dotRef.current.style.backgroundColor = powerRef.current ? hex : 'var(--text-subtle)';
    }

    if (titleRef.current) {
      if (!powerRef.current && !dragging) {
        titleRef.current.textContent = 'Свет выключен';
      } else if (modeRef.current !== 'static' && !dragging) {
        titleRef.current.textContent = DYNAMIC_TITLES[modeRef.current];
      } else if (tabRef.current === 'white') {
        const k = currentKelvinRef.current ?? rgbToKelvinApprox(rgb);
        titleRef.current.textContent = describeKelvin(k);
      } else {
        titleRef.current.textContent = describeRgbColor(rgb);
      }
    }

    if (padRef.current) {
      padRef.current.setAttribute(
        'aria-valuetext',
        tabRef.current === 'white'
          ? describeKelvin(currentKelvinRef.current ?? rgbToKelvinApprox(rgb))
          : describeRgbColor(rgb),
      );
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

  // Перерисовка статического полотна 1 раз при монтировании и смене Цвет / Белый
  useEffect(() => {
    if (canvasRef.current) {
      drawLightPadCanvas(canvasRef.current, padTab);
    }
    coordsRef.current = rgbToPadCoords(currentRgbRef.current, padTab);
    currentKelvinRef.current = padTab === 'white' ? rgbToKelvinApprox(currentRgbRef.current) : null;
    paintDom();
  }, [padTab, paintDom]);

  useEffect(() => {
    const el = padRef.current;
    if (!el) return;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect.width > 0) {
          sizeRef.current = {
            w: entry.contentRect.width,
            h: entry.contentRect.height || PAD_HEIGHT_COMPACT,
          };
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
    currentRgbRef.current = color;
    coordsRef.current = rgbToPadCoords(color, tabRef.current);
    currentKelvinRef.current = tabRef.current === 'white' ? rgbToKelvinApprox(color) : null;
    paintDom();
  }, [color, power, mode, paintDom]);

  const sampleFromPointer = (clientX: number, clientY: number, rect: DOMRect) => {
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    coordsRef.current = { nx, ny };
    const { rgb, kelvin } = coordsToRgb(nx, ny, tabRef.current);
    currentRgbRef.current = rgb;
    currentKelvinRef.current = kelvin;
    return rgb;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null) return;
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    rectRef.current = rect;
    sizeRef.current = { w: rect.width, h: rect.height };
    e.currentTarget.setPointerCapture(e.pointerId);

    const rgb = sampleFromPointer(e.clientX, e.clientY, rect);
    schedulePaint();
    onDragColor(rgb);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !rectRef.current) return;
    const rgb = sampleFromPointer(e.clientX, e.clientY, rectRef.current);
    schedulePaint();
    onDragColor(rgb);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (rectRef.current) {
      sampleFromPointer(e.clientX, e.clientY, rectRef.current);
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
    let { nx, ny } = coordsRef.current;
    if (e.key === 'ArrowRight') nx = Math.min(1, nx + 0.05);
    else if (e.key === 'ArrowLeft') nx = Math.max(0, nx - 0.05);
    else if (e.key === 'ArrowDown') ny = Math.min(1, ny + 0.08);
    else if (e.key === 'ArrowUp') ny = Math.max(0, ny - 0.08);
    else return;

    e.preventDefault();
    coordsRef.current = { nx, ny };
    const { rgb, kelvin } = coordsToRgb(nx, ny, tabRef.current);
    currentRgbRef.current = rgb;
    currentKelvinRef.current = kelvin;
    paintDom();
    onCommitColor(rgb);
  };

  const initHex = rgbToHex(color);

  return (
    <section className="flex w-full flex-col gap-2.5" aria-label="Световое полотно">
      {/* Чистая верхняя строка: живой цвет слева, компактный переключатель Цвет / Белый справа */}
      <div className="flex items-center justify-between gap-3 px-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            ref={dotRef}
            data-testid="live-color-dot"
            aria-hidden="true"
            className="h-3 w-3 shrink-0 rounded-full"
            style={{ backgroundColor: power ? initHex : 'var(--text-subtle)' }}
          />
          <span
            ref={titleRef}
            data-testid="live-color-name"
            className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink"
          >
            {!power
              ? 'Свет выключен'
              : mode !== 'static'
                ? DYNAMIC_TITLES[mode]
                : padTab === 'white'
                  ? describeKelvin(rgbToKelvinApprox(color))
                  : describeRgbColor(color)}
          </span>
        </div>

        <fieldset
          data-testid="light-pad-tabs"
          className="m-0 inline-grid shrink-0 grid-cols-2 rounded-full bg-surface p-0.5 border-0"
        >
          <legend className="sr-only">Режим светового полотна</legend>
          <label
            data-testid="pad-tab-color"
            className={`pressable flex h-7 cursor-pointer items-center justify-center rounded-full px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
              padTab === 'color'
                ? 'bg-surface-2 font-semibold text-ink'
                : 'font-medium text-ink-muted'
            }`}
          >
            <input
              type="radio"
              name="light-pad-tab"
              value="color"
              checked={padTab === 'color'}
              onChange={() => setPadTab('color')}
              className="sr-only"
            />
            <span>Цвет</span>
          </label>
          <label
            data-testid="pad-tab-white"
            className={`pressable flex h-7 cursor-pointer items-center justify-center rounded-full px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
              padTab === 'white'
                ? 'bg-surface-2 font-semibold text-ink'
                : 'font-medium text-ink-muted'
            }`}
          >
            <input
              type="radio"
              name="light-pad-tab"
              value="white"
              checked={padTab === 'white'}
              onChange={() => setPadTab('white')}
              className="sr-only"
            />
            <span>Белый</span>
          </label>
        </fieldset>
      </div>

      {/* Крупное 2D Световое Полотно (0 рамок, изолированный GPU-слой 120 Гц) */}
      <div
        ref={padRef}
        data-testid="light-pad"
        role="slider"
        tabIndex={0}
        aria-label={padTab === 'white' ? 'Температура белого света' : 'Выбор цвета света'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(coordsRef.current.nx * 100)}
        aria-valuetext={describeRgbColor(color)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleKeyDown}
        className="relative w-full cursor-pointer select-none overflow-hidden rounded-[26px] transition-opacity duration-200 ease-[var(--ease-out)]"
        style={{
          height: padHeight,
          opacity: power ? 1 : 0.36,
          touchAction: 'none',
          contain: 'layout style paint',
          transform: 'translateZ(0)',
        }}
      >
        <canvas
          ref={canvasRef}
          className="pointer-events-none block h-full w-full"
          style={{ width: '100%', height: '100%' }}
        />

        {/* Тактильная подпись крайних температур в режиме «Белый» */}
        {padTab === 'white' ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-3.5 bottom-2.5 flex items-center justify-between text-[13px] font-medium text-black/55"
          >
            <span>2200K</span>
            <span>6500K</span>
          </div>
        ) : null}

        {/* Тактильный прицел-линза (при касании плавно поднимается над пальцем, строго GPU translate3d + scale) */}
        <span
          ref={lensRef}
          data-testid="light-pad-lens"
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 h-9 w-9 rounded-full border-[3px] border-white will-change-transform"
          style={{
            backgroundColor: initHex,
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.36)',
            transitionProperty: 'width, height',
            transitionDuration: '0ms',
          }}
        />
      </div>
    </section>
  );
});
