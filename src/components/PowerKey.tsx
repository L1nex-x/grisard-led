import { Power } from 'lucide-react';
import { memo } from 'react';
import type { RgbColor, StripMode } from '../ble/types';
import { rgbToHex } from '../utils/colorMath';

interface PowerKeyProps {
  power: boolean;
  color: RgbColor;
  mode: StripMode;
  onTogglePower: () => void;
}

const MODE_STATUS_LABELS: Partial<Record<StripMode, string>> = {
  'custom-dynamic': 'Динамика',
  smooth: 'Плавный',
  pulse: 'Пульсация',
  strobe: 'Строб',
  cozy: 'Уют',
  music: 'Музыка',
  circadian: 'Циркадный',
};

/**
 * Харизматичная нижняя аппаратная клавиша питания v1.3.0 (Braun / B&O Hardware Rocker Key):
 * — Находится прямо под большим пальцем внизу экрана, легко нащупать в темноте;
 * — Физический диод-индикатор слева горит текущим оттенком ленты и гаснет при выключении.
 */
export const PowerKey = memo(function PowerKey({
  power,
  color,
  mode,
  onTogglePower,
}: PowerKeyProps) {
  const modeSuffix = power && mode !== 'static' ? MODE_STATUS_LABELS[mode] : null;
  const statusLine = !power
    ? 'Лента выключена'
    : modeSuffix
      ? `Свет включён · ${modeSuffix}`
      : 'Свет включён';

  return (
    <footer className="safe-bottom-area w-full shrink-0 border-t border-line px-5 pt-2.5">
      <button
        type="button"
        data-testid="power-button"
        data-on={power ? 'true' : 'false'}
        aria-pressed={power}
        aria-label={power ? 'Выключить ленту' : 'Включить ленту'}
        onClick={onTogglePower}
        className="power-rocker flex h-[50px] w-full cursor-pointer items-center justify-between rounded-[12px] border px-3.5 text-left"
      >
        <div className="flex min-w-0 items-center gap-3">
          {/* Физический диод состояния ленты */}
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-line-strong"
            style={{ backgroundColor: power ? rgbToHex(color) : 'var(--bg-surface-2)' }}
          />
          <span className="truncate text-[14px] font-medium text-ink">{statusLine}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="text-[13px] font-medium text-ink-muted">{power ? 'Выкл' : 'Вкл'}</span>
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 items-center justify-center rounded-[8px] ${
              power ? 'bg-accent text-accent-on' : 'bg-surface-2 text-ink-muted'
            }`}
          >
            <Power className="h-[16px] w-[16px] stroke-[2.3]" />
          </span>
        </div>
      </button>
    </footer>
  );
});
