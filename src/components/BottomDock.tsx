import { memo } from 'react';

export type DockTab = 'light' | 'dynamic' | 'music' | 'scenes';

const DOCK_ITEMS: readonly { id: DockTab; label: string }[] = [
  { id: 'light', label: 'Цвет' },
  { id: 'dynamic', label: 'Динамика' },
  { id: 'music', label: 'Музыка' },
  { id: 'scenes', label: 'Сцены' },
] as const;

interface BottomDockProps {
  activeTab: DockTab;
  onChangeTab: (tab: DockTab) => void;
}

/**
 * Единый нижний переключатель разделов: Цвет · Динамика · Музыка · Сцены.
 * Чистый WAI-ARIA tablist (1 click-событие вместо двойного label->radio dispatch).
 */
export const BottomDock = memo(function BottomDock({ activeTab, onChangeTab }: BottomDockProps) {
  return (
    <nav aria-label="Разделы управления" className="w-full shrink-0 pt-0.5">
      <div
        role="tablist"
        aria-label="Режим управления лентой"
        data-testid="bottom-dock"
        className="grid grid-cols-4 gap-1 rounded-[20px] bg-surface p-1"
      >
        {DOCK_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`dock-${item.id}`}
              onClick={() => onChangeTab(item.id)}
              className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-[16px] text-[13.5px] ${
                active ? 'bg-surface-2 font-semibold text-ink' : 'font-medium text-ink-muted'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
});
