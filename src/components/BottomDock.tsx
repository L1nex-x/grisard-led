import { memo } from 'react';

export type DockTab = 'light' | 'scenes' | 'dynamic' | 'music';

const DOCK_ITEMS: readonly { id: DockTab; label: string }[] = [
  { id: 'light', label: 'Свет' },
  { id: 'scenes', label: 'Сцены' },
  { id: 'dynamic', label: 'Динамика' },
  { id: 'music', label: 'Музыка' },
] as const;

interface BottomDockProps {
  activeTab: DockTab;
  onChangeTab: (tab: DockTab) => void;
}

/**
 * Единый невесомый нижний переключатель режимов: Свет · Сцены · Динамика · Музыка.
 * Разделение исключительно мягким тоном без 1px рамок и без лишнего хрома.
 */
export const BottomDock = memo(function BottomDock({ activeTab, onChangeTab }: BottomDockProps) {
  return (
    <nav aria-label="Разделы управления" className="w-full shrink-0 pt-1">
      <fieldset
        data-testid="bottom-dock"
        className="m-0 grid grid-cols-4 gap-1 rounded-[20px] border-0 bg-surface p-1"
      >
        <legend className="sr-only">Режим управления лентой</legend>
        {DOCK_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <label
              key={item.id}
              data-testid={`dock-${item.id}`}
              className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-[16px] text-[13.5px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                active ? 'bg-surface-2 font-semibold text-ink' : 'font-medium text-ink-muted'
              }`}
            >
              <input
                type="radio"
                name="bottom-dock-tab"
                value={item.id}
                checked={active}
                onChange={() => onChangeTab(item.id)}
                className="sr-only"
              />
              <span>{item.label}</span>
            </label>
          );
        })}
      </fieldset>
    </nav>
  );
});
