import { Minus, Plus, Power } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { hueToWarpedAngle, SPECTRUM_POLE_ANGLES, warpedAngleToHue } from '../ble/ledCalibration';
import type { RgbColor, StripMode } from '../ble/types';
import type { ArcStyle } from '../storage/storage';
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

const BRIGHTNESS_CYCLE_STEPS = [15, 50, 100] as const;
const WARM_WHITE_2700K = kelvinToRgb(2700, 0.86);

function nextCycleBrightness(current: number): number {
  if (current < 32) return BRIGHTNESS_CYCLE_STEPS[1]; // -> 50%
  if (current < 75) return BRIGHTNESS_CYCLE_STEPS[2]; // -> 100%
  return BRIGHTNESS_CYCLE_STEPS[0]; // -> 15%
}

/**
 * Геометрия скульптурного узла «Ореол» v1.8.0 (строгое разделение hit-test и 100% симметрия 0°–360°):
 * — Контейнер: 328 × 326 px (overflow: visible — ноль обрезания маркера сверху и снизу);
 * — Центр диска и дуги: (164, 144);
 * — RGB-диск: диаметр 216 px (R_WHEEL = 108 px);
 * — Внешняя 264° дуга яркости: R_ARC = 144 px (чистый зазор 31.5 px от диска; маркер 28 px выступает
 *   симметрично на +14 px во все стороны 0°/90°/180°/270°, оставляя 17.5 px до дуги и 14 px до питания!);
 * — Кольцевая зона захвата дуги: 127..170 px строго в рабочем секторе 138°..402° (исключая нижний проём).
 */
const STAGE_W = 328;
const STAGE_H = 326;
const CX = 164;
const CY = 144;
const DIAL_SIZE = 216;
const R_WHEEL = DIAL_SIZE / 2; // 108
const R_ARC = 144;
const ARC_START_DEG = 138; // 0° = 3 часа, по часовой: 138° (низ-лево) -> 270° (верх) -> 402°/42° (низ-право)
const ARC_SWEEP_DEG = 264;
const ARC_CIRCUMFERENCE = (ARC_SWEEP_DEG / 360) * 2 * Math.PI * R_ARC;
const ARC_HIT_MIN_R = 127;
const ARC_HIT_MAX_R = 170;

function polarPoint(cx: number, cy: number, radius: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + radius * Math.cos(rad), cy + radius * Math.sin(rad)];
}

function buildArcPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  sweepDeg: number,
): string {
  const [x0, y0] = polarPoint(cx, cy, radius, startDeg);
  const [x1, y1] = polarPoint(cx, cy, radius, startDeg + sweepDeg);
  const largeArc = sweepDeg > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const FULL_ARC_PATH = buildArcPath(CX, CY, R_ARC, ARC_START_DEG, ARC_SWEEP_DEG);

/**
 * Единая функция цвета по углу и радиусу диска (0°..360°, r ∈ [0..1]) — используется
 * ОДНОВРЕМЕННО и для построения 120-стопного градиента (шаг 3°), и для `pointToColor`
 * при касаниях пальца -> 0 расхождения между визуалом круга и отправляемым оттенком.
 */
function angleAndRadiusToSpectrumRgb(angleDeg: number, clampedR: number): RgbColor {
  const hue = warpedAngleToHue(angleDeg >= 360 ? 0 : angleDeg);
  const sat = Math.min(100, clampedR ** 0.85 * 100);
  return hsvToRgb({ h: hue, s: sat, v: 100 });
}

/**
 * Плотный бесшовный 3°-шаговый градиент диска (120 стопов, один расчёт при импорте модуля):
 * абсолютно синхронизирован с `angleAndRadiusToSpectrumRgb` на всей дуге 0°..360°.
 */
const SPECTRUM_BG_IMAGE = (() => {
  const stops: string[] = [];
  for (let deg = 0; deg <= 360; deg += 3) {
    const hex = rgbToHex(angleAndRadiusToSpectrumRgb(deg, 1));
    stops.push(`${hex} ${deg}deg`);
  }
  return [
    'radial-gradient(circle, rgba(255,253,249,1) 0%, rgba(255,253,249,0.78) 17%, rgba(255,253,249,0.22) 52%, rgba(255,253,249,0) 90%)',
    `conic-gradient(from 0deg, ${stops.join(', ')})`,
  ].join(', ');
})();

const WHITE_BG_IMAGE = [
  'radial-gradient(circle, rgba(255,252,246,0.56) 0%, rgba(255,252,246,0.14) 52%, rgba(255,252,246,0) 85%)',
  `linear-gradient(180deg, ${rgbToHex(kelvinToRgb(6500, 0.95))} 0%, ${rgbToHex(kelvinToRgb(5200, 0.85))} 24%, ${rgbToHex(kelvinToRgb(4100, 0.65))} 50%, ${rgbToHex(kelvinToRgb(3000, 0.88))} 76%, ${rgbToHex(kelvinToRgb(2200, 1))} 100%)`,
].join(', ');

const MODE_STATUS_LABELS: Partial<Record<StripMode, string>> = {
  'custom-dynamic': 'Динамика',
  smooth: 'Плавный',
  pulse: 'Пульсация',
  strobe: 'Строб',
  cozy: 'Уют',
  music: 'Музыка',
  circadian: 'Циркадный',
};

interface LightStageProps {
  compact?: boolean;
  color: RgbColor;
  brightness: number;
  power: boolean;
  mode: StripMode;
  arcStyle?: ArcStyle;
  showColorCode?: boolean;
  fullSpectrumActive?: boolean;
  activeModeLabel?: string | null;
  overrideTitle?: string | null;
  overrideHint?: string | null;
  onDragColor: (rgb: RgbColor) => void;
  onTapColor: (rgb: RgbColor) => void;
  onCommitColor: (rgb: RgbColor) => void;
  onQuickWarmWhite?: (rgb: RgbColor) => void;
  onStartFullSpectrum?: () => void;
  onExitFullSpectrum?: () => void;
  onPoleCross?: () => void;
  onDragBrightness: (value: number) => void;
  onCommitBrightness: (value: number) => void;
  onStepBrightness?: (value: number) => void;
  onTogglePower: () => void;
}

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

  return {
    rgb: angleAndRadiusToSpectrumRgb(angleDeg, clampedR),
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
    const ny = Math.max(-0.96, Math.min(0.96, (0.5 - normT) / 0.52));
    return { nx: 0, ny };
  }

  const { h, s } = rgbToHsv(rgb);
  const angleDeg = hueToWarpedAngle(h);
  const rad = (angleDeg * Math.PI) / 180;
  // Единый предел радиуса r <= 1.0 в покое и при драге (полная симметрия на 0°..360°)
  const r = Math.min(1, (Math.max(0, Math.min(100, s)) / 100) ** (1 / 0.85));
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
 * Скульптурная сцена «Ореол» v1.8.0 (120 Гц zero-render драг, 0 blur):
 * — Крупный живой заголовок оттенка (из 160-цветного OKLab-словаря) + вкладки Спектр / Белый свет / Весь RGB;
 * — 264° кольцевая дуга яркости со строгим hit-test вокруг бесшовного 216px RGB-диска;
 * — 100% симметричный маркер на 0°/90°/180°/270° (без одностороннего сдвига вверх и без обрезания);
 * — Круглая тактильная кнопка питания + % яркости прямо в нижнем проёме дуги.
 */
export const LightStage = memo(function LightStage({
  compact = false,
  color,
  brightness,
  power,
  mode,
  arcStyle = 'classic',
  showColorCode = false,
  fullSpectrumActive = false,
  activeModeLabel = null,
  overrideTitle = null,
  overrideHint = null,
  onDragColor,
  onTapColor,
  onCommitColor,
  onQuickWarmWhite,
  onStartFullSpectrum,
  onExitFullSpectrum,
  onPoleCross,
  onDragBrightness,
  onCommitBrightness,
  onStepBrightness,
  onTogglePower,
}: LightStageProps) {
  const [surfaceMode, setSurfaceMode] = useState<WheelSurfaceMode>('spectrum');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelElRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const colorCodeRef = useRef<HTMLParagraphElement | null>(null);

  const arcActiveRef = useRef<SVGPathElement | null>(null);
  const arcKnobRef = useRef<HTMLDivElement | null>(null);
  const bigNumberRef = useRef<HTMLSpanElement | null>(null);
  const arcHitRef = useRef<HTMLDivElement | null>(null);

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

  const brightnessRef = useRef<number>(brightness);
  const arcRectRef = useRef<DOMRect | null>(null);
  const arcPointerIdRef = useRef<number | null>(null);
  const arcStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const arcMovedRef = useRef<boolean>(false);
  const arcRafRef = useRef<number>(0);
  const arcDirtyRef = useRef<boolean>(false);
  const holdDelayTimerRef = useRef<number | null>(null);
  const holdRepeatTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef<boolean>(false);
  const holdRepeatedRef = useRef<boolean>(false);

  const powerRef = useRef(power);
  powerRef.current = power;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const fullSpectrumRef = useRef(fullSpectrumActive);
  fullSpectrumRef.current = fullSpectrumActive;
  const overrideTitleRef = useRef(overrideTitle);
  overrideTitleRef.current = overrideTitle;

  const getStatusTitle = useCallback(
    (rgb: RgbColor, kelvin: number, sMode: WheelSurfaceMode): string => {
      if (!powerRef.current) return 'Выключена';
      if (fullSpectrumRef.current && modeRef.current === 'custom-dynamic') {
        return describeRgbColor(rgb);
      }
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
      // Единый симметричный радиус = half: центр маркера на краю r=1.0 лежит ровно на кромке
      // на всех 360° (0° сверху, 90° справа, 180° снизу, 270° слева — 100% симметрия!)
      const { nx, ny } = wheelPosRef.current;
      const px = half + nx * half;
      const py = half + ny * half;
      const hex = rgbToHex(liveColorRef.current);

      if (thumbRef.current) {
        const pressed = wheelPressedRef.current;
        const scale = pressed ? 1.16 : 1;
        thumbRef.current.style.transitionDuration = animateGlide && !pressed ? '190ms' : '0ms';
        thumbRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale})`;
        thumbRef.current.style.backgroundColor = hex;
      }

      if (titleRef.current) {
        titleRef.current.textContent = getStatusTitle(
          liveColorRef.current,
          liveKelvinRef.current,
          surfaceModeRef.current,
        );
      }

      if (colorCodeRef.current) {
        const c = liveColorRef.current;
        colorCodeRef.current.textContent = `${hex.toUpperCase()} · ${c.r}, ${c.g}, ${c.b}`;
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

  const syncArcDom = useCallback((animateGlide = false) => {
    const val = brightnessRef.current;
    const ratio = Math.max(0, Math.min(1, (val - 1) / 99));
    const dashOffset = ARC_CIRCUMFERENCE * (1 - ratio);
    const activeDeg = ARC_START_DEG + ARC_SWEEP_DEG * ratio;
    const [kx, ky] = polarPoint(CX, CY, R_ARC, activeDeg);
    const dur = animateGlide && arcPointerIdRef.current === null ? '180ms' : '0ms';

    if (arcActiveRef.current) {
      arcActiveRef.current.style.strokeDashoffset = dashOffset.toFixed(2);
    }
    if (arcKnobRef.current) {
      arcKnobRef.current.style.transitionDuration = dur;
      arcKnobRef.current.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
    if (bigNumberRef.current) {
      bigNumberRef.current.textContent = `${val}%`;
    }
    if (arcHitRef.current) {
      arcHitRef.current.setAttribute('aria-valuenow', String(val));
    }
  }, []);

  const scheduleArcSync = useCallback(() => {
    arcDirtyRef.current = true;
    if (arcRafRef.current !== 0) return;
    arcRafRef.current = window.requestAnimationFrame(() => {
      arcRafRef.current = 0;
      if (!arcDirtyRef.current) return;
      arcDirtyRef.current = false;
      syncArcDom(false);
    });
  }, [syncArcDom]);

  useEffect(() => {
    const el = wheelElRef.current;
    if (!el) return;
    wheelSizeRef.current = DIAL_SIZE;
    syncWheelDom(false);
    syncArcDom(false);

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
  }, [syncWheelDom, syncArcDom]);

  useEffect(() => {
    if (wheelPointerIdRef.current !== null) return;
    liveColorRef.current = color;
    liveKelvinRef.current = rgbToKelvinApprox(color);
    wheelPosRef.current = colorToNormalizedPoint(color, surfaceMode);
    syncWheelDom(true);
  }, [color, surfaceMode, power, mode, fullSpectrumActive, overrideTitle, syncWheelDom]);

  useEffect(() => {
    if (arcPointerIdRef.current !== null) return;
    brightnessRef.current = Math.max(1, Math.min(100, Math.round(brightness)));
    syncArcDom(true);
  }, [brightness, syncArcDom]);

  const stopBrightnessHold = useCallback(
    (commitIfActive: boolean) => {
      if (holdDelayTimerRef.current !== null) {
        window.clearTimeout(holdDelayTimerRef.current);
        holdDelayTimerRef.current = null;
      }
      if (holdRepeatTimerRef.current !== null) {
        window.clearInterval(holdRepeatTimerRef.current);
        holdRepeatTimerRef.current = null;
      }
      if (holdActiveRef.current) {
        const wasRepeated = holdRepeatedRef.current;
        holdActiveRef.current = false;
        holdRepeatedRef.current = false;
        if (commitIfActive) {
          if (!wasRepeated && onStepBrightness) {
            onStepBrightness(brightnessRef.current);
          } else {
            onCommitBrightness(brightnessRef.current);
          }
        }
      }
    },
    [onCommitBrightness, onStepBrightness],
  );

  useEffect(() => {
    return () => {
      if (wheelRafRef.current) window.cancelAnimationFrame(wheelRafRef.current);
      if (arcRafRef.current) window.cancelAnimationFrame(arcRafRef.current);
      if (holdDelayTimerRef.current) window.clearTimeout(holdDelayTimerRef.current);
      if (holdRepeatTimerRef.current) window.clearInterval(holdRepeatTimerRef.current);
      if (whiteLongPressTimerRef.current) window.clearTimeout(whiteLongPressTimerRef.current);
    };
  }, []);

  // ==================== ОБРАБОТЧИКИ ЦВЕТОВОГО ДИСКА (СТРОГО ИЗОЛИРОВАНЫ ОТ ДУГИ) ====================

  const readWheelPoint = (clientX: number, clientY: number) => {
    const rect = wheelRectRef.current;
    if (!rect || rect.width <= 0) return wheelPosRef.current;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = Math.max(10, rect.width / 2);
    const rawX = (clientX - cx) / radius;
    const rawY = (clientY - cy) / radius;
    const dist = Math.hypot(rawX, rawY);
    if (dist <= 1) return { nx: rawX, ny: rawY };
    return { nx: rawX / dist, ny: rawY / dist };
  };

  const handleWheelDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wheelPointerIdRef.current !== null || arcPointerIdRef.current !== null) return;
    e.stopPropagation();
    e.preventDefault();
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

  // ==================== ОБРАБОТЧИКИ 264° ДУГИ ЯРКОСТИ (СТРОГИЙ КОЛЬЦЕВОЙ HIT-TEST) ====================

  const brightnessFromArcPoint = (clientX: number, clientY: number): number => {
    const rect = arcRectRef.current;
    if (!rect || rect.width <= 0) return brightnessRef.current;
    const scaleX = STAGE_W / rect.width;
    const scaleY = STAGE_H / rect.height;
    const lx = (clientX - rect.left) * scaleX - CX;
    const ly = (clientY - rect.top) * scaleY - CY;

    // 0° = 3 часа, растёт по часовой стрелке: 138° (0%) -> 270° (50%) -> 402° (100%)
    const rawDeg = ((Math.atan2(ly, lx) * 180) / Math.PI + 360) % 360;
    let delta = (rawDeg - ARC_START_DEG + 360) % 360;

    // В нижнем 96° проёме (delta > 264°) мягко прижимаем к ближайшему концу дуги (1% или 100%)
    if (delta > ARC_SWEEP_DEG) {
      const deadSpan = 360 - ARC_SWEEP_DEG;
      delta = delta > ARC_SWEEP_DEG + deadSpan / 2 ? 0 : ARC_SWEEP_DEG;
    }

    const ratio = Math.max(0, Math.min(1, delta / ARC_SWEEP_DEG));
    return Math.max(1, Math.min(100, Math.round(1 + ratio * 99)));
  };

  const handleArcDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (arcPointerIdRef.current !== null || wheelPointerIdRef.current !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = STAGE_W / rect.width;
    const scaleY = STAGE_H / rect.height;
    const lx = (e.clientX - rect.left) * scaleX - CX;
    const ly = (e.clientY - rect.top) * scaleY - CY;
    const dist = Math.hypot(lx, ly);

    // Строгая изоляция: принимаем ТОЛЬКО кольцевую полосу дуги (127..170px), никогда не цепляя круг!
    if (dist < ARC_HIT_MIN_R || dist > ARC_HIT_MAX_R) return;

    const rawDeg = ((Math.atan2(ly, lx) * 180) / Math.PI + 360) % 360;
    const delta = (rawDeg - ARC_START_DEG + 360) % 360;
    // Исключаем нижний проём, где живёт кнопка питания (допуск ±10° у концов дуги)
    if (delta > ARC_SWEEP_DEG + 10 && delta < 350) return;

    e.preventDefault();
    arcPointerIdRef.current = e.pointerId;
    arcStartRef.current = { x: e.clientX, y: e.clientY };
    arcMovedRef.current = false;
    arcRectRef.current = rect;
    e.currentTarget.setPointerCapture(e.pointerId);

    const next = brightnessFromArcPoint(e.clientX, e.clientY);
    brightnessRef.current = next;
    scheduleArcSync();
  };

  const handleArcMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (arcPointerIdRef.current !== e.pointerId) return;
    if (Math.hypot(e.clientX - arcStartRef.current.x, e.clientY - arcStartRef.current.y) > 5) {
      arcMovedRef.current = true;
    }
    const next = brightnessFromArcPoint(e.clientX, e.clientY);
    if (next === brightnessRef.current) return;
    brightnessRef.current = next;
    scheduleArcSync();
    onDragBrightness(next);
  };

  const finishArc = (e: React.PointerEvent<HTMLDivElement>) => {
    if (arcPointerIdRef.current !== e.pointerId) return;
    const next = brightnessFromArcPoint(e.clientX, e.clientY);
    const wasTap = !arcMovedRef.current;
    arcPointerIdRef.current = null;
    arcRectRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (arcRafRef.current) {
      window.cancelAnimationFrame(arcRafRef.current);
      arcRafRef.current = 0;
    }
    arcDirtyRef.current = false;

    brightnessRef.current = next;
    syncArcDom(wasTap);
    if (wasTap && onStepBrightness) {
      onStepBrightness(next);
    } else {
      onCommitBrightness(next);
    }
  };

  const handleArcKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 5;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -5;
    else if (e.key === 'Home') delta = 1 - brightnessRef.current;
    else if (e.key === 'End') delta = 100 - brightnessRef.current;
    else return;
    e.preventDefault();
    const next = Math.max(1, Math.min(100, brightnessRef.current + delta));
    brightnessRef.current = next;
    syncArcDom(true);
    if (onStepBrightness) onStepBrightness(next);
    else onCommitBrightness(next);
  };

  // ==================== ВКЛАДКИ СПЕКТР / БЕЛЫЙ СВЕТ / ВЕСЬ RGB И БЫСТРАЯ ЯРКОСТЬ ====================

  const handleSurfaceSwitch = (next: WheelSurfaceMode) => {
    setSurfaceMode(next);
    if (fullSpectrumActive) {
      onExitFullSpectrum?.();
    }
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

  const stepBrightnessOnce = (delta: number, isFinal: boolean, sendDrag = true) => {
    const next = Math.max(1, Math.min(100, brightnessRef.current + delta));
    if (next === brightnessRef.current && !isFinal) return;
    brightnessRef.current = next;
    syncArcDom(isFinal);
    if (isFinal) {
      if (onStepBrightness) onStepBrightness(next);
      else onCommitBrightness(next);
    } else if (sendDrag) {
      onDragBrightness(next);
    }
  };

  const handleBrightnessHoldStart = (delta: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    stopBrightnessHold(false);
    onPoleCross?.();
    holdActiveRef.current = true;
    holdRepeatedRef.current = false;
    // Для одиночного тапа откладываем отправку до pointerUp -> сработает плавный 480 мс морфинг
    stepBrightnessOnce(delta, false, false);
    holdDelayTimerRef.current = window.setTimeout(() => {
      holdDelayTimerRef.current = null;
      holdRepeatedRef.current = true;
      onDragBrightness(brightnessRef.current);
      holdRepeatTimerRef.current = window.setInterval(() => {
        stepBrightnessOnce(delta, false, true);
      }, 115);
    }, 320);
  };

  const handleCycleBrightness = () => {
    stopBrightnessHold(false);
    const next = nextCycleBrightness(brightnessRef.current);
    onPoleCross?.();
    brightnessRef.current = next;
    syncArcDom(true);
    if (onStepBrightness) onStepBrightness(next);
    else onCommitBrightness(next);
  };

  const initialRatio = Math.max(0, Math.min(1, (brightness - 1) / 99));
  const initialDashOffset = ARC_CIRCUMFERENCE * (1 - initialRatio);
  const [initKx, initKy] = polarPoint(CX, CY, R_ARC, ARC_START_DEG + ARC_SWEEP_DEG * initialRatio);

  const isSpectrumTab = !fullSpectrumActive && surfaceMode === 'spectrum';
  const isWhiteTab = !fullSpectrumActive && surfaceMode === 'white';
  const modeSuffix = !power
    ? 'Выключена'
    : activeModeLabel
      ? activeModeLabel
      : fullSpectrumActive && mode === 'custom-dynamic'
        ? 'Весь RGB'
        : mode !== 'static'
          ? (MODE_STATUS_LABELS[mode] ?? 'Включена')
          : 'Включена';

  const stageScale = compact ? 0.9 : 1;
  const stageSlotHeight = compact ? Math.round(STAGE_H * stageScale) : STAGE_H;
  const arcStrokeWidth = arcStyle === 'slim' ? 6 : arcStyle === 'bold' ? 12 : 9;
  const arcKnobPx = arcStyle === 'slim' ? 18 : arcStyle === 'bold' ? 25 : 22;
  const arcKnobBorderPx = arcStyle === 'slim' ? 2.5 : arcStyle === 'bold' ? 4 : 3.5;

  return (
    <section
      aria-label="Световой инструмент: оттенок, яркость и питание"
      className={`flex w-full shrink-0 flex-col items-center px-4 ${compact ? 'pt-0.5 pb-0.5' : 'pt-1 pb-1'}`}
      style={{ contain: 'layout style' }}
    >
      {/* 1. Центрированный живой заголовок оттенка (160 оттенков OKLab) + опциональный HEX/RGB + 3 вкладки */}
      <div
        className={`flex w-full flex-col items-center text-center ${compact ? 'gap-0.5' : 'gap-1.5'}`}
      >
        <div className="flex max-w-full items-baseline justify-center gap-2 px-3">
          {overrideHint ? (
            <span className="tabular-nums shrink-0 text-[13.5px] font-medium text-accent-bright">
              {overrideHint}
            </span>
          ) : null}
          <h1
            ref={titleRef}
            data-testid="active-color-name"
            className={`font-display truncate leading-[1.12] font-semibold tracking-[-0.03em] text-ink ${compact ? 'text-[22px]' : 'text-[25px]'}`}
          >
            {getStatusTitle(color, rgbToKelvinApprox(color), surfaceMode)}
          </h1>
        </div>
        {showColorCode ? (
          <p
            ref={colorCodeRef}
            data-testid="active-color-code"
            className="tabular-nums -mt-1 text-[11.5px] leading-tight font-medium tracking-[0.02em] text-ink-muted"
          >
            {`${rgbToHex(color).toUpperCase()} · ${color.r}, ${color.g}, ${color.b}`}
          </p>
        ) : null}

        <div
          role="tablist"
          aria-label="Режим палитры"
          data-testid="wheel-mode-switch"
          className="inline-flex items-center gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={isSpectrumTab}
            data-testid="wheel-tab-spectrum"
            onClick={() => handleSurfaceSwitch('spectrum')}
            className={`pressable relative inline-flex min-h-[34px] cursor-pointer items-center px-2.5 pb-1 text-[13.5px] ${
              isSpectrumTab ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
            }`}
          >
            Спектр
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-1/2 h-[4px] w-[4px] -translate-x-1/2 rounded-full bg-accent transition-opacity duration-180"
              style={{ opacity: isSpectrumTab ? 1 : 0 }}
            />
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={isWhiteTab}
            data-testid="wheel-tab-white"
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={() => {
              whiteLongPressedRef.current = false;
              clearWhiteLongPress();
              whiteLongPressTimerRef.current = window.setTimeout(() => {
                whiteLongPressedRef.current = true;
                whiteLongPressTimerRef.current = null;
                setSurfaceMode('white');
                if (fullSpectrumActive) onExitFullSpectrum?.();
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
            className={`pressable relative inline-flex min-h-[34px] cursor-pointer items-center px-2.5 pb-1 text-[13.5px] ${
              isWhiteTab ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
            }`}
          >
            Белый свет
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-1/2 h-[4px] w-[4px] -translate-x-1/2 rounded-full bg-accent transition-opacity duration-180"
              style={{ opacity: isWhiteTab ? 1 : 0 }}
            />
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={fullSpectrumActive}
            data-testid="wheel-tab-full-rgb"
            onClick={() => {
              setSurfaceMode('spectrum');
              onStartFullSpectrum?.();
            }}
            className={`pressable relative inline-flex min-h-[34px] cursor-pointer items-center px-2.5 pb-1 text-[13.5px] ${
              fullSpectrumActive ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
            }`}
          >
            Весь RGB
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-1/2 h-[4px] w-[4px] -translate-x-1/2 rounded-full bg-accent transition-opacity duration-180"
              style={{ opacity: fullSpectrumActive ? 1 : 0 }}
            />
          </button>
        </div>
      </div>

      {/* 2. Скульптурный узел: 264° дуга яркости + 216px симметричный RGB-диск + кнопка питания в проёме */}
      <div
        className="relative mt-0.5 flex w-full justify-center"
        style={{ height: `${stageSlotHeight}px`, overflow: 'visible' }}
      >
        <div
          ref={stageRef}
          className="relative select-none"
          style={{
            width: `${STAGE_W}px`,
            height: `${STAGE_H}px`,
            overflow: 'visible',
            transform: compact ? `scale(${stageScale})` : undefined,
            transformOrigin: 'top center',
          }}
        >
          {/* Слой 1 (z-10): 264° кольцевой диммер яркости со строгим hit-test */}
          <div
            ref={arcHitRef}
            data-testid="brightness-slider"
            data-arc-style={arcStyle}
            role="slider"
            tabIndex={0}
            aria-label="Яркость ленты"
            aria-valuemin={1}
            aria-valuemax={100}
            aria-valuenow={brightness}
            onPointerDown={handleArcDown}
            onPointerMove={handleArcMove}
            onPointerUp={finishArc}
            onPointerCancel={finishArc}
            onKeyDown={handleArcKeyDown}
            className="absolute inset-0 z-10 cursor-pointer"
            style={{ touchAction: 'none', opacity: power ? 1 : 0.42 }}
          >
            <svg
              viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
              width={STAGE_W}
              height={STAGE_H}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-visible"
            >
              <path
                d={FULL_ARC_PATH}
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth={arcStrokeWidth}
                strokeLinecap="round"
              />
              <path
                ref={arcActiveRef}
                d={FULL_ARC_PATH}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={arcStrokeWidth}
                strokeLinecap="round"
                strokeDasharray={ARC_CIRCUMFERENCE.toFixed(2)}
                strokeDashoffset={initialDashOffset.toFixed(2)}
              />
            </svg>

            {/* Тактильная ручка на конце дуги (GPU translate3d) */}
            <div
              ref={arcKnobRef}
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 rounded-full border-accent bg-surface will-change-transform"
              style={{
                width: `${arcKnobPx}px`,
                height: `${arcKnobPx}px`,
                borderWidth: `${arcKnobBorderPx}px`,
                borderStyle: 'solid',
                transform: `translate3d(${initKx.toFixed(1)}px, ${initKy.toFixed(1)}px, 0) translate(-50%, -50%)`,
                transitionProperty: 'transform',
                transitionDuration: '0ms',
                transitionTimingFunction: 'var(--ease-spring)',
              }}
            />
          </div>

          {/* Слой 2 (z-20): Симметричный бесшовный RGB-диск (центр CX, CY; диаметр 216px; overflow visible) */}
          <div
            ref={wheelElRef}
            data-testid="color-wheel"
            role="application"
            aria-label={
              surfaceMode === 'spectrum'
                ? 'Калиброванный цветовой диск Ореол RGB'
                : 'Круговой регулятор температуры белого света 2200–6500K'
            }
            onPointerDown={handleWheelDown}
            onPointerMove={handleWheelMove}
            onPointerUp={finishWheel}
            onPointerCancel={finishWheel}
            className="oled-dim-media absolute z-20 cursor-crosshair select-none rounded-full transition-opacity duration-220 ease-[var(--ease-spring)]"
            style={{
              width: `${DIAL_SIZE}px`,
              height: `${DIAL_SIZE}px`,
              left: `${CX - R_WHEEL}px`,
              top: `${CY - R_WHEEL}px`,
              opacity: power ? undefined : 0.3,
              touchAction: 'none',
              overflow: 'visible',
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

            {/* 100% симметричный маркер-прицел (без сдвига liftY — одинаково выходит на 0°, 90°, 180°, 270°) */}
            <div
              ref={thumbRef}
              data-testid="wheel-thumb"
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 h-[28px] w-[28px] rounded-full border-[3px] border-white ring-1 ring-black/40 will-change-transform"
              style={{
                backgroundColor: rgbToHex(color),
                transitionProperty: 'transform, opacity',
                transitionDuration: '0ms',
                transitionTimingFunction: 'var(--ease-spring)',
              }}
            />
          </div>

          {/* Слой 3 (z-30): Прямой тактильный пульт питания и яркости (− · Питание · % цикл · +) */}
          <div className="absolute left-1/2 z-30 -translate-x-1/2" style={{ top: '278px' }}>
            <div className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface p-1">
              <button
                type="button"
                data-testid="quick-brightness-minus"
                aria-label="Уменьшить яркость на 5% (удерживайте для плавного снижения)"
                onPointerDown={(e) => handleBrightnessHoldStart(-5, e)}
                onPointerUp={() => stopBrightnessHold(true)}
                onPointerCancel={() => stopBrightnessHold(true)}
                onPointerLeave={() => stopBrightnessHold(true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onPoleCross?.();
                    stepBrightnessOnce(-5, true);
                  }
                }}
                className="pressable flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-2 text-ink"
              >
                <Minus className="h-4 w-4 stroke-[2.4]" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="power-button"
                data-on={power ? 'true' : 'false'}
                aria-pressed={power}
                aria-label={power ? 'Выключить ленту' : 'Включить ленту'}
                onClick={onTogglePower}
                className="power-orb flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full"
              >
                <Power className="h-[18px] w-[18px] stroke-[2.3]" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="quick-brightness-trigger"
                aria-label={`Яркость ${brightness}%. Нажмите для переключения 15%, 50%, 100%`}
                title="Нажмите: 15% → 50% → 100%"
                onClick={handleCycleBrightness}
                className="pressable flex h-10 min-w-[82px] max-w-[116px] cursor-pointer flex-col items-start justify-center rounded-full px-2 text-left"
              >
                <span
                  ref={bigNumberRef}
                  data-testid="brightness-slider-value"
                  className="tabular-nums text-[17px] leading-[1.05] font-semibold tracking-[-0.02em] text-ink"
                >
                  {brightness}%
                </span>
                <span className="max-w-full truncate text-[11px] leading-tight text-ink-muted">
                  {modeSuffix}
                </span>
              </button>

              <button
                type="button"
                data-testid="quick-brightness-plus"
                aria-label="Увеличить яркость на 5% (удерживайте для плавного повышения)"
                onPointerDown={(e) => handleBrightnessHoldStart(5, e)}
                onPointerUp={() => stopBrightnessHold(true)}
                onPointerCancel={() => stopBrightnessHold(true)}
                onPointerLeave={() => stopBrightnessHold(true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onPoleCross?.();
                    stepBrightnessOnce(5, true);
                  }
                }}
                className="pressable flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-2 text-ink"
              >
                <Plus className="h-4 w-4 stroke-[2.4]" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
