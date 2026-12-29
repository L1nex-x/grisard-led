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

  // Синхронизируем форму при открытии шторки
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
      const wrapped = (prev + delta + 60) % 60;
      return wrapped;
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
          : 'Задайте интервал или точное время выключения ленты'
      }
    >
      {() => (
        <div className="space-y-4">
          {/* Активный таймер: живой счётчик + быстрые действия +15 мин / Отменить */}
          {isRunning && remainingSec !== null ? (
            <section
              data-testid="active-timer-banner"
              className="recessed-well space-y-2.5 rounded-[11px] p-3.5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <p className="text-[13px] font-medium text-ink-muted">
                    {activeTimer.softFade
                      ? 'С плавным затуханием (2 мин)'
                      : 'Мгновенное выключение'}
                  </p>
                  <p
                    data-testid="active-timer-countdown"
                    className="font-mono-tech mt-0.5 text-[24px] leading-none font-semibold text-accent-bright"
                  >
                    {formatCountdownClock(remainingSec)}
                  </p>
                </div>
                {activeTimer.targetClockLabel ? (
                  <span className="font-mono-tech text-[14px] font-medium text-ink">
                    до {activeTimer.targetClockLabel}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="timer-extend-15"
                  onClick={() => onExtendTimer(15)}
                  className="btn-subtle inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] text-[13px] font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  15 мин
                </button>
                <button
                  type="button"
                  data-testid="timer-cancel-button"
                  onClick={() => {
                    onCancelTimer();
                    onClose();
                  }}
                  className="btn-outline inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] text-[13px] font-semibold text-terracotta-bright"
                >
                  <TimerOff className="h-3.5 w-3.5" aria-hidden="true" />
                  Отменить
                </button>
              </div>
            </section>
          ) : null}

          {/* Быстрые пресеты 1-тап */}
          <section className="space-y-1.5">
            <p className="text-[13px] font-medium text-ink-muted">Быстрый запуск</p>
            <div className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-key">
              {QUICK_PRESETS.map((preset) => (
                <button
                  key={preset.minutes}
                  type="button"
                  data-testid={`timer-option-${preset.minutes}`}
                  onClick={() => handleQuickPreset(preset.minutes)}
                  className="pressable font-mono-tech flex h-10 items-center justify-center text-[13.5px] font-semibold text-ink"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </section>

          {/* Произвольное время: Через время | В точное время */}
          <section className="space-y-3 border-t border-line pt-3.5">
            <fieldset
              data-testid="timer-mode-switch"
              className="m-0 grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-well p-0"
            >
              <legend className="sr-only">Режим задания таймера</legend>
              <label
                data-testid="timer-tab-duration"
                className={`pressable flex h-9 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
                  tab === 'duration'
                    ? 'bg-accent-soft font-semibold text-accent-bright'
                    : 'font-medium text-ink-muted'
                }`}
              >
                <input
                  type="radio"
                  name="timer-mode-tab"
                  value="duration"
                  checked={tab === 'duration'}
                  onChange={() => setTab('duration')}
                  className="sr-only"
                />
                <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Через время</span>
              </label>
              <label
                data-testid="timer-tab-clock"
                className={`pressable flex h-9 cursor-pointer items-center justify-center gap-1.5 text-[13.5px] has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-accent-bright ${
                  tab === 'clock'
                    ? 'bg-accent-soft font-semibold text-accent-bright'
                    : 'font-medium text-ink-muted'
                }`}
              >
                <input
                  type="radio"
                  name="timer-mode-tab"
                  value="clock"
                  checked={tab === 'clock'}
                  onChange={() => setTab('clock')}
                  className="sr-only"
                />
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>В точное время</span>
              </label>
            </fieldset>

            {tab === 'duration' ? (
              <div data-testid="timer-duration-picker" className="grid grid-cols-2 gap-2.5">
                {/* Часы 0–12 */}
                <div className="recessed-well rounded-[10px] p-2.5">
                  <div className="flex items-center justify-between text-[13px] text-ink-muted">
                    <label htmlFor="timer-hours-input">Часы</label>
                    <span className="font-mono-tech text-ink-subtle">0–12</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-testid="timer-hours-dec"
                      aria-label="Уменьшить часы"
                      onClick={() => stepHours(-1)}
                      className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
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
                      className="no-spinner font-mono-tech w-full min-w-0 bg-transparent text-center text-[24px] font-semibold text-ink outline-none"
                    />
                    <button
                      type="button"
                      data-testid="timer-hours-inc"
                      aria-label="Увеличить часы"
                      onClick={() => stepHours(1)}
                      className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Минуты 0–59 */}
                <div className="recessed-well rounded-[10px] p-2.5">
                  <div className="flex items-center justify-between text-[13px] text-ink-muted">
                    <label htmlFor="timer-minutes-input">Минуты</label>
                    <span className="font-mono-tech text-ink-subtle">0–59</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-testid="timer-minutes-dec"
                      aria-label="Уменьшить минуты"
                      onClick={() => stepMinutes(-1)}
                      className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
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
                      className="no-spinner font-mono-tech w-full min-w-0 bg-transparent text-center text-[24px] font-semibold text-ink outline-none"
                    />
                    <button
                      type="button"
                      data-testid="timer-minutes-inc"
                      aria-label="Увеличить минуты"
                      onClick={() => stepMinutes(1)}
                      className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div data-testid="timer-clock-picker" className="space-y-2">
                <div className="grid grid-cols-2 gap-2.5">
                  {/* Час суток 00–23 */}
                  <div className="recessed-well rounded-[10px] p-2.5">
                    <div className="flex items-center justify-between text-[13px] text-ink-muted">
                      <label htmlFor="timer-clock-hour">Час</label>
                      <span className="font-mono-tech text-ink-subtle">00–23</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        data-testid="timer-clock-hour-dec"
                        aria-label="Уменьшить час выключения"
                        onClick={() => stepClockHour(-1)}
                        className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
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
                        className="no-spinner font-mono-tech w-full min-w-0 bg-transparent text-center text-[24px] font-semibold text-ink outline-none"
                      />
                      <button
                        type="button"
                        data-testid="timer-clock-hour-inc"
                        aria-label="Увеличить час выключения"
                        onClick={() => stepClockHour(1)}
                        className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Минута суток 00–59 */}
                  <div className="recessed-well rounded-[10px] p-2.5">
                    <div className="flex items-center justify-between text-[13px] text-ink-muted">
                      <label htmlFor="timer-clock-minute">Минуты</label>
                      <span className="font-mono-tech text-ink-subtle">00–59</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        data-testid="timer-clock-minute-dec"
                        aria-label="Уменьшить минуты выключения"
                        onClick={() => stepClockMinute(-5)}
                        className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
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
                        className="no-spinner font-mono-tech w-full min-w-0 bg-transparent text-center text-[24px] font-semibold text-ink outline-none"
                      />
                      <button
                        type="button"
                        data-testid="timer-clock-minute-inc"
                        aria-label="Увеличить минуты выключения"
                        onClick={() => stepClockMinute(5)}
                        className="hw-key flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-ink"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                <p
                  data-testid="timer-clock-hint"
                  className="font-mono-tech text-center text-[13px] font-medium text-ink-muted"
                >
                  Выключится {clockPreview.isTomorrow ? 'завтра' : 'сегодня'} в{' '}
                  <span className="text-ink">{clockPreview.clockLabel}</span>
                </p>
              </div>
            )}

            {/* Опция мягкого погашения за последние 2 минуты */}
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-well/65 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-ink">Плавное затухание</p>
                <p className="text-[13px] text-ink-muted">
                  Мягко снизит яркость за последние 2 минуты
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
                Минимальный интервал таймера: 1 минута
              </p>
            ) : null}

            <button
              type="button"
              data-testid="timer-apply-button"
              disabled={tab === 'duration' && !durationValid}
              onClick={handleConfirmCustom}
              className="btn-primary flex h-11 w-full items-center justify-center rounded-[10px] px-4 text-[14px] font-semibold disabled:opacity-45"
            >
              {tab === 'duration'
                ? durationValid
                  ? `Включить таймер · ${formatDurationSummary(hours, minutes)}`
                  : 'Выберите время'
                : `Включить ${clockPreview.isTomorrow ? 'завтра ' : ''}в ${clockPreview.clockLabel}`}
            </button>
          </section>
        </div>
      )}
    </ModalDialog>
  );
});
