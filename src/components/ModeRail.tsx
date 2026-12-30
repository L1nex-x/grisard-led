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
 * Архитектурная типографическая шина режимов v1.6.0:
 * — Единый плавно скользящий GPU-индикатор (`translate3d` на 120 Гц, 0 layout reflow);
 * — Разделена 1px hairline-линиями, без тяжёлого нижнего таббара.
 */
export const ModeRail = memo(function ModeRail({ activeTab, onChangeTab }: ModeRailProps) {
  const activeIndex = Math.max(
    0,
    RAIL_ITEMS.findIndex((item) => item.id === activeTab),
  );

  return (
    <nav aria-label="Разделы управления" className="w-full shrink-0 border-y border-line px-5">
      <div
        role="tablist"
        aria-label="Режим управления лентой"
        data-testid="bottom-dock"
        className="relative grid grid-cols-4"
      >
        {/* Единый скользящий 2px акцентный индекс на GPU compositor */}
        <span
          aria-hidden="true"
          data-testid="mode-rail-indicator"
          className="mode-rail-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] w-1/4 px-2"
          style={{ transform: `translate3d(${activeIndex * 100}%, 0, 0)` }}
        >
          <span className="block h-full w-full bg-accent" />
        </span>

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
              className={`pressable relative flex h-[42px] cursor-pointer items-center justify-center text-[13.5px] ${
                active ? 'font-semibold text-ink' : 'font-normal text-ink-muted'
              }`}
            >
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
});
