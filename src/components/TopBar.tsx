import { ArrowUpCircle, ChevronDown, Moon, Power, Sun, Timer } from 'lucide-react';
import { memo } from 'react';
import type { BleStateSnapshot } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { formatTimerHeaderBadge, type TimerMode } from '../utils/timerMath';

interface TopBarProps {
  ble: BleStateSnapshot;
  power: boolean;
  theme: AppTheme;
  timerRemainingSec: number | null;
  timerMode: TimerMode | null;
  timerClockLabel: string | null;
  updateVersion: string | null;
  onOpenDeviceSheet: () => void;
  onOpenUpdateSheet: () => void;
  onOpenTimerSheet: () => void;
  onToggleTheme: () => void;
  onTogglePower: () => void;
}

export const TopBar = memo(function TopBar({
  ble,
  power,
  theme,
  timerRemainingSec,
  timerMode,
  timerClockLabel,
  updateVersion,
  onOpenDeviceSheet,
  onOpenUpdateSheet,
  onOpenTimerSheet,
  onToggleTheme,
  onTogglePower,
}: TopBarProps) {
  const dotClass =
    ble.status === 'connected'
      ? 'bg-sage'
      : ble.status === 'demo'
        ? 'bg-accent'
        : ble.status === 'scanning' || ble.status === 'connecting'
          ? 'bg-accent status-pulse'
          : 'bg-ink-subtle';

  // Спокойное человеческое название без технического мусора (протокол и ID живут в шторке настроек)
  const titleText =
    ble.status === 'connected'
      ? (ble.device?.name ?? 'Лента')
      : ble.status === 'scanning'
        ? 'Поиск…'
        : ble.status === 'connecting'
          ? 'Подключение…'
          : 'Лента';

  const hasTimer = timerRemainingSec !== null && timerRemainingSec > 0;
  const timerLabel = hasTimer
    ? formatTimerHeaderBadge(timerRemainingSec, timerMode ?? 'duration', timerClockLabel)
    : null;

  return (
    <header className="safe-top-header flex w-full shrink-0 items-center justify-between gap-2 px-5 pb-2">
      {/* Левая спокойная кнопка подключения и настроек (0 рамок) */}
      <button
        type="button"
        data-testid="connection-capsule"
        onClick={onOpenDeviceSheet}
        aria-label="Подключение ленты и настройки"
        className="pressable -ml-1.5 flex h-10 min-w-0 max-w-[180px] items-center gap-2 rounded-full px-2 text-left"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate text-[17px] font-semibold tracking-[-0.02em] text-ink">
          {titleText}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
      </button>

      {/* Правая группа: OTA-индикатор (если есть), Таймер, Тема и выразительная кнопка Питания */}
      <div className="flex shrink-0 items-center gap-2">
        {updateVersion ? (
          <button
            type="button"
            data-testid="header-update-button"
            onClick={onOpenUpdateSheet}
            aria-label={`Доступно обновление v${updateVersion}`}
            title={`Доступно обновление v${updateVersion}`}
            className="pressable flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent-bright"
          >
            <ArrowUpCircle className="h-[19px] w-[19px]" aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          data-testid="timer-button"
          onClick={onOpenTimerSheet}
          aria-label={timerLabel ? `Таймер выключения: ${timerLabel}` : 'Таймер выключения'}
          className={`pressable flex h-10 items-center justify-center gap-1.5 rounded-full ${
            hasTimer ? 'bg-accent-soft px-3 text-accent-bright' : 'w-10 bg-surface text-ink-muted'
          }`}
        >
          <Timer className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          {timerLabel ? (
            <span
              data-testid="timer-badge"
              className="font-mono-timer text-[13px] font-medium leading-none"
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
          className="pressable flex h-10 w-10 items-center justify-center rounded-full bg-surface text-ink-muted"
        >
          {theme === 'dark' ? (
            <Sun className="h-[18px] w-[18px]" aria-hidden="true" />
          ) : (
            <Moon className="h-[18px] w-[18px]" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          data-testid="power-button"
          data-on={power ? 'true' : 'false'}
          aria-pressed={power}
          aria-label={power ? 'Выключить ленту' : 'Включить ленту'}
          onClick={onTogglePower}
          className="power-pill flex h-10 w-12 items-center justify-center rounded-full"
        >
          <Power className="h-[18px] w-[18px] stroke-[2.3]" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});
