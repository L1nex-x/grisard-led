import {
  AlarmClock,
  CalendarClock,
  Clock,
  Minus,
  Plus,
  Sunrise,
  Timer,
  TimerOff,
  Trash2,
} from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { ModalDialog } from '../design-system/ModalDialog';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import {
  formatDaysMaskLabel,
  formatScheduleClock,
  isDayBitSet,
  type LedSchedule,
  MASK_ALL_DAYS,
  MAX_SCHEDULES,
  type ScheduleAction,
  toggleDayBit,
  WEEKDAY_SHORT,
} from '../utils/scheduleMath';
import {
  clampInt,
  computeClockTargetEndAt,
  computeDurationEndAt,
  formatCountdownClock,
  formatDurationSummary,
  type PersistedTimerState,
  type TimerMode,
} from '../utils/timerMath';

const QUICK_PRESETS: readonly { minutes: number; label: string }[] = [
  { minutes: 15, label: '15 м' },
  { minutes: 30, label: '30 м' },
  { minutes: 60, label: '1 ч' },
  { minutes: 120, label: '2 ч' },
] as const;

type SheetTab = 'timer' | 'schedules';

interface TimerSheetProps {
  open: boolean;
  onClose: () => void;
  activeTimer: PersistedTimerState | null;
  remainingSec: number | null;
  defaultSoftFade: boolean;
  schedules: LedSchedule[];
  canScheduleExactAlarms: boolean | null;
  onApplyTimer: (next: PersistedTimerState) => void;
  onExtendTimer: (extraMinutes: number) => void;
  onCancelTimer: () => void;
  onChangeDefaultSoftFade: (enabled: boolean) => void;
  onAddSchedule: (schedule: LedSchedule) => void;
  onToggleSchedule: (id: string) => void;
  onDeleteSchedule: (id: string) => void;
  onRequestExactAlarms: () => void;
}

function getDefaultClockTarget(): { hour: number; minute: number } {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const roundedMin = Math.ceil(d.getMinutes() / 5) * 5;
  if (roundedMin >= 60) {
    d.setHours(d.getHours() + 1, 0, 0, 0);
  } else {
    d.setMinutes(roundedMin, 0, 0);
  }
  return { hour: d.getHours(), minute: d.getMinutes() };
}

