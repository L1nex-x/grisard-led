import { memo, useEffect, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { DEMO_BPM } from '../audio/demoBeatSynth';
import type { AudioLiveFrame, AudioSourceKind } from '../audio/types';
import type { RgbColor } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { computeHarmonizedAccent } from '../utils/colorMath';

interface VuMeterCanvasProps {
  theme: AppTheme;
  source: AudioSourceKind;
  color: RgbColor;
  power: boolean;
}

const SEGMENTS = 24;
const BAR_HEIGHT = 16;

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
    inactive: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(18, 20, 25, 0.1)',
    normal: isDark ? '#f4f3ef' : '#121419',
    peak: isDark ? tokens.accentBright : tokens.accent,
    tick: tokens.accentBright,
  };
}

/**
 * Студийный аппаратный 24-сегментный VU-метр на <canvas> (120 Гц zero-render):
 * — Монохромные деления + один чистый OKLCH-акцент на пике бита;
 * — Вертикальная засечка порога чувствительности двигается в реальном времени;
 * — 0 React setState, 0 getComputedStyle, 0 forced reflow, 0 blur/glow.
 */
export const VuMeterCanvas = memo(function VuMeterCanvas({
  theme,
  source,
  color,
  power,
}: VuMeterCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const beatDotRef = useRef<HTMLSpanElement | null>(null);
  const paletteRef = useRef<CachedPalette>(buildPalette(theme, color, power));
  const widthRef = useRef<number>(350);
  const dprRef = useRef<number>(1);

  paletteRef.current = buildPalette(theme, color, power);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    let sized = false;

    const applySize = (cssWidth: number) => {
      const w = Math.max(180, Math.round(cssWidth));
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
          applySize(entry.contentRect.width);
        }
      });
      ro.observe(canvas);
    }

    const drawFrame = (frame: AudioLiveFrame) => {
      if (!sized) applySize(350);
      if (!ctx) ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = widthRef.current;
      const dpr = dprRef.current;
      const pal = paletteRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, BAR_HEIGHT);

      const gap = 3;
      const segW = (w - gap * (SEGMENTS - 1)) / SEGMENTS;
      const segY = 3;
      const segH = BAR_HEIGHT - 6;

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
          ctx.globalAlpha = isPeakZone ? 1 : 0.72;
        } else {
          ctx.fillStyle = pal.inactive;
          ctx.globalAlpha = 1;
        }
        ctx.fillRect(x, segY, Math.max(2, segW), segH);
      }

      const tickX = Math.max(1, Math.min(w - 2, frame.threshold * w));
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = pal.tick;
      ctx.fillRect(tickX - 0.75, 0, 1.5, BAR_HEIGHT);
      ctx.globalAlpha = 1;

      if (beatDotRef.current) {
        beatDotRef.current.style.opacity = frame.envelope > 0.35 ? '1' : '0.28';
      }
    };

    const unsub = audioEngine.subscribeFrame(drawFrame);
    return () => {
      unsub();
      ro?.disconnect();
    };
  }, [source]);

  return (
    <div className="space-y-1.5" data-testid="vu-meter" style={{ contain: 'layout style paint' }}>
      <div className="flex items-center justify-between gap-2 px-0.5 text-[13px] font-semibold text-ink-muted">
        <div className="flex items-center gap-2">
          <span
            ref={beatDotRef}
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-accent-bright"
            style={{ opacity: 0.28 }}
          />
          <span>{source === 'demo' ? `Демо-бит · ${DEMO_BPM} BPM` : 'Микрофон · 40–160 Гц'}</span>
        </div>
        <span className="text-[12.5px] font-medium text-ink-subtle tabular-nums">VU · 24</span>
      </div>

      <canvas
        ref={canvasRef}
        aria-label="Индикатор уровня звука и порога бита"
        className="block w-full"
        style={{ height: BAR_HEIGHT }}
      />
    </div>
  );
});
