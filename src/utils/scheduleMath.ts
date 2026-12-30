export type ScheduleAction = 'off' | 'sunrise';

/**
 * Еженедельное расписание по дням недели (бит 0 = Пн ... бит 6 = Вс).
 * Синхронизируется 1-в-1 с нативным LedAlarmScheduler.java через SharedPreferences.
 */
export interface LedSchedule {
  id: string;
  name: string;
  enabled: boolean;
  hour: number; // 0..23
  minute: number; // 0..59
  daysMask: number; // 1..127 (0x7f)
  action: ScheduleAction;
  /** Плавное 2-минутное затухание перед выключением (для action = 'off') */
  softFade: boolean;
  /** Длительность рассвета в минутах (для action = 'sunrise') */
  durationMin: number;
}

export const MAX_SCHEDULES = 5;
export const WEEKDAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;
export const MASK_ALL_DAYS = 0x7f; // 127
export const MASK_WEEKDAYS = 0x1f; // Пн-Пт
export const MASK_WEEKENDS = 0x60; // Сб-Вс

export function isDayBitSet(daysMask: number, dayIndex: number): boolean {
  if (dayIndex < 0 || dayIndex > 6) return false;
  return (daysMask & (1 << dayIndex)) !== 0;
}

export function toggleDayBit(daysMask: number, dayIndex: number): number {
  if (dayIndex < 0 || dayIndex > 6) return daysMask;
  const next = daysMask ^ (1 << dayIndex);
  // Не оставляем пустую маску дней
  return next === 0 ? daysMask : next;
}

export function formatScheduleClock(hour: number, minute: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  const m = Math.max(0, Math.min(59, Math.floor(minute)));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatDaysMaskLabel(daysMask: number): string {
  const mask = daysMask & MASK_ALL_DAYS;
  if (mask === MASK_ALL_DAYS) return 'Каждый день';
  if (mask === MASK_WEEKDAYS) return 'Будни';
  if (mask === MASK_WEEKENDS) return 'Выходные';
  const picked: string[] = [];
  for (let i = 0; i < 7; i++) {
    if ((mask & (1 << i)) !== 0) picked.push(WEEKDAY_SHORT[i]);
  }
  return picked.length > 0 ? picked.join(', ') : 'Не выбрано';
}

/**
 * Вычисляет ближайшее время срабатывания расписания в миллисекундах (локальное время).
 * Зеркало LedAlarmScheduler.computeNextOccurrenceMs — корректно учитывает переход через полночь.
 */
export function computeNextScheduleOccurrence(
  schedule: Pick<LedSchedule, 'hour' | 'minute' | 'daysMask' | 'enabled'>,
  nowMs = Date.now(),
): number | null {
  if (!schedule.enabled) return null;
  const mask = schedule.daysMask & MASK_ALL_DAYS;
  if (mask === 0) return null;

  const hour = Math.max(0, Math.min(23, Math.floor(schedule.hour)));
  const minute = Math.max(0, Math.min(59, Math.floor(schedule.minute)));
  const base = new Date(nowMs);

  for (let offsetDays = 0; offsetDays < 8; offsetDays++) {
    const cand = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + offsetDays,
      hour,
      minute,
      0,
      0,
    );
    if (cand.getTime() <= nowMs + 1500) continue;

    // JS getDay(): Вс=0, Пн=1..Сб=6 -> наш бит 0=Пн..6=Вс
    const jsDow = cand.getDay();
    const bitIndex = jsDow === 0 ? 6 : jsDow - 1;
    if ((mask & (1 << bitIndex)) !== 0) {
      return cand.getTime();
    }
  }
  return null;
}

export function findNextActiveSchedule(
  schedules: readonly LedSchedule[],
  nowMs = Date.now(),
): { schedule: LedSchedule; fireAtMs: number } | null {
  let best: { schedule: LedSchedule; fireAtMs: number } | null = null;
  for (const s of schedules) {
    const ts = computeNextScheduleOccurrence(s, nowMs);
    if (ts === null) continue;
    if (!best || ts < best.fireAtMs) {
      best = { schedule: s, fireAtMs: ts };
    }
  }
  return best;
}

export function sanitizeSchedules(raw: unknown): LedSchedule[] {
  if (!Array.isArray(raw)) return [];
  const out: LedSchedule[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const hour =
      typeof r.hour === 'number' && Number.isFinite(r.hour)
        ? Math.max(0, Math.min(23, Math.floor(r.hour)))
        : 23;
    const minute =
      typeof r.minute === 'number' && Number.isFinite(r.minute)
        ? Math.max(0, Math.min(59, Math.floor(r.minute)))
        : 30;
    const rawMask =
      typeof r.daysMask === 'number' && Number.isFinite(r.daysMask)
        ? Math.floor(r.daysMask) & MASK_ALL_DAYS
        : MASK_ALL_DAYS;
    const daysMask = rawMask === 0 ? MASK_ALL_DAYS : rawMask;
    const action: ScheduleAction = r.action === 'sunrise' ? 'sunrise' : 'off';
    out.push({
      id: typeof r.id === 'string' && r.id.trim() ? r.id : `sch-${out.length + 1}`,
      name:
        typeof r.name === 'string' && r.name.trim()
          ? r.name.trim().slice(0, 28)
          : action === 'sunrise'
            ? 'Утренний рассвет'
            : 'Выключить свет',
      enabled: Boolean(r.enabled),
      hour,
      minute,
      daysMask,
      action,
      softFade: typeof r.softFade === 'boolean' ? r.softFade : true,
      durationMin:
        typeof r.durationMin === 'number' && Number.isFinite(r.durationMin)
          ? Math.max(5, Math.min(45, Math.round(r.durationMin)))
          : 20,
    });
    if (out.length >= MAX_SCHEDULES) break;
  }
  return out;
}
