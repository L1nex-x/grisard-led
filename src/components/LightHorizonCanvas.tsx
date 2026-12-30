import { memo, useEffect, useMemo, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import type { AudioLiveFrame } from '../audio/types';
import type { RgbColor } from '../ble/types';
import { isModalTransitionPaused } from '../design-system/ModalDialog';
import type { AppTheme } from '../storage/storage';
import { computeHarmonizedAccent } from '../utils/colorMath';

interface LightHorizonCanvasProps {
  theme: AppTheme;
  color: RgbColor;
  power: boolean;
  active?: boolean;
}

const CANVAS_HEIGHT = 36;

interface HorizonPalette {
  lineHex: string;
  baseTrack: string;
  rgb: RgbColor;
}

function parseHexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/**
 * Органичный световой отклик-горизонт для режима «Музыка» (120 Гц zero-render):
 * — Никаких столбиков эквалайзера и кислотного неона;
 * — Спокойная живая световая линия и мягкое дыхание в цвете ленты прямо на Canvas 2D;
 * — 0 React ре-рендеров, 0 CSS blur, 0 forced reflow.
 */
export const LightHorizonCanvas = memo(function LightHorizonCanvas({
  theme,
  color,
  power,
  active = true,
}: LightHorizonCanvasProps) {
  const palette = useMemo<HorizonPalette>(() => {
    const tokens = computeHarmonizedAccent(color, theme, power);
    const hex = theme === 'dark' ? tokens.accentBright : tokens.accent;
    return {
      lineHex: hex,
      baseTrack: theme === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(20, 20, 22, 0.12)',
      rgb: parseHexToRgb(hex),
    };
  }, [theme, color.r, color.g, color.b, power]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<HorizonPalette>(palette);
  paletteRef.current = palette;

  const widthRef = useRef<number>(330);
  const dprRef = useRef<number>(1);
  const phaseRef = useRef<number>(0);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    let sized = false;
    let pendingWidth = widthRef.current;
    let cachedGrad: CanvasGradient | null = null;
    let cachedGradKey = '';
    let lastDrawMs = 0;

    const applySizeIfNeeded = () => {
      const w = Math.max(160, Math.round(pendingWidth));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (sized && widthRef.current === w && dprRef.current === dpr) return;
      sized = true;
      widthRef.current = w;
      dprRef.current = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(CANVAS_HEIGHT * dpr);
    };

    let ro: ResizeObserver | null = null;

    const drawFrame = (frame: AudioLiveFrame) => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isModalTransitionPaused()) return;
      const now = performance.now();
      if (now - lastDrawMs < 24 && !frame.isBeat) return;
      lastDrawMs = now;

      applySizeIfNeeded();
      if (!ctx) ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = widthRef.current;
      const dpr = dprRef.current;
      const pal = paletteRef.current;
      const midY = CANVAS_HEIGHT * 0.56;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, CANVAS_HEIGHT);

      const energy = Math.min(
        1,
        Math.max(frame.level * 0.85, frame.bassEnergy * 0.9, frame.envelope),
      );
      phaseRef.current += 0.045 + energy * 0.075;
      const phase = phaseRef.current;

      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.lineWidth = 1;
      ctx.strokeStyle = pal.baseTrack;
      ctx.stroke();

      const amp = 2 + energy * 13.5;
      const steps = 36;

      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const x = t * w;
        const windowBell = Math.sin(t * Math.PI);
        const wave =
          Math.sin(t * Math.PI * 3.2 - phase) * 0.65 +
          Math.sin(t * Math.PI * 6.4 + phase * 1.35) * 0.35;
        const y =
          midY - Math.abs(wave) * amp * windowBell ** 1.45 - frame.envelope * 3.5 * windowBell;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = pal.lineHex;
      ctx.stroke();

      ctx.lineTo(w, CANVAS_HEIGHT);
      ctx.lineTo(0, CANVAS_HEIGHT);
      ctx.closePath();

      const gradKey = `${pal.rgb.r},${pal.rgb.g},${pal.rgb.b}`;
      if (!cachedGrad || cachedGradKey !== gradKey) {
        cachedGradKey = gradKey;
        cachedGrad = ctx.createLinearGradient(0, 2, 0, CANVAS_HEIGHT);
        cachedGrad.addColorStop(0, `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, 0.34)`);
        cachedGrad.addColorStop(1, `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, 0)`);
      }
      ctx.fillStyle = cachedGrad;
      ctx.fill();
    };

    let unsub: (() => void) | null = null;
    const deferId = window.setTimeout(() => {
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (entry && entry.contentRect.width > 0) {
            pendingWidth = entry.contentRect.width;
          }
        });
        ro.observe(canvas);
      }
      unsub = audioEngine.subscribeFrame(drawFrame);
    }, 45);

    return () => {
      window.clearTimeout(deferId);
      unsub?.();
      ro?.disconnect();
    };
  }, [active]);

  return (
    <div
      data-testid="light-horizon"
      className="w-full overflow-hidden rounded-[12px]"
      style={{ contain: 'layout style paint' }}
    >
      <canvas
        ref={canvasRef}
        aria-label="Световой отклик на ритм музыки"
        className="block w-full"
        style={{ height: CANVAS_HEIGHT }}
      />
    </div>
  );
});
