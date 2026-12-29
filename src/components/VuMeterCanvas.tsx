import { memo, useEffect, useMemo, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import type { AudioLiveFrame } from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { computeHarmonizedAccent } from '../utils/colorMath';

interface VuMeterCanvasProps {
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  beatDotRef?: React.RefObject<HTMLSpanElement | null>;
}

const SEGMENTS = 24;
const BAR_HEIGHT = 14;

interface CachedPalette {
  inactive: string;
  normal: string;
  peak: string;
  tick: string;
}

function buildPalette(theme: AppTheme, color: RgbColor, power: boolean): CachedPalette {
  const tokens = computeHarmonizedAccent(color, theme, power);
  const isDark = theme === 'dark';
  return {
    inactive: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(22, 23, 26, 0.12)',
    normal: isDark ? '#f2f0ea' : '#16171a',
    peak: isDark ? tokens.accentBright : tokens.accent,
    tick: tokens.accentBright,
  };
}

/**
 * Приборный 24-сегментный VU-метр на <canvas> во фрезерованном жёлобе (120 Гц zero-render):
 * — Монохромные деления + чистый OKLCH-акцент на пике бита;
 * — Вертикальная засечка порога чувствительности двигается в реальном времени;
 * — 0 React setState, 0 getComputedStyle, 0 forced reflow, 0 blur/glow.
 */
export const VuMeterCanvas = memo(function VuMeterCanvas({
  theme,
  color,
  power,
  beatDotRef,
}: VuMeterCanvasProps) {
  const palette = useMemo(
    () => buildPalette(theme, color, power),
    [theme, color.r, color.g, color.b, power],
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<CachedPalette>(palette);
  const widthRef = useRef<number>(332);
  const dprRef = useRef<number>(1);
  const dotRef = useRef(beatDotRef);
  dotRef.current = beatDotRef;

  paletteRef.current = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    let sized = false;
    let pendingWidth = widthRef.current;

    const applySizeIfNeeded = () => {
      const w = Math.max(160, Math.round(pendingWidth));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (sized && widthRef.current === w && dprRef.current === dpr) return;
      sized = true;
      widthRef.current = w;
      dprRef.current = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(BAR_HEIGHT * dpr);
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect.width > 0) {
          pendingWidth = entry.contentRect.width;
        }
      });
      ro.observe(canvas);
    }

    const drawFrame = (frame: AudioLiveFrame) => {
      applySizeIfNeeded();
      if (!ctx) ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = widthRef.current;
      const dpr = dprRef.current;
      const pal = paletteRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, BAR_HEIGHT);

      const gap = 3;
      const segW = (w - gap * (SEGMENTS - 1)) / SEGMENTS;
      const segY = 2;
      const segH = BAR_HEIGHT - 4;

      const displayEnergy = Math.min(
        1,
        Math.max(frame.level, frame.bassEnergy * 0.92, frame.envelope * 0.85),
      );
      const litCount = Math.round(displayEnergy * SEGMENTS);
      const thresholdSeg = Math.max(
        1,
        Math.min(SEGMENTS - 1, Math.round(frame.threshold * SEGMENTS)),
      );

      for (let i = 0; i < SEGMENTS; i += 1) {
        const x = i * (segW + gap);
        if (i < litCount) {
          const isPeakZone = i >= thresholdSeg || frame.envelope > 0.65;
          ctx.fillStyle = isPeakZone ? pal.peak : pal.normal;
          ctx.globalAlpha = isPeakZone ? 1 : 0.76;
        } else {
          ctx.fillStyle = pal.inactive;
          ctx.globalAlpha = 1;
        }
        ctx.fillRect(x, segY, Math.max(2, segW), segH);
      }

      const tickX = Math.max(1, Math.min(w - 2, frame.threshold * w));
      ctx.globalAlpha = 0.96;
      ctx.fillStyle = pal.tick;
      ctx.fillRect(tickX - 0.75, 0, 1.5, BAR_HEIGHT);
      ctx.globalAlpha = 1;

      const dotEl = dotRef.current?.current;
      if (dotEl) {
        dotEl.style.opacity = frame.envelope > 0.35 ? '1' : '0.28';
      }
    };

    const unsub = audioEngine.subscribeFrame(drawFrame);
    return () => {
      unsub();
      ro?.disconnect();
    };
  }, []);

  return (
    <div
      data-testid="vu-meter"
      className="recessed-well rounded-[8px] px-2 py-1.5"
      style={{ contain: 'layout style paint' }}
    >
      <canvas
        ref={canvasRef}
        aria-label="Индикатор уровня звука и порога бита"
        className="block w-full"
        style={{ height: BAR_HEIGHT }}
      />
    </div>
  );
});
