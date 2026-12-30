import { SunMedium } from 'lucide-react';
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

const QUICK_BRIGHTNESS_STEPS = [15, 50, 100] as const;
const WARM_WHITE_2700K = kelvinToRgb(2700, 0.86);

interface LightStageProps {
  color: RgbColor;
  brightness: number;
  power: boolean;
  mode: StripMode;
  overrideTitle?: string | null;
  overrideHint?: string | null;
  onDragColor: (rgb: RgbColor) => void;
  onTapColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
  onQuickWarmWhite?: (rgb: RgbColor) => void;
  onPoleCross?: () => void;
  onDragBrightness: (value: number) => void;
  onCommitBrightness: (value: number) => void;
}

const DIAL_SIZE = 248;
const FADER_HEIGHT = 260;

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
 * Главная студийная сцена v1.6.0 («Monolith Dial» — 120 Гц Spring Motion + Эргономика):
 * — Плавное пружинное скольжение прицела при тапе/свотче и 1:1 zero-lag при драге пальцем;
 * — Защита от внешних перезаписей во время драга и сразу после коммита в режиме Музыки;
 * — Быстрые прыжки яркости 15% · 50% · 100% по тапу на цифру яркости или двойному тапу по фейдеру;
 * — Двойной тап по центру диска или долгое нажатие на «Белый» -> мгновенный тёплый белый 2700K.
 */
