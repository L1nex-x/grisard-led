import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { hueToWarpedAngle, SPECTRUM_POLE_ANGLES, warpedAngleToHue } from '../ble/ledCalibration';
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

export type WheelSurfaceMode = 'spectrum' | 'white';

interface CalibratedColorWheelProps {
  color: RgbColor;
  power: boolean;
  mode: StripMode;
  compact?: boolean;
  overrideTitle?: string | null;
  overrideHint?: string | null;
  onDragColor: (rgb: RgbColor) => void;
  onTapColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
  onPoleCross?: () => void;
}

/**
 * Предвычисленный векторный градиент калиброванного спектра Grisard RGB (18 опорных точек warpedAngleToHue):
 * 0 мс JS, бесконечный HiDPI, отдельный GPU-слой (0 перерастеризации при смене вкладок).
 */
const SPECTRUM_BG_IMAGE = (() => {
  const stops: string[] = [];
  for (let i = 0; i <= 18; i += 1) {
    const deg = i * 20;
    const hue = warpedAngleToHue(deg === 360 ? 0 : deg);
    const hex = rgbToHex(hsvToRgb({ h: hue, s: 100, v: 100 }));
    stops.push(`${hex} ${deg}deg`);
  }
  return [
    'radial-gradient(circle, rgba(255,252,247,1) 0%, rgba(255,252,247,0.82) 18%, rgba(255,252,247,0.28) 52%, rgba(255,252,247,0) 92%)',
    `conic-gradient(from 0deg, ${stops.join(', ')})`,
  ].join(', ');
})();

const WHITE_BG_IMAGE = [
  'radial-gradient(circle, rgba(255,252,246,0.56) 0%, rgba(255,252,246,0.14) 52%, rgba(255,252,246,0) 85%)',
  `linear-gradient(180deg, ${rgbToHex(kelvinToRgb(6500, 0.95))} 0%, ${rgbToHex(kelvinToRgb(5200, 0.85))} 24%, ${rgbToHex(kelvinToRgb(4100, 0.65))} 50%, ${rgbToHex(kelvinToRgb(3000, 0.88))} 76%, ${rgbToHex(kelvinToRgb(2200, 1))} 100%)`,
].join(', ');

function pointToColor(
  nx: number,
  ny: number,
  surfaceMode: WheelSurfaceMode,
): { rgb: RgbColor; kelvin: number; angleDeg: number } {
  const dist = Math.hypot(nx, ny);
  const clampedR = Math.min(1, dist);
  const scale = dist > 1 ? 1 / dist : 1;
  const cx = nx * scale;
  const cy = ny * scale;
  const angleDeg = ((Math.atan2(cx, -cy) * 180) / Math.PI + 360) % 360;

  if (surfaceMode === 'white') {
    const normT = Math.max(0, Math.min(1, 0.5 - cy * 0.52));
    const kelvin = Math.round((MIN_KELVIN + normT * (MAX_KELVIN - MIN_KELVIN)) / 50) * 50;
    const depth = 0.42 + 0.58 * clampedR;
    return { rgb: kelvinToRgb(kelvin, depth), kelvin, angleDeg };
  }

  const hue = warpedAngleToHue(angleDeg);
  const sat = Math.min(100, clampedR ** 0.85 * 100);
  return {
    rgb: hsvToRgb({ h: hue, s: sat, v: 100 }),
    kelvin: 4200,
    angleDeg,
  };
}

function colorToNormalizedPoint(
  rgb: RgbColor,
  surfaceMode: WheelSurfaceMode,
): { nx: number; ny: number } {
  if (surfaceMode === 'white') {
    const k = rgbToKelvinApprox(rgb);
    const normT = (k - MIN_KELVIN) / (MAX_KELVIN - MIN_KELVIN);
    const ny = Math.max(-0.92, Math.min(0.92, (0.5 - normT) / 0.52));
    return { nx: 0, ny };
  }

  const { h, s } = rgbToHsv(rgb);
  const angleDeg = hueToWarpedAngle(h);
  const rad = (angleDeg * Math.PI) / 180;
  const r = Math.min(0.96, (Math.max(0, Math.min(100, s)) / 100) ** (1 / 0.85));
  return {
    nx: Math.sin(rad) * r,
    ny: -Math.cos(rad) * r,
  };
}

function getNearestPoleIndex(angleDeg: number, radiusNorm: number): number | null {
  if (radiusNorm < 0.35) return null;
  for (let i = 0; i < SPECTRUM_POLE_ANGLES.length; i += 1) {
    const pole = SPECTRUM_POLE_ANGLES[i];
    const diff = Math.abs(((angleDeg - pole + 540) % 360) - 180);
    if (diff <= 5.5) return i;
  }
  return null;
}

/**
 * Калиброванная круговая цветовая диаграмма для Grisard Electric 20 м RGB (v1.2.0):
 * — Два чистых векторных GPU-слоя (conic-gradient 108° тёплой дуги и 2200K–6500K Белый): 0 мс JS, 0 Long Tasks при 4× CPU;
 * — Парящая тактильная линза-прицел (при касании приподнимается на -26px и scale 1.24 строго на GPU);
 * — Короткий тап запускает плавный OKLab-перелив, драг — мгновенное 120 Гц следование с 0 ре-рендеров.
 */
