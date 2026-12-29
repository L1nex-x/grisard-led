import { Clock, Minus, Plus, Timer, TimerOff } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { ModalDialog } from '../design-system/ModalDialog';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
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

interface TimerSheetProps {
  open: boolean;
  onClose: () => void;
  activeTimer: PersistedTimerState | null;
  remainingSec: number | null;
  defaultSoftFade: boolean;
  onApplyTimer: (next: PersistedTimerState) => void;
  onExtendTimer: (extraMinutes: number) => void;
  onCancelTimer: () => void;
  onChangeDefaultSoftFade: (enabled: boolean) => void;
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
  onApplyTimer,
  onExtendTimer,
  onCancelTimer,
  onChangeDefaultSoftFade,
}: TimerSheetProps) {
  const [tab, setTab] = useState<TimerMode>('duration');
  const [hours, setHours] = useState<number>(0);
  const [minutes, setMinutes] = useState<number>(45);
  const [clockHour, setClockHour] = useState<number>(() => getDefaultClockTarget().hour);
  const [clockMinute, setClockMinute] = useState<number>(() => getDefaultClockTarget().minute);
  const [softFade, setSoftFade] = useState<boolean>(defaultSoftFade);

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

  const stepClockHour = (delta: number) => {
    setClockHour((prev) => (prev + delta + 24) % 24);
  };

  const stepClockMinute = (delta: number) => {
    setClockMinute((prev) => (prev + delta + 60) % 60);
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Таймер погашения"
      subtitle={
        isRunning && remainingSec !== null
          ? `Осталось ${formatCountdownClock(remainingSec)}${
              activeTimer?.targetClockLabel ? ` (до ${activeTimer.targetClockLabel})` : ''
            }`
          : 'Выберите интервал или точное время выключения'
      }
    >
      {() => (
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

          {/* Произвольное время: Через время | В точное время */}
          <section className="space-y-3">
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
                  <label htmlFor="timer-hours-input" className="block text-[12.5px] text-ink-muted">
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
                        onChange={(e) => setClockHour(clampInt(Number(e.target.value), 0, 23))}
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
                        onChange={(e) => setClockMinute(clampInt(Number(e.target.value), 0, 59))}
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
                <p className="text-[12.5px] text-ink-muted">Мягко гасит яркость за 2 минуты</p>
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
        </div>
      )}
    </ModalDialog>
  );
});
