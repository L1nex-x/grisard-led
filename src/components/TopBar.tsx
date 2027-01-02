import { ArrowUpCircle, ChevronDown, Eclipse, Moon, Sun, Timer } from 'lucide-react';
import { memo } from 'react';
import type { BleStateSnapshot } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { formatTimerHeaderBadge, type TimerMode } from '../utils/timerMath';

interface TopBarProps {
  ble: BleStateSnapshot;
  theme: AppTheme;
  oledNightMode: boolean;
  customStripName?: string;
  timerRemainingSec: number | null;
  timerMode: TimerMode | null;
  timerClockLabel: string | null;
  nextScheduleBadge?: string | null;
  musicBackgroundBadge?: boolean;
  updateVersion: string | null;
  onOpenDeviceSheet: () => void;
  onOpenUpdateSheet: () => void;
  onOpenTimerSheet: () => void;
  onToggleOledNight: () => void;
  onToggleTheme: () => void;
}

/**
 * Воздушная шапка «Ореол» v1.8.0 (bleed поверх живого светового купола):
 * — Слева: точка связи + «Ореол» (или имя подключённого BLE-контроллера);
 * — Справа: круглые тактильные кнопки OTA, OLED, Таймер/Расписание и Тема.
 */
export const TopBar = memo(function TopBar({
  ble,
  theme,
  oledNightMode,
  customStripName = '',
  timerRemainingSec,
  timerMode,
  timerClockLabel,
  nextScheduleBadge = null,
  musicBackgroundBadge = false,
  updateVersion,
  onOpenDeviceSheet,
  onOpenUpdateSheet,
  onOpenTimerSheet,
  onToggleOledNight,
  onToggleTheme,
}: TopBarProps) {
  const dotClass =
    ble.status === 'connected'
      ? 'bg-sage'
      : ble.status === 'demo'
        ? 'bg-accent'
        : ble.status === 'scanning' || ble.status === 'connecting' || ble.status === 'reconnecting'
          ? 'bg-accent status-pulse'
          : 'bg-ink-subtle';

  const trimmedName = customStripName.trim();
  const titleText =
    ble.status === 'reconnecting'
      ? 'Возврат…'
      : ble.status === 'scanning'
        ? 'Поиск…'
        : ble.status === 'connecting'
          ? 'Связь…'
          : trimmedName
            ? trimmedName
            : ble.status === 'connected'
              ? (ble.device?.name ?? 'Ореол')
              : 'Ореол';

  const hasTimer = timerRemainingSec !== null && timerRemainingSec > 0;
  const timerLabel = hasTimer
    ? formatTimerHeaderBadge(timerRemainingSec, timerMode ?? 'duration', timerClockLabel)
    : nextScheduleBadge;

  return (
    <header className="safe-top-header flex w-full shrink-0 items-center justify-between gap-2 px-5 pb-1">
      <button
        type="button"
        data-testid="connection-capsule"
        onClick={onOpenDeviceSheet}
        aria-label={
          musicBackgroundBadge
            ? 'Ореол: подключение ленты и настройки (музыкальный режим активен)'
            : 'Ореол: подключение ленты и настройки'
        }
        className="pressable flex h-10 min-w-0 max-w-[196px] cursor-pointer items-center gap-2 rounded-full border border-line bg-surface pl-3 pr-2.5 text-left"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate text-[14px] font-medium tracking-[-0.01em] text-ink">
          {titleText}
        </span>
        {musicBackgroundBadge ? (
          <span
            data-testid="music-live-pill"
            aria-hidden="true"
            className="status-pulse h-1.5 w-1.5 shrink-0 rounded-full bg-accent-bright"
          />
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        {updateVersion ? (
          <button
            type="button"
            data-testid="header-update-button"
            onClick={onOpenUpdateSheet}
            aria-label={`Доступно обновление v${updateVersion}`}
            title={`Доступно обновление v${updateVersion}`}
            className="pressable flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-accent/40 bg-accent-soft text-accent-bright"
          >
            <ArrowUpCircle className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          data-testid="oled-toggle"
          aria-pressed={oledNightMode}
          onClick={onToggleOledNight}
          aria-label={oledNightMode ? 'Выйти из ночного OLED-пульта' : 'Включить ночной OLED-пульт'}
          title="Ночной OLED-пульт"
          className={`pressable flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border ${
            oledNightMode
              ? 'border-accent/45 bg-accent-soft text-accent-bright'
              : 'border-line bg-surface text-ink-muted'
          }`}
        >
          <Eclipse className="h-[17px] w-[17px]" aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="timer-button"
          onClick={onOpenTimerSheet}
          aria-label={
            timerLabel ? `Таймер и расписание: ${timerLabel}` : 'Таймер выключения и расписание'
          }
          className={`pressable flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full border ${
            timerLabel
              ? 'border-accent/45 bg-accent-soft px-3 text-accent-bright'
              : 'w-10 border-line bg-surface text-ink-muted'
          }`}
        >
          <Timer className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
          {timerLabel ? (
            <span
              data-testid="timer-badge"
              className="tabular-nums text-[12.5px] font-medium leading-none"
            >
              {timerLabel}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          data-testid="theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
          className="pressable flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink-muted"
        >
          {theme === 'dark' || oledNightMode ? (
            <Sun className="h-[17px] w-[17px]" aria-hidden="true" />
          ) : (
            <Moon className="h-[17px] w-[17px]" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
});
