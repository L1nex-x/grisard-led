import { ArrowUpCircle, ChevronDown, Eclipse, Moon, Sun, Timer } from 'lucide-react';
import { memo } from 'react';
import type { BleStateSnapshot } from '../ble/types';
import type { AppTheme } from '../storage/storage';
import { formatTimerHeaderBadge, type TimerMode } from '../utils/timerMath';

interface TopBarProps {
  ble: BleStateSnapshot;
  theme: AppTheme;
  oledNightMode: boolean;
  timerRemainingSec: number | null;
  timerMode: TimerMode | null;
  timerClockLabel: string | null;
  updateVersion: string | null;
  onOpenDeviceSheet: () => void;
  onOpenUpdateSheet: () => void;
  onOpenTimerSheet: () => void;
  onToggleOledNight: () => void;
  onToggleTheme: () => void;
}

/**
 * Верхняя утилитарная шина v1.3.0 («Monolith Dial»):
 * — Без кнопки питания (она вынесена вниз под большой палец как аппаратная клавиша);
 * — Без серых круглых контейнеров-шайб вокруг каждой иконки: чистая графика на едином холсте + 1px hairline снизу.
 */
export const TopBar = memo(function TopBar({
  ble,
  theme,
  oledNightMode,
  timerRemainingSec,
  timerMode,
  timerClockLabel,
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

  const titleText =
    ble.status === 'connected'
      ? (ble.device?.name ?? 'Лента')
      : ble.status === 'reconnecting'
        ? 'Возврат…'
        : ble.status === 'scanning'
          ? 'Поиск…'
          : ble.status === 'connecting'
            ? 'Связь…'
            : 'Лента';

  const hasTimer = timerRemainingSec !== null && timerRemainingSec > 0;
  const timerLabel = hasTimer
    ? formatTimerHeaderBadge(timerRemainingSec, timerMode ?? 'duration', timerClockLabel)
    : null;

  return (
    <header className="safe-top-header flex w-full shrink-0 items-center justify-between gap-2 border-b border-line px-5 pb-2">
      {/* Слева: живой статус-диод и имя контроллера */}
      <button
        type="button"
        data-testid="connection-capsule"
        onClick={onOpenDeviceSheet}
        aria-label="Подключение ленты и настройки"
        className="pressable -ml-1 flex h-8 min-w-0 max-w-[180px] items-center gap-2 rounded-[8px] px-1 text-left"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate text-[14.5px] font-medium tracking-[-0.01em] text-ink">
          {titleText}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
      </button>

      {/* Справа: чистая графика утилит (OTA, Ночной OLED, Таймер, Тема) */}
      <div className="flex shrink-0 items-center gap-1">
        {updateVersion ? (
          <button
            type="button"
            data-testid="header-update-button"
            onClick={onOpenUpdateSheet}
            aria-label={`Доступно обновление v${updateVersion}`}
            title={`Доступно обновление v${updateVersion}`}
            className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] bg-accent-soft text-accent-bright"
          >
            <ArrowUpCircle className="h-[17px] w-[17px]" aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          data-testid="oled-toggle"
          aria-pressed={oledNightMode}
          onClick={onToggleOledNight}
          aria-label={oledNightMode ? 'Выйти из ночного OLED-пульта' : 'Включить ночной OLED-пульт'}
          title="Ночной OLED-пульт"
          className={`pressable flex h-8 w-8 items-center justify-center rounded-[8px] ${
            oledNightMode ? 'bg-accent-soft text-accent-bright' : 'text-ink-muted'
          }`}
        >
          <Eclipse className="h-[17px] w-[17px]" aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="timer-button"
          onClick={onOpenTimerSheet}
          aria-label={timerLabel ? `Таймер выключения: ${timerLabel}` : 'Таймер выключения'}
          className={`pressable flex h-8 items-center justify-center gap-1.5 rounded-[8px] ${
            hasTimer ? 'bg-accent-soft px-2.5 text-accent-bright' : 'w-8 text-ink-muted'
          }`}
        >
          <Timer className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
          {timerLabel ? (
            <span
              data-testid="timer-badge"
              className="tabular-nums text-[13px] font-medium leading-none"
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
          className="pressable flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-muted"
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
