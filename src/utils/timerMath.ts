export type TimerMode = 'duration' | 'clock';

export interface PersistedTimerState {
  endAtMs: number;
  mode: TimerMode;
  softFade: boolean;
  /** Форматированная метка точного времени («01:30») для режима clock */
  targetClockLabel: string | null;
  /** Яркость, зафиксированная в момент входа в финальное 2-минутное окно затухания */
  fadeStartBrightness: number | null;
}

export const SOFT_FADE_WINDOW_MS = 2 * 60 * 1000; // 2 минуты плавного погашения

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Вычисляет целевой timestamp выключения «Через время» (0–12 ч, 0–59 мин, минимум 1 мин).
 * Возвращает null при 0 ч 0 м.
 */
export function computeDurationEndAt(nowMs: number, hours: number, minutes: number): number | null {
  const h = clampInt(hours, 0, 12);
  const m = clampInt(minutes, 0, 59);
  const totalMinutes = h * 60 + m;
  if (totalMinutes < 1) return null;
  return nowMs + totalMinutes * 60 * 1000;
}

/**
 * Вычисляет целевой timestamp «В точное время» (ЧЧ:ММ).
 * Если время уже прошло сегодня, переносит на завтра и помечает isTomorrow = true.
 */
export function computeClockTargetEndAt(
  now: Date,
  targetHour: number,
  targetMinute: number,
): { endAtMs: number; isTomorrow: boolean; clockLabel: string } {
  const h = clampInt(targetHour, 0, 23);
  const m = clampInt(targetMinute, 0, 59);
  const clockLabel = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  const candidate = new Date(now.getTime());
  candidate.setHours(h, m, 0, 0);

  let isTomorrow = false;
  if (candidate.getTime() <= now.getTime() + 1000) {
    candidate.setDate(candidate.getDate() + 1);
    isTomorrow = true;
  }

  return {
    endAtMs: candidate.getTime(),
    isTomorrow,
    clockLabel,
  };
}

/**
 * Вычисляет текущую целевую яркость в последние 2 минуты мягкого затухания.
 * До входа в окно затухания возвращает исходную яркость без изменений.
 */
export function computeSoftFadeBrightness(
  remainingMs: number,
  baseBrightness: number,
  fadeWindowMs = SOFT_FADE_WINDOW_MS,
): number {
  const safeBase = clampInt(baseBrightness, 1, 100);
  if (remainingMs >= fadeWindowMs) return safeBase;
  if (remainingMs <= 0) return 1;
  const ratio = Math.max(0, Math.min(1, remainingMs / fadeWindowMs));
  return Math.max(1, Math.round(safeBase * ratio));
}

export function formatCountdownClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatTimerHeaderBadge(
  remainingSec: number,
  mode: TimerMode,
  clockLabel: string | null,
): string {
  if (mode === 'clock' && clockLabel && remainingSec > 120) {
    return `до ${clockLabel}`;
  }
  return formatCountdownClock(remainingSec);
}

export function formatDurationSummary(hours: number, minutes: number): string {
  const h = clampInt(hours, 0, 12);
  const m = clampInt(minutes, 0, 59);
  if (h > 0 && m > 0) return `${h} ч ${m} м`;
  if (h > 0) return `${h} ч`;
  return `${m} м`;
}
