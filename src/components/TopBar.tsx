import { ChevronDown, Moon, Power, Sun, Timer } from 'lucide-react';
import { memo } from 'react';
import type { BleStateSnapshot } from '../ble/types';
import type { AppTheme } from '../storage/storage';

interface TopBarProps {
  ble: BleStateSnapshot;
  power: boolean;
  theme: AppTheme;
  timerRemainingSec: number | null;
  hasUpdateAvailable?: boolean;
  onOpenDeviceSheet: () => void;
  onOpenTimerSheet: () => void;
  onToggleTheme: () => void;
  onTogglePower: () => void;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export const TopBar = memo(function TopBar({
  ble,
  power,
  theme,
  timerRemainingSec,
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

  return (
    <header className="safe-top-header flex w-full shrink-0 items-center justify-between gap-2.5 px-4 pb-2">
      {/* Капсула подключения и калибровки */}
      <button
        type="button"
        data-testid="connection-capsule"
        onClick={onOpenDeviceSheet}
        aria-label={
          hasUpdateAvailable
            ? 'Устройство, калибровка Bluetooth и доступное обновление'
            : 'Устройство и калибровка Bluetooth'
        }
        className="pressable surface-pill flex h-10 min-w-0 max-w-[214px] items-center gap-2 rounded-full px-3 text-left"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate text-[13.5px] font-semibold text-ink">{statusText}</span>
        {hasUpdateAvailable ? (
          <span
            data-testid="update-dot"
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full bg-accent-bright"
          />
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
      </button>

      {/* Справа: Таймер, Тема и главная тактильная кнопка Питания */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid="timer-button"
          onClick={onOpenTimerSheet}
          aria-label={
            hasTimer
              ? `Таймер выключения: осталось ${formatCountdown(timerRemainingSec)}`
              : 'Таймер выключения'
          }
          className={`pressable flex h-10 items-center justify-center gap-1.5 rounded-full ${
            hasTimer
              ? 'border border-accent/50 bg-accent-soft px-3 text-accent-bright'
              : 'surface-pill w-10 text-ink-muted'
          }`}
        >
          <Timer className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          {hasTimer ? (
            <span
              data-testid="timer-badge"
              className="tabular-nums text-[13px] font-semibold leading-none"
            >
              {formatCountdown(timerRemainingSec)}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          data-testid="theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
          className="pressable surface-pill flex h-10 w-10 items-center justify-center rounded-full text-ink-muted"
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
          className="power-key flex h-10 min-w-[54px] items-center justify-center rounded-full px-4"
        >
          <Power className="h-[19px] w-[19px] stroke-[2.35]" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});