export const TimerSheet = memo(function TimerSheet({
  open,
  onClose,
  activeTimer,
  remainingSec,
  defaultSoftFade,
  schedules,
  canScheduleExactAlarms,
  onApplyTimer,
  onExtendTimer,
  onCancelTimer,
  onChangeDefaultSoftFade,
  onAddSchedule,
  onToggleSchedule,
  onDeleteSchedule,
  onRequestExactAlarms,
}: TimerSheetProps) {
  const [sheetTab, setSheetTab] = useState<SheetTab>('timer');
  const [tab, setTab] = useState<TimerMode>('duration');
  const [hours, setHours] = useState<number>(0);
  const [minutes, setMinutes] = useState<number>(45);
  const [clockHour, setClockHour] = useState<number>(() => getDefaultClockTarget().hour);
  const [clockMinute, setClockMinute] = useState<number>(() => getDefaultClockTarget().minute);
  const [softFade, setSoftFade] = useState<boolean>(defaultSoftFade);

  // Форма создания расписания
  const [schHour, setSchHour] = useState<number>(23);
  const [schMinute, setSchMinute] = useState<number>(30);
  const [schDaysMask, setSchDaysMask] = useState<number>(MASK_ALL_DAYS);
  const [schAction, setSchAction] = useState<ScheduleAction>('off');
  const [schSoftFade, setSchSoftFade] = useState<boolean>(true);
  const [schDurationMin, setSchDurationMin] = useState<number>(20);
  const [bodyStage, setBodyStage] = useState<0 | 1>(0);

  useEffect(() => {
    if (!open) {
      const reset = window.setTimeout(() => setBodyStage(0), 260);
      return () => window.clearTimeout(reset);
    }
    const t = window.setTimeout(() => setBodyStage(1), 75);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setSoftFade(activeTimer?.softFade ?? defaultSoftFade);
    if (activeTimer?.mode === 'clock' && activeTimer.targetClockLabel) {
      const [hStr, mStr] = activeTimer.targetClockLabel.split(':');
      setClockHour(clampInt(Number(hStr), 0, 23));
      setClockMinute(clampInt(Number(mStr), 0, 59));
      setTab('clock');
    } else {
      const defClock = getDefaultClockTarget();
      setClockHour(defClock.hour);
      setClockMinute(defClock.minute);
    }
  }, [open, activeTimer, defaultSoftFade]);

  const isRunning = activeTimer !== null && remainingSec !== null && remainingSec > 0;
  const durationValid = hours * 60 + minutes >= 1;

  const clockPreview = useMemo(
    () => computeClockTargetEndAt(new Date(), clockHour, clockMinute),
    [clockHour, clockMinute],
  );

  const handleToggleSoftFade = () => {
    const next = !softFade;
    setSoftFade(next);
    onChangeDefaultSoftFade(next);
  };

  const handleQuickPreset = (presetMinutes: number) => {
    const endAtMs = computeDurationEndAt(Date.now(), 0, presetMinutes);
    if (!endAtMs) return;
    onApplyTimer({
      endAtMs,
      mode: 'duration',
      softFade,
      targetClockLabel: null,
      fadeStartBrightness: null,
    });
    onClose();
  };

  const handleConfirmCustom = () => {
    if (tab === 'duration') {
      const endAtMs = computeDurationEndAt(Date.now(), hours, minutes);
      if (!endAtMs) return;
      onApplyTimer({
        endAtMs,
        mode: 'duration',
        softFade,
        targetClockLabel: null,
        fadeStartBrightness: null,
      });
      onClose();
      return;
    }

    const res = computeClockTargetEndAt(new Date(), clockHour, clockMinute);
    onApplyTimer({
      endAtMs: res.endAtMs,
      mode: 'clock',
      softFade,
      targetClockLabel: res.clockLabel,
      fadeStartBrightness: null,
    });
    onClose();
  };

  const handleCreateSchedule = () => {
    if (schedules.length >= MAX_SCHEDULES) return;
    const entry: LedSchedule = {
      id: `sch-${Date.now().toString(36)}`,
      name: schAction === 'sunrise' ? 'Утренний рассвет' : 'Выключить свет',
      enabled: true,
      hour: schHour,
      minute: schMinute,
      daysMask: schDaysMask,
      action: schAction,
      softFade: schSoftFade,
      durationMin: schDurationMin,
    };
    onAddSchedule(entry);
  };

  const stepHours = (delta: number) => {
    setHours((prev) => {
      const next = clampInt(prev + delta, 0, 12);
      if (next === 12) setMinutes(0);
      return next;
    });
  };

  const stepMinutes = (delta: number) => {
    setMinutes((prev) => {
      if (hours === 12 && delta > 0) return 0;
      return (prev + delta + 60) % 60;
    });
  };

  const stepClockHour = (delta: number) => setClockHour((prev) => (prev + delta + 24) % 24);
  const stepClockMinute = (delta: number) => setClockMinute((prev) => (prev + delta + 60) % 60);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Таймер и расписание"
      subtitle={
        isRunning && remainingSec !== null
          ? `Осталось ${formatCountdownClock(remainingSec)}${
              activeTimer?.targetClockLabel ? ` (до ${activeTimer.targetClockLabel})` : ''
            }`
          : 'Работает в фоне и глубоком сне Android'
      }
    >
      {() => (
        <div className="space-y-4">
          {/* Верхний переключатель: Таймер | Расписание */}
          <div
            role="tablist"
            aria-label="Раздел времени"
            className="grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sheetTab === 'timer'}
              data-testid="sheet-tab-timer"
              onClick={() => setSheetTab('timer')}
              className={`pressable flex h-10 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] ${
                sheetTab === 'timer'
                  ? 'bg-accent-soft font-semibold text-accent-bright'
                  : 'font-normal text-ink-muted'
              }`}
            >
              <Timer className="h-4 w-4" aria-hidden="true" />
              <span>Таймер</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sheetTab === 'schedules'}
              data-testid="sheet-tab-schedules"
              onClick={() => setSheetTab('schedules')}
              className={`pressable flex h-10 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] ${
                sheetTab === 'schedules'
                  ? 'bg-accent-soft font-semibold text-accent-bright'
                  : 'font-normal text-ink-muted'
              }`}
            >
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
              <span>Расписание{schedules.length > 0 ? ` (${schedules.length})` : ''}</span>
            </button>
          </div>

          {canScheduleExactAlarms === false ? (
            <div
              data-testid="exact-alarm-warning"
              className="flex items-center justify-between gap-2.5 rounded-[10px] border border-accent/40 bg-accent-soft px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlarmClock className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
                <p className="text-[12.5px] leading-snug text-ink">
                  Разрешите точные будильники, чтобы таймер срабатывал в Doze-сне.
                </p>
              </div>
              <button
                type="button"
                data-testid="timer-exact-alarm-btn"
                onClick={onRequestExactAlarms}
                className="btn-primary h-8 shrink-0 rounded-[8px] px-2.5 text-[12px] font-semibold"
              >
                Разрешить
              </button>
            </div>
          ) : null}

          {sheetTab === 'timer' ? (
            <div className="space-y-4">
              {isRunning && remainingSec !== null ? (
                <section
                  data-testid="active-timer-banner"
                  className="space-y-3 rounded-[10px] border border-accent/40 bg-accent-soft p-3.5"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <div>
                      <p className="text-[12.5px] font-medium text-ink-muted">
                        {activeTimer.softFade ? 'С плавным затуханием (2 мин)' : 'Без затухания'}
                      </p>
                      <p
                        data-testid="active-timer-countdown"
                        className="font-display tabular-nums mt-1 text-[26px] leading-none font-normal text-accent-bright"
                      >
                        {formatCountdownClock(remainingSec)}
                      </p>
                    </div>
                    {activeTimer.targetClockLabel ? (
                      <span className="tabular-nums text-[14px] font-medium text-ink">
                        до {activeTimer.targetClockLabel}
                      </span>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="timer-extend-15"
                      onClick={() => onExtendTimer(15)}
                      className="btn-tonal inline-flex h-10 items-center justify-center gap-1.5 rounded-[8px] text-[13.5px] font-medium"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      15 мин
                    </button>
                    <button
                      type="button"
                      data-testid="timer-cancel-button"
                      onClick={() => {
                        onCancelTimer();
                        onClose();
                      }}
                      className="btn-tonal inline-flex h-10 items-center justify-center gap-1.5 rounded-[8px] text-[13.5px] font-medium text-terracotta-bright"
                    >
                      <TimerOff className="h-4 w-4" aria-hidden="true" />
                      Отменить
                    </button>
                  </div>
                </section>
              ) : null}

              {/* Быстрые пресеты 1-тап */}
              <div className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2">
                {QUICK_PRESETS.map((preset) => (
                  <button
                    key={preset.minutes}
                    type="button"
                    data-testid={`timer-option-${preset.minutes}`}
                    onClick={() => handleQuickPreset(preset.minutes)}
                    className="pressable tabular-nums flex h-11 cursor-pointer items-center justify-center text-[14px] font-medium text-ink"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {bodyStage >= 1 ? (
                <section className="space-y-3" style={{ contain: 'layout style' }}>
                  <div
                    role="tablist"
                    aria-label="Режим задания таймера"
                    data-testid="timer-mode-switch"
                    className="grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === 'duration'}
                      data-testid="timer-tab-duration"
                      onClick={() => setTab('duration')}
                      className={`pressable flex h-9 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] ${
                        tab === 'duration'
                          ? 'bg-accent-soft font-semibold text-accent-bright'
                          : 'font-normal text-ink-muted'
                      }`}
                    >
                      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Через время</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === 'clock'}
                      data-testid="timer-tab-clock"
                      onClick={() => setTab('clock')}
                      className={`pressable flex h-9 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] ${
                        tab === 'clock'
                          ? 'bg-accent-soft font-semibold text-accent-bright'
                          : 'font-normal text-ink-muted'
                      }`}
                    >
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>В точное время</span>
                    </button>
                  </div>

                  {tab === 'duration' ? (
                    <div data-testid="timer-duration-picker" className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-[10px] border border-line bg-surface-2 p-3">
                        <label
                          htmlFor="timer-hours-input"
                          className="block text-[12.5px] text-ink-muted"
                        >
                          Часы
                        </label>
                        <div className="mt-2 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            data-testid="timer-hours-dec"
                            aria-label="Уменьшить часы"
                            onClick={() => stepHours(-1)}
                            className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                          >
                            <Minus className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <input
                            id="timer-hours-input"
                            data-testid="timer-hours-input"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={12}
                            value={hours}
                            onChange={(e) => {
                              const val = clampInt(Number(e.target.value), 0, 12);
                              setHours(val);
                              if (val === 12) setMinutes(0);
                            }}
                            className="no-spinner font-display tabular-nums w-full min-w-0 bg-transparent text-center text-[24px] font-normal text-ink outline-none"
                          />
                          <button
                            type="button"
                            data-testid="timer-hours-inc"
                            aria-label="Увеличить часы"
                            onClick={() => stepHours(1)}
                            className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                          >
                            <Plus className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className="rounded-[10px] border border-line bg-surface-2 p-3">
                        <label
                          htmlFor="timer-minutes-input"
                          className="block text-[12.5px] text-ink-muted"
                        >
                          Минуты
                        </label>
                        <div className="mt-2 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            data-testid="timer-minutes-dec"
                            aria-label="Уменьшить минуты"
                            onClick={() => stepMinutes(-1)}
                            className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                          >
                            <Minus className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <input
                            id="timer-minutes-input"
                            data-testid="timer-minutes-input"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={59}
                            value={minutes}
                            onChange={(e) => {
                              const val = clampInt(Number(e.target.value), 0, 59);
                              setMinutes(hours === 12 ? 0 : val);
                            }}
                            className="no-spinner font-display tabular-nums w-full min-w-0 bg-transparent text-center text-[24px] font-normal text-ink outline-none"
                          />
                          <button
                            type="button"
                            data-testid="timer-minutes-inc"
                            aria-label="Увеличить минуты"
                            onClick={() => stepMinutes(1)}
                            className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                          >
                            <Plus className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div data-testid="timer-clock-picker" className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="rounded-[10px] border border-line bg-surface-2 p-3">
                          <label
                            htmlFor="timer-clock-hour"
                            className="block text-[12.5px] text-ink-muted"
                          >
                            Час
                          </label>
                          <div className="mt-2 flex items-center justify-between gap-1">
                            <button
                              type="button"
                              data-testid="timer-clock-hour-dec"
                              aria-label="Уменьшить час выключения"
                              onClick={() => stepClockHour(-1)}
                              className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                            >
                              <Minus className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <input
                              id="timer-clock-hour"
                              data-testid="timer-clock-hour-input"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={23}
                              value={String(clockHour).padStart(2, '0')}
                              onChange={(e) =>
                                setClockHour(clampInt(Number(e.target.value), 0, 23))
                              }
                              className="no-spinner font-display tabular-nums w-full min-w-0 bg-transparent text-center text-[24px] font-normal text-ink outline-none"
                            />
                            <button
                              type="button"
                              data-testid="timer-clock-hour-inc"
                              aria-label="Увеличить час выключения"
                              onClick={() => stepClockHour(1)}
                              className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                            >
                              <Plus className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        <div className="rounded-[10px] border border-line bg-surface-2 p-3">
                          <label
                            htmlFor="timer-clock-minute"
                            className="block text-[12.5px] text-ink-muted"
                          >
                            Минуты
                          </label>
                          <div className="mt-2 flex items-center justify-between gap-1">
                            <button
                              type="button"
                              data-testid="timer-clock-minute-dec"
                              aria-label="Уменьшить минуты выключения"
                              onClick={() => stepClockMinute(-5)}
                              className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                            >
                              <Minus className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <input
                              id="timer-clock-minute"
                              data-testid="timer-clock-minute-input"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={59}
                              value={String(clockMinute).padStart(2, '0')}
                              onChange={(e) =>
                                setClockMinute(clampInt(Number(e.target.value), 0, 59))
                              }
                              className="no-spinner font-display tabular-nums w-full min-w-0 bg-transparent text-center text-[24px] font-normal text-ink outline-none"
                            />
                            <button
                              type="button"
                              data-testid="timer-clock-minute-inc"
                              aria-label="Увеличить минуты выключения"
                              onClick={() => stepClockMinute(5)}
                              className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink"
                            >
                              <Plus className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>

                      <p
                        data-testid="timer-clock-hint"
                        className="text-center text-[13.5px] text-ink-muted"
                      >
                        Выключится {clockPreview.isTomorrow ? 'завтра' : 'сегодня'} в{' '}
                        <span className="font-display tabular-nums font-medium text-ink">
                          {clockPreview.clockLabel}
                        </span>
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium text-ink">Плавное затухание</p>
                      <p className="text-[12.5px] text-ink-muted">
                        Мягко гасит яркость за 2 минуты
                      </p>
                    </div>
                    <ToggleSwitch
                      testId="timer-soft-fade-toggle"
                      checked={softFade}
                      onChange={handleToggleSoftFade}
                      label="Плавное затухание перед выключением"
                    />
                  </div>

                  {tab === 'duration' && !durationValid ? (
                    <p className="text-center text-[13px] text-terracotta-bright">
                      Минимальный интервал: 1 минута
                    </p>
                  ) : null}

                  <button
                    type="button"
                    data-testid="timer-apply-button"
                    disabled={tab === 'duration' && !durationValid}
                    onClick={handleConfirmCustom}
                    className="btn-primary flex h-12 w-full items-center justify-center rounded-[10px] px-4 text-[14px] font-semibold disabled:opacity-45"
                  >
                    {tab === 'duration'
                      ? durationValid
                        ? `Включить таймер · ${formatDurationSummary(hours, minutes)}`
                        : 'Выберите время'
                      : `Выключить ${clockPreview.isTomorrow ? 'завтра ' : ''}в ${clockPreview.clockLabel}`}
                  </button>
                </section>
              ) : null}
            </div>
          ) : (
            /* Вкладка «Расписание» (до 5 еженедельных расписаний на системном AlarmManager) */
            <div data-testid="schedules-panel" className="space-y-4">
              {schedules.length > 0 ? (
                <ul data-testid="schedule-list" className="space-y-2">
                  {schedules.map((sch) => (
                    <li
                      key={sch.id}
                      data-testid={`schedule-item-${sch.id}`}
                      className="flex items-center justify-between gap-2.5 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          <span className="font-display tabular-nums text-[20px] font-normal text-ink">
                            {formatScheduleClock(sch.hour, sch.minute)}
                          </span>
                          <span className="truncate text-[12.5px] font-medium text-accent-bright">
                            {sch.action === 'sunrise'
                              ? `Рассвет · ${sch.durationMin} м`
                              : sch.softFade
                                ? 'Выкл · плавно'
                                : 'Выкл'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[12px] text-ink-muted">
                          {formatDaysMaskLabel(sch.daysMask)}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <ToggleSwitch
                          checked={sch.enabled}
                          onChange={() => onToggleSchedule(sch.id)}
                          label={`Расписание ${formatScheduleClock(sch.hour, sch.minute)}`}
                        />
                        <button
                          type="button"
                          aria-label="Удалить расписание"
                          onClick={() => onDeleteSchedule(sch.id)}
                          className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] text-terracotta-bright"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-[10px] border border-line bg-surface-2 px-3.5 py-3 text-[13px] text-ink-muted">
                  Добавьте расписание: лента сама выключится ночью или мягко включит рассвет утром
                  даже при заблокированном телефоне.
                </p>
              )}

              {schedules.length < MAX_SCHEDULES ? (
                <section className="space-y-3 rounded-[10px] border border-line bg-surface-2 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13.5px] font-semibold text-ink">Новое расписание</p>
                    <div className="inline-grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[8px] border border-line bg-surface">
                      <button
                        type="button"
                        data-testid="schedule-action-off"
                        onClick={() => setSchAction('off')}
                        className={`pressable h-7 px-2.5 text-[12px] ${
                          schAction === 'off'
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'text-ink-muted'
                        }`}
                      >
                        Выключить
                      </button>
                      <button
                        type="button"
                        data-testid="schedule-action-sunrise"
                        onClick={() => setSchAction('sunrise')}
                        className={`pressable inline-flex h-7 items-center gap-1 px-2.5 text-[12px] ${
                          schAction === 'sunrise'
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'text-ink-muted'
                        }`}
                      >
                        <Sunrise className="h-3 w-3" aria-hidden="true" />
                        Рассвет
                      </button>
                    </div>
                  </div>

                  {/* Время ЧЧ:ММ */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-2 py-1.5">
                      <button
                        type="button"
                        aria-label="Уменьшить час расписания"
                        onClick={() => setSchHour((h) => (h + 23) % 24)}
                        className="pressable flex h-8 w-8 items-center justify-center rounded-[6px] text-ink"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span
                        data-testid="schedule-hour-value"
                        className="font-display tabular-nums text-[20px] text-ink"
                      >
                        {String(schHour).padStart(2, '0')}
                      </span>
                      <button
                        type="button"
                        aria-label="Увеличить час расписания"
                        onClick={() => setSchHour((h) => (h + 1) % 24)}
                        className="pressable flex h-8 w-8 items-center justify-center rounded-[6px] text-ink"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-2 py-1.5">
                      <button
                        type="button"
                        aria-label="Уменьшить минуты расписания"
                        onClick={() => setSchMinute((m) => (m + 55) % 60)}
                        className="pressable flex h-8 w-8 items-center justify-center rounded-[6px] text-ink"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span
                        data-testid="schedule-minute-value"
                        className="font-display tabular-nums text-[20px] text-ink"
                      >
                        {String(schMinute).padStart(2, '0')}
                      </span>
                      <button
                        type="button"
                        aria-label="Увеличить минуты расписания"
                        onClick={() => setSchMinute((m) => (m + 5) % 60)}
                        className="pressable flex h-8 w-8 items-center justify-center rounded-[6px] text-ink"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Дни недели Пн..Вс */}
                  <div className="grid grid-cols-7 gap-1">
                    {WEEKDAY_SHORT.map((dayLabel, idx) => {
                      const active = isDayBitSet(schDaysMask, idx);
                      return (
                        <button
                          key={dayLabel}
                          type="button"
                          data-testid={`schedule-day-${idx}`}
                          aria-pressed={active}
                          onClick={() => setSchDaysMask((m) => toggleDayBit(m, idx))}
                          className={`pressable flex h-8 items-center justify-center rounded-[7px] border text-[12px] ${
                            active
                              ? 'border-accent/55 bg-accent-soft font-semibold text-accent-bright'
                              : 'border-line bg-surface text-ink-muted'
                          }`}
                        >
                          {dayLabel}
                        </button>
                      );
                    })}
                  </div>

                  {schAction === 'off' ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] text-ink">Плавное затухание за 2 мин</span>
                      <ToggleSwitch
                        checked={schSoftFade}
                        onChange={() => setSchSoftFade((v) => !v)}
                        label="Плавное затухание по расписанию"
                      />
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] text-ink">Длительность рассвета</span>
                      <div className="inline-grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[7px] border border-line bg-surface">
                        {[15, 20, 30].map((min) => (
                          <button
                            key={min}
                            type="button"
                            onClick={() => setSchDurationMin(min)}
                            className={`pressable tabular-nums h-7 px-2.5 text-[12px] ${
                              schDurationMin === min
                                ? 'bg-accent-soft font-semibold text-accent-bright'
                                : 'text-ink-muted'
                            }`}
                          >
                            {min} м
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="schedule-save-button"
                    onClick={handleCreateSchedule}
                    className="btn-primary flex h-11 w-full items-center justify-center gap-1.5 rounded-[9px] text-[13.5px] font-semibold"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Добавить · {formatScheduleClock(schHour, schMinute)}
                  </button>
                </section>
              ) : (
                <p className="text-center text-[12.5px] text-ink-muted">
                  Достигнут лимит из {MAX_SCHEDULES} расписаний
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </ModalDialog>
  );
});