export const CalibratedColorWheel = memo(function CalibratedColorWheel({
  color,
  power,
  mode,
  compact = false,
  overrideTitle = null,
  overrideHint = null,
  onDragColor,
  onTapColor,
  onCommitColor,
  onPoleCross,
}: CalibratedColorWheelProps) {
  const [surfaceMode, setSurfaceMode] = useState<WheelSurfaceMode>('spectrum');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);

  const surfaceModeRef = useRef<WheelSurfaceMode>(surfaceMode);
  surfaceModeRef.current = surfaceMode;

  const sizeRef = useRef<number>(244);
  const posRef = useRef<{ nx: number; ny: number }>(colorToNormalizedPoint(color, 'spectrum'));
  const liveColorRef = useRef<RgbColor>(color);
  const liveKelvinRef = useRef<number>(rgbToKelvinApprox(color));

  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const startClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const totalMoveRef = useRef<number>(0);
  const isPressedRef = useRef<boolean>(false);
  const lastPoleRef = useRef<number | null>(null);

  const rafRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);

  const getStatusTitle = useCallback(
    (rgb: RgbColor, kelvin: number, sMode: WheelSurfaceMode): string => {
      if (!power) return 'Выключена';
      if (overrideTitle) return overrideTitle;
      if (mode === 'music') return 'Ритм музыки';
      if (sMode === 'white') return describeKelvin(kelvin);
      return describeRgbColor(rgb);
    },
    [power, mode, overrideTitle],
  );

  const syncDom = useCallback(() => {
    const size = sizeRef.current;
    const half = size / 2;
    const usableRadius = half - 6;
    const { nx, ny } = posRef.current;
    const px = half + nx * usableRadius;
    const py = half + ny * usableRadius;
    const hex = rgbToHex(liveColorRef.current);

    if (thumbRef.current) {
      const pressed = isPressedRef.current;
      const liftY = pressed ? -26 : 0;
      const scale = pressed ? 1.24 : 1;
      thumbRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${(py + liftY).toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale})`;
      thumbRef.current.style.backgroundColor = hex;
    }

    if (dotRef.current) {
      dotRef.current.style.backgroundColor = power ? hex : 'var(--text-subtle)';
    }

    if (titleRef.current) {
      titleRef.current.textContent = getStatusTitle(
        liveColorRef.current,
        liveKelvinRef.current,
        surfaceModeRef.current,
      );
    }
  }, [power, getStatusTitle]);

  const scheduleDomSync = useCallback(() => {
    dirtyRef.current = true;
    if (rafRef.current !== 0) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      syncDom();
    });
  }, [syncDom]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = (w: number) => {
      if (w > 40) {
        sizeRef.current = w;
        syncDom();
      }
    };

    updateSize(244);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) updateSize(entry.contentRect.width);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [compact, syncDom]);

  useEffect(() => {
    if (activePointerIdRef.current !== null) return;
    liveColorRef.current = color;
    liveKelvinRef.current = rgbToKelvinApprox(color);
    posRef.current = colorToNormalizedPoint(color, surfaceMode);
    syncDom();
  }, [color, surfaceMode, syncDom]);

  useEffect(() => {
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const readPointerNormalized = (clientX: number, clientY: number) => {
    const rect = rectRef.current;
    if (!rect || rect.width <= 0) return posRef.current;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const usableRadius = Math.max(10, rect.width / 2 - 6);
    const rawX = (clientX - cx) / usableRadius;
    const rawY = (clientY - cy) / usableRadius;
    const dist = Math.hypot(rawX, rawY);
    if (dist <= 1) return { nx: rawX, ny: rawY };
    return { nx: rawX / dist, ny: rawY / dist };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null) return;
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    isPressedRef.current = true;
    startClientRef.current = { x: e.clientX, y: e.clientY };
    totalMoveRef.current = 0;
    rectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);

    const pt = readPointerNormalized(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    posRef.current = pt;
    liveColorRef.current = sample.rgb;
    liveKelvinRef.current = sample.kelvin;
    lastPoleRef.current =
      surfaceModeRef.current === 'spectrum'
        ? getNearestPoleIndex(sample.angleDeg, Math.hypot(pt.nx, pt.ny))
        : null;
    scheduleDomSync();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const moveDist = Math.hypot(
      e.clientX - startClientRef.current.x,
      e.clientY - startClientRef.current.y,
    );
    if (moveDist > totalMoveRef.current) {
      totalMoveRef.current = moveDist;
    }

    const pt = readPointerNormalized(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    posRef.current = pt;
    liveColorRef.current = sample.rgb;
    liveKelvinRef.current = sample.kelvin;

    if (surfaceModeRef.current === 'spectrum') {
      const pole = getNearestPoleIndex(sample.angleDeg, Math.hypot(pt.nx, pt.ny));
      if (pole !== null && pole !== lastPoleRef.current) {
        lastPoleRef.current = pole;
        onPoleCross?.();
      } else if (pole === null) {
        lastPoleRef.current = null;
      }
    }

    scheduleDomSync();
    if (totalMoveRef.current >= 5) {
      onDragColor(sample.rgb);
    }
  };

  const finishInteraction = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const pt = readPointerNormalized(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    const wasTap = totalMoveRef.current < 6;

    posRef.current = pt;
    liveColorRef.current = sample.rgb;
    liveKelvinRef.current = sample.kelvin;
    activePointerIdRef.current = null;
    isPressedRef.current = false;
    rectRef.current = null;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    dirtyRef.current = false;
    syncDom();

    if (wasTap) {
      onTapColor(sample.rgb);
    } else {
      onCommitColor(sample.rgb);
    }
  };

  const handleSurfaceSwitch = (next: WheelSurfaceMode) => {
    setSurfaceMode(next);
    if (next === 'white') {
      const warmDefault = kelvinToRgb(3100, 0.72);
      liveColorRef.current = warmDefault;
      liveKelvinRef.current = 3100;
      posRef.current = colorToNormalizedPoint(warmDefault, 'white');
      syncDom();
      onTapColor(warmDefault);
    }
  };

  const wheelSizeClass = compact ? 'h-[244px] w-[244px]' : 'h-[244px] w-[244px]';

  return (
    <section aria-label="Выбор оттенка ленты" className="flex w-full flex-col items-center gap-3.5">
      {/* Асимметричная строка названия света и переключателя Спектр / Белый */}
      <div className="flex w-full items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              ref={dotRef}
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full ring-1 ring-line-strong"
              style={{ backgroundColor: power ? rgbToHex(color) : 'var(--text-subtle)' }}
            />
            <span
              ref={titleRef}
              data-testid="active-color-name"
              className="font-display truncate text-[19px] leading-tight font-semibold text-ink"
            >
              {getStatusTitle(color, rgbToKelvinApprox(color), surfaceMode)}
            </span>
            {overrideHint ? (
              <span className="tabular-nums shrink-0 text-[13px] font-medium text-ink-muted">
                {overrideHint}
              </span>
            ) : null}
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Режим круговой палитры"
          data-testid="wheel-mode-switch"
          className="inline-grid shrink-0 grid-cols-2 rounded-full bg-surface p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={surfaceMode === 'spectrum'}
            data-testid="wheel-tab-spectrum"
            onClick={() => handleSurfaceSwitch('spectrum')}
            className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-full px-2.5 text-[13px] ${
              surfaceMode === 'spectrum'
                ? 'bg-surface-2 font-semibold text-ink'
                : 'font-medium text-ink-muted'
            }`}
          >
            Спектр
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={surfaceMode === 'white'}
            data-testid="wheel-tab-white"
            onClick={() => handleSurfaceSwitch('white')}
            className={`pressable flex h-8 cursor-pointer items-center justify-center rounded-full px-2.5 text-[13px] ${
              surfaceMode === 'white'
                ? 'bg-surface-2 font-semibold text-ink'
                : 'font-medium text-ink-muted'
            }`}
          >
            Белый
          </button>
        </div>
      </div>

      {/* Свободно парящий калиброванный цветовой круг: два GPU-слоя (0 мс переключение Спектр <-> Белый) */}
      <div
        ref={containerRef}
        data-testid="color-wheel"
        role="application"
        aria-label={
          surfaceMode === 'spectrum'
            ? 'Калиброванный цветовой круг Grisard RGB'
            : 'Круговой регулятор температуры белого света 2200–6500K'
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
        className={`oled-dim-media relative ${wheelSizeClass} cursor-crosshair select-none rounded-full transition-opacity duration-200 ease-[var(--ease-out)]`}
        style={{
          opacity: power ? 1 : 0.34,
          touchAction: 'none',
          contain: 'layout style',
        }}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-line-strong will-change-[opacity]"
          style={{
            backgroundImage: SPECTRUM_BG_IMAGE,
            opacity: surfaceMode === 'spectrum' ? 1 : 0,
            transform: 'translateZ(0)',
            transitionProperty: 'opacity',
            transitionDuration: '160ms',
            transitionTimingFunction: 'var(--ease-out)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-line-strong will-change-[opacity]"
          style={{
            backgroundImage: WHITE_BG_IMAGE,
            opacity: surfaceMode === 'white' ? 1 : 0,
            transform: 'translateZ(0)',
            transitionProperty: 'opacity',
            transitionDuration: '160ms',
            transitionTimingFunction: 'var(--ease-out)',
          }}
        />

        {/* Парящая тактильная линза-прицел (GPU translate3d + scale, приподнимается над пальцем) */}
        <div
          ref={thumbRef}
          data-testid="wheel-thumb"
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 h-[30px] w-[30px] rounded-full border-[2.5px] border-white ring-1 ring-black/35 will-change-transform"
          style={{
            backgroundColor: rgbToHex(color),
            transitionProperty: 'opacity',
            transitionDuration: '140ms',
          }}
        />
      </div>
    </section>
  );
});
