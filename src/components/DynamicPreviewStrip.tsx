import { memo, useEffect, useMemo, useRef } from 'react';
import { sampleCustomDynamicFrame } from '../ble/dynamicEngine';
import type { DynamicTransitionStyle, SpectrumSubMode } from '../ble/types';
import { hexToRgb } from '../utils/colorMath';

interface DynamicPreviewStripProps {
  colors: string[];
  style: DynamicTransitionStyle;
  spectrumMode?: SpectrumSubMode;
  stepSeconds: number;
  depth: number;
  brightness: number;
  active: boolean;
  height?: number;
  testId?: string;
}

/** Фиксированная GPU-линейка из 12 диодов: O(1) независимо от того, 2 цвета в цепочке или 100+! */
const LED_COUNT = 12;
const LED_INDICES = Array.from({ length: LED_COUNT }, (_, i) => i);
const FRAME_MIN_INTERVAL_MS = 32;

/**
 * 120 Гц живое превью ленты из 12 GPU-диодов (0 canvas allocation, 0 forced reflow, 0 blur):
 * сэмплирует текущую цепочку любой длины через тот же OKLab Catmull-Rom движок, что и реальная лента.
 */
export const DynamicPreviewStrip = memo(function DynamicPreviewStrip({
  colors,
  style,
  spectrumMode = 'gamut',
  stepSeconds,
  depth,
  brightness,
  active,
  height = 12,
  testId = 'dynamic-preview-canvas',
}: DynamicPreviewStripProps) {
  const cellRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const rgbList = useMemo(() => colors.map(hexToRgb), [colors]);

  const paramsRef = useRef({ rgbList, style, spectrumMode, stepSeconds, depth, brightness });
  paramsRef.current = { rgbList, style, spectrumMode, stepSeconds, depth, brightness };

  useEffect(() => {
    const paint = (elapsed: number) => {
      const {
        rgbList: list,
        style: st,
        spectrumMode: sm,
        stepSeconds: sec,
        depth: dp,
        brightness: br,
      } = paramsRef.current;
      const totalCycleMs = Math.max(800, list.length * sec * 1000);
      // Показываем пространственную волну вдоль ленты, охватывающую текущее звено или весь длинный спектр
      const phaseSpanMs =
        st === 'strobe' || st === 'breathe'
          ? 0
          : st === 'spectrum'
            ? Math.max(2400, sec * 450)
            : Math.min(totalCycleMs * 0.45, Math.max(900, sec * 320));

      for (let i = 0; i < LED_COUNT; i += 1) {
        const el = cellRefs.current[i];
        if (!el) continue;
        const localElapsed = elapsed + (i / (LED_COUNT - 1)) * phaseSpanMs;
        const sample = sampleCustomDynamicFrame(list, st, sec, localElapsed, br, dp, sm);
        el.style.backgroundColor = `rgb(${sample.color.r},${sample.color.g},${sample.color.b})`;
        el.style.opacity = Math.max(0.1, Math.min(1, sample.brightnessFloat / 100)).toFixed(2);
      }
    };

    if (!active) {
      paint(0);
      return;
    }

    const startedAt = performance.now();
    let lastDrawAt = 0;
    let rafId = 0;

    const tick = (now: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      if (lastDrawAt === 0 || now - lastDrawAt >= FRAME_MIN_INTERVAL_MS) {
        lastDrawAt = now;
        paint(Math.max(0, now - startedAt));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    let innerRaf = 0;
    const outerRaf = window.requestAnimationFrame(() => {
      innerRaf = window.requestAnimationFrame((t) => {
        innerRaf = 0;
        if (!document.hidden) tick(t);
      });
    });

    const onVisibility = () => {
      if (document.hidden && rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!document.hidden && !rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.cancelAnimationFrame(outerRaf);
      if (innerRaf) window.cancelAnimationFrame(innerRaf);
      if (rafId) window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active]);

  return (
    <div
      role="img"
      data-testid={testId}
      aria-label="Живое превью светового эффекта"
      className="flex w-full items-center gap-[2px] overflow-hidden rounded-[6px] border border-line bg-well p-[2px]"
      style={{ height: height + 6, contain: 'strict' }}
    >
      {LED_INDICES.map((i) => (
        <span
          key={i}
          ref={(node) => {
            cellRefs.current[i] = node;
          }}
          className="block h-full flex-1 rounded-[2px]"
          style={{ backgroundColor: colors[i % Math.max(1, colors.length)] ?? '#FF7A1F' }}
        />
      ))}
    </div>
  );
});
