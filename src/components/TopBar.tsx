import { ChevronDown, Moon, Power, Sun, Timer } from 'lucide-react';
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
  hasUpdateAvailable?: boolean;
  onOpenDeviceSheet: () => void;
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
  hasUpdateAvailable = false,
  onOpenDeviceSheet,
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

  const statusText =
    ble.status === 'connected'
      ? (ble.device?.name ?? 'Лента')
      : ble.status === 'demo'
        ? `Демо · ${ble.device?.name ?? 'BLEDOM'}`
        : ble.status === 'scanning'
          ? 'Поиск…'
          : ble.status === 'connecting'
            ? 'Подключение…'
            : 'Подключить';

  const hasTimer = timerRemainingSec !== null && timerRemainingSec > 0;
  const timerLabel = hasTimer
    ? formatTimerHeaderBadge(timerRemainingSec, timerMode ?? 'duration', timerClockLabel)
    : null;

  return (
    <header className="safe-top-header flex w-full shrink-0 items-center justify-between gap-2 px-4 pb-2">
      {/* Углублённый аппаратный дисплей подключения и калибровки */}
      <button
        type="button"
        data-testid="connection-capsule"
        onClick={onOpenDeviceSheet}
        aria-label={
          hasUpdateAvailable
            ? 'Устройство, калибровка Bluetooth и доступное обновление'
            : 'Устройство и калибровка Bluetooth'
        }
        className="pressable recessed-well flex h-9 min-w-0 flex-1 max-w-[206px] items-center gap-2 rounded-[9px] px-2.5 text-left"
      >
        <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate text-[13px] font-medium text-ink">{statusText}</span>
        {hasUpdateAvailable ? (
          <span
            data-testid="update-dot"
            aria-hidden="true"
            className="h-[6px] w-[6px] shrink-0 rounded-full bg-accent-bright"
          />
        ) : null}
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-subtle" aria-hidden="true" />
      </button>

      {/* Правая группа клавиш: Таймер, Тема и физический тумблер Питания */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="timer-button"
          onClick={onOpenTimerSheet}
          aria-label={timerLabel ? `Таймер выключения: ${timerLabel}` : 'Таймер выключения'}
          className={`pressable flex h-9 items-center justify-center gap-1.5 rounded-[9px] ${
            hasTimer
              ? 'border border-accent/60 bg-accent-soft px-2.5 text-accent-bright'
              : 'hw-key w-9 text-ink-muted'
          }`}
        >
          <Timer className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
          {timerLabel ? (
            <span
              data-testid="timer-badge"
              className="font-mono-tech text-[13px] font-medium leading-none"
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
          className="hw-key flex h-9 w-9 items-center justify-center rounded-[9px] text-ink-muted"
        >
          {theme === 'dark' ? (
            <Sun className="h-[17px] w-[17px]" aria-hidden="true" />
          ) : (
            <Moon className="h-[17px] w-[17px]" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          data-testid="power-button"
          data-on={power ? 'true' : 'false'}
          aria-pressed={power}
          aria-label={power ? 'Выключить ленту' : 'Включить ленту'}
          onClick={onTogglePower}
          className="power-rocker flex h-9 min-w-[52px] items-center justify-center gap-1.5 rounded-[9px] px-3"
        >
          <span
            aria-hidden="true"
            className={`h-[6px] w-[6px] rounded-full ${
              power ? 'bg-accent-on/80' : 'bg-ink-subtle/60'
            }`}
          />
          <Power className="h-[17px] w-[17px] stroke-[2.3]" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});
