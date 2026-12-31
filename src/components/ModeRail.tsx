import { memo } from 'react';

export type DockTab = 'light' | 'dynamic' | 'music' | 'scenes';

const RAIL_ITEMS: readonly { id: DockTab; label: string }[] = [
  { id: 'light', label: 'Цвет' },
  { id: 'dynamic', label: 'Динамика' },
  { id: 'music', label: 'Музыка' },
  { id: 'scenes', label: 'Сцены' },
] as const;

interface ModeRailProps {
  activeTab: DockTab;
  onChangeTab: (tab: DockTab) => void;
}

/**
 * Плавающий пилюльный док «Ореол» v1.8.0 (внизу экрана, 120 Гц GPU translate3d):
 * — Единая скользящая пилюля на GPU compositor без layout reflow и без blur.
 */
export const ModeRail = memo(function ModeRail({ activeTab, onChangeTab }: ModeRailProps) {
  const activeIndex = Math.max(
    0,
    RAIL_ITEMS.findIndex((item) => item.id === activeTab),
  );

  return (
    <footer className="w-full shrink-0 border-t border-line bg-canvas px-4 pt-2 pb-[max(10px,env(safe-area-inset-bottom))]">
      <nav aria-label="Разделы управления" className="w-full">
        <div
          role="tablist"
          aria-label="Режим управления лентой"
          data-testid="bottom-dock"
          className="relative grid h-[52px] grid-cols-4 rounded-full border border-line-strong bg-surface p-1.5"
        >
          {/* Единая скользящая пилюля на GPU compositor (0 reflow) */}
          <span
            aria-hidden="true"
            data-testid="mode-rail-indicator"
            className="floating-dock-pill pointer-events-none absolute inset-y-1.5 left-1.5 w-[calc((100%-12px)/4)] rounded-full bg-surface-2"
            style={{ transform: `translate3d(${activeIndex * 100}%, 0, 0)` }}
          />

          {RAIL_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`dock-${item.id}`}
                onClick={() => onChangeTab(item.id)}
                className={`pressable relative z-10 flex cursor-pointer items-center justify-center rounded-full text-[13.5px] ${
                  active ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
                }`}
              >
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </footer>
  );
});