export const LightStage = memo(function LightStage({
  color,
  brightness,
  power,
  mode,
  overrideTitle = null,
  overrideHint = null,
  onDragColor,
  onTapColor,
  onCommitColor,
  onQuickWarmWhite,
  onPoleCross,
  onDragBrightness,
  onCommitBrightness,
}: LightStageProps) {
  const [surfaceMode, setSurfaceMode] = useState<WheelSurfaceMode>('spectrum');
  const [quickBrOpen, setQuickBrOpen] = useState(false);

  const wheelElRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);

  const surfaceModeRef = useRef<WheelSurfaceMode>(surfaceMode);
  surfaceModeRef.current = surfaceMode;
  const wheelSizeRef = useRef<number>(DIAL_SIZE);
  const wheelPosRef = useRef<{ nx: number; ny: number }>(colorToNormalizedPoint(color, 'spectrum'));
  const liveColorRef = useRef<RgbColor>(color);
  const liveKelvinRef = useRef<number>(rgbToKelvinApprox(color));

  const wheelRectRef = useRef<DOMRect | null>(null);
  const wheelPointerIdRef = useRef<number | null>(null);
  const wheelStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const wheelMoveRef = useRef<number>(0);
  const wheelPressedRef = useRef<boolean>(false);
  const lastCenterTapAtRef = useRef<number>(0);
  const whiteLongPressTimerRef = useRef<number | null>(null);
  const whiteLongPressedRef = useRef<boolean>(false);
  const lastPoleRef = useRef<number | null>(null);
  const wheelRafRef = useRef<number>(0);
  const wheelDirtyRef = useRef<boolean>(false);

  const faderTrackRef = useRef<HTMLDivElement | null>(null);
  const faderFillRef = useRef<HTMLDivElement | null>(null);
  const faderKnobRef = useRef<HTMLDivElement | null>(null);
  const bigNumberRef = useRef<HTMLSpanElement | null>(null);
  const quickBrTimerRef = useRef<number | null>(null);
  const lastFaderTapAtRef = useRef<number>(0);

  const brightnessRef = useRef<number>(brightness);
  const faderRectRef = useRef<DOMRect | null>(null);
  const faderPointerIdRef = useRef<number | null>(null);
  const faderStartYRef = useRef<number>(0);
  const faderMovedRef = useRef<boolean>(false);
  const faderRafRef = useRef<number>(0);
  const faderDirtyRef = useRef<boolean>(false);

  const powerRef = useRef(power);
  powerRef.current = power;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const overrideTitleRef = useRef(overrideTitle);
  overrideTitleRef.current = overrideTitle;

  const getStatusTitle = useCallback(
    (rgb: RgbColor, kelvin: number, sMode: WheelSurfaceMode): string => {
      if (!powerRef.current) return 'Выключена';
      if (overrideTitleRef.current) return overrideTitleRef.current;
      if (modeRef.current === 'music') return describeRgbColor(rgb);
      if (sMode === 'white') return describeKelvin(kelvin);
      return describeRgbColor(rgb);
    },
    [],
  );

  const syncWheelDom = useCallback(
    (animateGlide = false) => {
      const size = wheelSizeRef.current;
      const half = size / 2;
      const usableRadius = half - 6;
      const { nx, ny } = wheelPosRef.current;
      const px = half + nx * usableRadius;
      const py = half + ny * usableRadius;
      const hex = rgbToHex(liveColorRef.current);

      if (thumbRef.current) {
        const pressed = wheelPressedRef.current;
        const liftY = pressed ? -26 : 0;
        const scale = pressed ? 1.24 : 1;
        // Во время драга 0мс задержка (1:1 с пальцем), при тапе / смене свотча — 190мс пружина
        thumbRef.current.style.transitionDuration = animateGlide && !pressed ? '190ms' : '0ms';
        thumbRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${(py + liftY).toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale})`;
        thumbRef.current.style.backgroundColor = hex;
      }

      if (dotRef.current) {
        dotRef.current.style.backgroundColor = powerRef.current ? hex : 'var(--text-subtle)';
      }

      if (titleRef.current) {
        titleRef.current.textContent = getStatusTitle(
          liveColorRef.current,
          liveKelvinRef.current,
          surfaceModeRef.current,
        );
      }
    },
    [getStatusTitle],
  );

  const scheduleWheelSync = useCallback(() => {
    wheelDirtyRef.current = true;
    if (wheelRafRef.current !== 0) return;
    wheelRafRef.current = window.requestAnimationFrame(() => {
      wheelRafRef.current = 0;
      if (!wheelDirtyRef.current) return;
      wheelDirtyRef.current = false;
      syncWheelDom(false);
    });
  }, [syncWheelDom]);

  const syncFaderDom = useCallback((animateGlide = false) => {
    const val = brightnessRef.current;
    const ratio = (val - 1) / 99;
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    const dur = animateGlide && faderPointerIdRef.current === null ? '200ms' : '0ms';

    if (faderFillRef.current) {
      faderFillRef.current.style.transitionDuration = dur;
      faderFillRef.current.style.transform = `scaleY(${Math.max(0.025, clampedRatio).toFixed(4)})`;
    }
    if (faderKnobRef.current) {
      const travel = FADER_HEIGHT - 32;
      const y = 16 + (1 - clampedRatio) * travel;
      faderKnobRef.current.style.transitionDuration = dur;
      faderKnobRef.current.style.transform = `translate3d(-50%, ${y.toFixed(1)}px, 0)`;
    }
    if (bigNumberRef.current) {
      bigNumberRef.current.textContent = String(val);
    }
    if (faderTrackRef.current) {
      faderTrackRef.current.setAttribute('aria-valuenow', String(val));
    }
  }, []);

  const scheduleFaderSync = useCallback(() => {
    faderDirtyRef.current = true;
    if (faderRafRef.current !== 0) return;
    faderRafRef.current = window.requestAnimationFrame(() => {
      faderRafRef.current = 0;
      if (!faderDirtyRef.current) return;
      faderDirtyRef.current = false;
      syncFaderDom(false);
    });
  }, [syncFaderDom]);

  useEffect(() => {
    const el = wheelElRef.current;
    if (!el) return;
    wheelSizeRef.current = DIAL_SIZE;
    syncWheelDom(false);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect.width > 40) {
          wheelSizeRef.current = entry.contentRect.width;
          syncWheelDom(false);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [syncWheelDom]);

  useEffect(() => {
    if (wheelPointerIdRef.current !== null) return;
    liveColorRef.current = color;
    liveKelvinRef.current = rgbToKelvinApprox(color);
    wheelPosRef.current = colorToNormalizedPoint(color, surfaceMode);
    syncWheelDom(true);
  }, [color, surfaceMode, power, mode, overrideTitle, syncWheelDom]);

  useEffect(() => {
    if (faderPointerIdRef.current !== null) return;
    brightnessRef.current = Math.max(1, Math.min(100, Math.round(brightness)));
    syncFaderDom(true);
  }, [brightness, syncFaderDom]);

  useEffect(() => {
    return () => {
      if (wheelRafRef.current) window.cancelAnimationFrame(wheelRafRef.current);
      if (faderRafRef.current) window.cancelAnimationFrame(faderRafRef.current);
      if (quickBrTimerRef.current) window.clearTimeout(quickBrTimerRef.current);
      if (whiteLongPressTimerRef.current) window.clearTimeout(whiteLongPressTimerRef.current);
    };
  }, []);

  // ==================== ОБРАБОТЧИКИ ЦВЕТОВОГО ДИСКА ====================

  const readWheelPoint = (clientX: number, clientY: number) => {
    const rect = wheelRectRef.current;
    if (!rect || rect.width <= 0) return wheelPosRef.current;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const usableRadius = Math.max(10, rect.width / 2 - 6);
    const rawX = (clientX - cx) / usableRadius;
    const rawY = (clientY - cy) / usableRadius;
    const dist = Math.hypot(rawX, rawY);
    if (dist <= 1) return { nx: rawX, ny: rawY };
    return { nx: rawX / dist, ny: rawY / dist };
  };

  const handleWheelDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wheelPointerIdRef.current !== null) return;
    e.preventDefault();
    setQuickBrOpen(false);
    wheelPointerIdRef.current = e.pointerId;
    wheelPressedRef.current = true;
    wheelStartRef.current = { x: e.clientX, y: e.clientY };
    wheelMoveRef.current = 0;
    wheelRectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);

    const pt = readWheelPoint(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    wheelPosRef.current = pt;
    liveColorRef.current = sample.rgb;
    liveKelvinRef.current = sample.kelvin;
    lastPoleRef.current =
      surfaceModeRef.current === 'spectrum'
        ? getNearestPoleIndex(sample.angleDeg, Math.hypot(pt.nx, pt.ny))
        : null;
    scheduleWheelSync();
  };

  const handleWheelMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wheelPointerIdRef.current !== e.pointerId) return;
    const moveDist = Math.hypot(
      e.clientX - wheelStartRef.current.x,
      e.clientY - wheelStartRef.current.y,
    );
    if (moveDist > wheelMoveRef.current) wheelMoveRef.current = moveDist;

    const pt = readWheelPoint(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    wheelPosRef.current = pt;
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

    scheduleWheelSync();
    if (wheelMoveRef.current >= 5) {
      onDragColor(sample.rgb);
    }
  };

  const finishWheel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wheelPointerIdRef.current !== e.pointerId) return;
    const pt = readWheelPoint(e.clientX, e.clientY);
    const sample = pointToColor(pt.nx, pt.ny, surfaceModeRef.current);
    const wasTap = wheelMoveRef.current < 6;
    const radius = Math.hypot(pt.nx, pt.ny);

    wheelPosRef.current = pt;
    liveColorRef.current = sample.rgb;
    liveKelvinRef.current = sample.kelvin;
    wheelPointerIdRef.current = null;
    wheelPressedRef.current = false;
    wheelRectRef.current = null;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (wheelRafRef.current) {
      window.cancelAnimationFrame(wheelRafRef.current);
      wheelRafRef.current = 0;
    }
    wheelDirtyRef.current = false;

    // Двойной тап в центр диска -> мгновенный тёплый белый 2700K
    if (wasTap && radius < 0.34) {
      const now = Date.now();
      if (now - lastCenterTapAtRef.current <= 340) {
        lastCenterTapAtRef.current = 0;
        liveColorRef.current = WARM_WHITE_2700K;
        liveKelvinRef.current = 2700;
        wheelPosRef.current = colorToNormalizedPoint(WARM_WHITE_2700K, surfaceModeRef.current);
        syncWheelDom(true);
        if (onQuickWarmWhite) onQuickWarmWhite(WARM_WHITE_2700K);
        else onTapColor(WARM_WHITE_2700K);
        return;
      }
      lastCenterTapAtRef.current = now;
    }

    syncWheelDom(wasTap);
    if (wasTap) onTapColor(sample.rgb);
    else onCommitColor(sample.rgb);
  };

  const handleSurfaceSwitch = (next: WheelSurfaceMode) => {
    setSurfaceMode(next);
    if (next === 'white') {
      const warmDefault = kelvinToRgb(3100, 0.72);
      liveColorRef.current = warmDefault;
      liveKelvinRef.current = 3100;
      wheelPosRef.current = colorToNormalizedPoint(warmDefault, 'white');
      syncWheelDom(true);
      onTapColor(warmDefault);
    }
  };

  const clearWhiteLongPress = () => {
    if (whiteLongPressTimerRef.current !== null) {
      window.clearTimeout(whiteLongPressTimerRef.current);
      whiteLongPressTimerRef.current = null;
    }
  };

  // ==================== ОБРАБОТЧИКИ ВЕРТИКАЛЬНОГО ФЕЙДЕРА И БЫСТРЫХ УРОВНЕЙ ЯРКОСТИ ====================

  const handleToggleQuickBr = () => {
    setQuickBrOpen((prev) => {
      const next = !prev;
      if (quickBrTimerRef.current) window.clearTimeout(quickBrTimerRef.current);
      if (next) {
        quickBrTimerRef.current = window.setTimeout(() => {
          quickBrTimerRef.current = null;
          setQuickBrOpen(false);
        }, 4200);
      }
      return next;
    });
  };

  const handleSelectQuickBrightness = (val: number) => {
    if (quickBrTimerRef.current) window.clearTimeout(quickBrTimerRef.current);
    setQuickBrOpen(false);
    brightnessRef.current = val;
    syncFaderDom(true);
    onCommitBrightness(val);
  };

  const brightnessFromClientY = (clientY: number): number => {
    const rect = faderRectRef.current;
    if (!rect || rect.height <= 0) return brightnessRef.current;
    const ratioFromBottom = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
    return Math.max(1, Math.min(100, Math.round(1 + ratioFromBottom * 99)));
  };

  const handleFaderDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (faderPointerIdRef.current !== null) return;
    e.preventDefault();
    setQuickBrOpen(false);
    faderPointerIdRef.current = e.pointerId;
    faderStartYRef.current = e.clientY;
    faderMovedRef.current = false;
    faderRectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);

    const next = brightnessFromClientY(e.clientY);
    brightnessRef.current = next;
    scheduleFaderSync();
    onDragBrightness(next);
  };

  const handleFaderMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (faderPointerIdRef.current !== e.pointerId) return;
    if (Math.abs(e.clientY - faderStartYRef.current) > 6) {
      faderMovedRef.current = true;
    }
    const next = brightnessFromClientY(e.clientY);
    if (next === brightnessRef.current) return;
    brightnessRef.current = next;
    scheduleFaderSync();
    onDragBrightness(next);
  };

  const finishFader = (e: React.PointerEvent<HTMLDivElement>) => {
    if (faderPointerIdRef.current !== e.pointerId) return;
    let next = brightnessFromClientY(e.clientY);
    const wasTap = !faderMovedRef.current;
    faderPointerIdRef.current = null;
    faderRectRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (faderRafRef.current) {
      window.cancelAnimationFrame(faderRafRef.current);
      faderRafRef.current = 0;
    }
    faderDirtyRef.current = false;

    // Двойной тап по вертикальному фейдеру: быстрый цикл 15% -> 50% -> 100%
    if (wasTap) {
      const now = Date.now();
      if (now - lastFaderTapAtRef.current <= 320) {
        lastFaderTapAtRef.current = 0;
        const cur = brightness;
        next = cur < 35 ? 50 : cur < 80 ? 100 : 15;
      } else {
        lastFaderTapAtRef.current = now;
      }
    }

    brightnessRef.current = next;
    syncFaderDom(wasTap);
    onCommitBrightness(next);
  };

  const handleFaderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 5;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -5;
    else if (e.key === 'Home') delta = 1 - brightnessRef.current;
    else if (e.key === 'End') delta = 100 - brightnessRef.current;
    else return;
    e.preventDefault();
    const next = Math.max(1, Math.min(100, brightnessRef.current + delta));
    brightnessRef.current = next;
    syncFaderDom(true);
    onCommitBrightness(next);
  };

  const initialRatio = Math.max(0.025, (brightness - 1) / 99);
  const initialKnobY =
    16 + (1 - Math.max(0, Math.min(1, (brightness - 1) / 99))) * (FADER_HEIGHT - 32);

  return (
    <section
      aria-label="Световой инструмент: оттенок и яркость"
      className="flex w-full shrink-0 flex-col gap-3 px-5 pt-3 pb-3.5"
      style={{ contain: 'layout style' }}
    >
      {/* 1. Асимметричная редакционная телеметрия + быстрые уровни яркости 15 · 50 · 100 */}
      <div className="flex items-end justify-between gap-2">
        <div className="relative flex items-end gap-2">
          <button
            type="button"
            data-testid="quick-brightness-trigger"
            aria-label={`Яркость ${brightness}%. Нажмите для быстрого выбора 15, 50 или 100 процентов`}
            aria-expanded={quickBrOpen}
            onClick={handleToggleQuickBr}
            className="pressable -ml-1 flex cursor-pointer items-baseline gap-1 rounded-[8px] px-1 text-left transition-opacity duration-200 ease-[var(--ease-spring)]"
            style={{ opacity: power ? 1 : 0.34 }}
          >
            <span
              ref={bigNumberRef}
              data-testid="brightness-slider-value"
              className="font-display tabular-nums text-[46px] leading-[0.9] font-light text-ink"
            >
              {brightness}
            </span>
            <span className="font-display text-[17px] font-light text-ink-muted">%</span>
          </button>

          {quickBrOpen ? (
            <fieldset
              data-testid="quick-brightness-popover"
              aria-label="Быстрый выбор яркости"
              className="pop-enter absolute bottom-0.5 left-[calc(100%+8px)] z-20 inline-flex origin-left divide-x divide-line overflow-hidden rounded-[8px] border border-line-strong bg-surface p-0"
              style={{ contain: 'layout style' }}
            >
              {QUICK_BRIGHTNESS_STEPS.map((step) => {
                const isNear = Math.abs(brightness - step) <= 3;
                return (
                  <button
                    key={step}
                    type="button"
                    data-testid={`quick-brightness-${step}`}
                    onClick={() => handleSelectQuickBrightness(step)}
                    className={`pressable tabular-nums flex h-7 cursor-pointer items-center justify-center px-2 text-[12.5px] ${
                      isNear
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-medium text-ink-muted'
                    }`}
                  >
                    {step}%
                  </button>
                );
              })}
            </fieldset>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col items-end gap-1.5">
          <div className="flex max-w-full items-center gap-2">
            {overrideHint ? (
              <span className="tabular-nums shrink-0 text-[13px] font-medium text-accent-bright">
                {overrideHint}
              </span>
            ) : null}
            <span
              ref={titleRef}
              data-testid="active-color-name"
              className="truncate text-[16px] leading-tight font-semibold text-ink"
            >
              {getStatusTitle(color, rgbToKelvinApprox(color), surfaceMode)}
            </span>
            <span
              ref={dotRef}
              aria-hidden="true"
              className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-line-strong"
              style={{ backgroundColor: power ? rgbToHex(color) : 'var(--text-subtle)' }}
            />
          </div>

          {/* Типографический переключатель Спектр / Белый (удержание «Белый» -> 2700K) */}
          <div
            role="tablist"
            aria-label="Режим круговой палитры"
            data-testid="wheel-mode-switch"
            className="flex items-center gap-3.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={surfaceMode === 'spectrum'}
              data-testid="wheel-tab-spectrum"
              onClick={() => handleSurfaceSwitch('spectrum')}
              className={`pressable relative cursor-pointer pb-1 text-[13.5px] ${
                surfaceMode === 'spectrum' ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
              }`}
            >
              Спектр
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-accent transition-opacity duration-180"
                style={{ opacity: surfaceMode === 'spectrum' ? 1 : 0 }}
              />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={surfaceMode === 'white'}
              data-testid="wheel-tab-white"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={() => {
                whiteLongPressedRef.current = false;
                clearWhiteLongPress();
                whiteLongPressTimerRef.current = window.setTimeout(() => {
                  whiteLongPressedRef.current = true;
                  whiteLongPressTimerRef.current = null;
                  setSurfaceMode('white');
                  liveColorRef.current = WARM_WHITE_2700K;
                  liveKelvinRef.current = 2700;
                  wheelPosRef.current = colorToNormalizedPoint(WARM_WHITE_2700K, 'white');
                  syncWheelDom(true);
                  if (onQuickWarmWhite) onQuickWarmWhite(WARM_WHITE_2700K);
                  else onTapColor(WARM_WHITE_2700K);
                }, 420);
              }}
              onPointerUp={clearWhiteLongPress}
              onPointerCancel={clearWhiteLongPress}
              onPointerLeave={clearWhiteLongPress}
              onClick={() => {
                if (whiteLongPressedRef.current) {
                  whiteLongPressedRef.current = false;
                  return;
                }
                handleSurfaceSwitch('white');
              }}
              className={`pressable relative cursor-pointer pb-1 text-[13.5px] ${
                surfaceMode === 'white' ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
              }`}
            >
              Белый
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-accent transition-opacity duration-180"
                style={{ opacity: surfaceMode === 'white' ? 1 : 0 }}
              />
            </button>
          </div>
        </div>
      </div>

      {/* 2. Двухколоночная студийная сцена: прецизионный диск Leica (слева) + вертикальный фейдер яркости (справа) */}
      <div className="grid grid-cols-[1fr_54px] items-center gap-3 pt-0.5">
        <div className="flex items-center justify-center">
          <div className="relative flex h-[266px] w-[266px] items-center justify-center rounded-full border border-line">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-[1px] left-1/2 h-[6px] w-[1px] -translate-x-1/2 bg-line-strong"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-[1px] left-1/2 h-[6px] w-[1px] -translate-x-1/2 bg-line-strong"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 -left-[1px] h-[1px] w-[6px] -translate-y-1/2 bg-line-strong"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 -right-[1px] h-[1px] w-[6px] -translate-y-1/2 bg-line-strong"
            />

            <div
              ref={wheelElRef}
              data-testid="color-wheel"
              role="application"
              aria-label={
                surfaceMode === 'spectrum'
                  ? 'Калиброванный цветовой диск Grisard RGB'
                  : 'Круговой регулятор температуры белого света 2200–6500K'
              }
              onPointerDown={handleWheelDown}
              onPointerMove={handleWheelMove}
              onPointerUp={finishWheel}
              onPointerCancel={finishWheel}
              className="oled-dim-media relative h-[248px] w-[248px] cursor-crosshair select-none rounded-full transition-opacity duration-220 ease-[var(--ease-spring)]"
              style={{
                opacity: power ? undefined : 0.3,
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
                  transitionDuration: '200ms',
                  transitionTimingFunction: 'var(--ease-spring)',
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
                  transitionDuration: '200ms',
                  transitionTimingFunction: 'var(--ease-spring)',
                }}
              />

              {/* Парящая тактильная линза-прицел (GPU translate3d + пружинное скольжение на тапах) */}
              <div
                ref={thumbRef}
                data-testid="wheel-thumb"
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-0 h-[28px] w-[28px] rounded-full border-[2.5px] border-white ring-1 ring-black/40 will-change-transform"
                style={{
                  backgroundColor: rgbToHex(color),
                  transitionProperty: 'transform, opacity',
                  transitionDuration: '0ms',
                  transitionTimingFunction: 'var(--ease-spring)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Вертикальный студийный фейдер яркости */}
        <div
          ref={faderTrackRef}
          data-testid="brightness-slider"
          role="slider"
          tabIndex={0}
          aria-label="Яркость"
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={100}
          aria-valuenow={brightness}
          onPointerDown={handleFaderDown}
          onPointerMove={handleFaderMove}
          onPointerUp={finishFader}
          onPointerCancel={finishFader}
          onKeyDown={handleFaderKeyDown}
          className="relative flex w-[54px] cursor-ns-resize select-none flex-col items-center justify-between overflow-hidden rounded-[14px] border border-line bg-well transition-opacity duration-220 ease-[var(--ease-spring)]"
          style={{
            height: FADER_HEIGHT,
            opacity: power ? 1 : 0.36,
            touchAction: 'none',
            contain: 'layout style',
          }}
        >
          <div
            ref={faderFillRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 origin-bottom bg-accent/32 will-change-transform"
            style={{
              transform: `scaleY(${initialRatio.toFixed(4)})`,
              transitionProperty: 'transform',
              transitionDuration: '0ms',
              transitionTimingFunction: 'var(--ease-spring)',
            }}
          />

          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-[25%] left-1/2 h-[1px] w-3 -translate-x-1/2 bg-ink/16"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-[50%] left-1/2 h-[1px] w-4 -translate-x-1/2 bg-ink/22"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-[75%] left-1/2 h-[1px] w-3 -translate-x-1/2 bg-ink/16"
          />

          <div
            ref={faderKnobRef}
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-1/2 z-10 h-[3px] w-7 rounded-full bg-ink will-change-transform"
            style={{
              transform: `translate3d(-50%, ${initialKnobY.toFixed(1)}px, 0)`,
              transitionProperty: 'transform',
              transitionDuration: '0ms',
              transitionTimingFunction: 'var(--ease-spring)',
            }}
          />

          <SunMedium
            className="pointer-events-none relative z-10 mt-2.5 h-3.5 w-3.5 text-ink-muted"
            aria-hidden="true"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none relative z-10 mb-2.5 h-1 w-1 rounded-full bg-ink-subtle"
          />
        </div>
      </div>
    </section>
  );
});
