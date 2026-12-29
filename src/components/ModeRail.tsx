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
 * Архитектурная типографическая шина режимов v1.3.0 (замена банального нижнего таббара-капсулы):
 * — Располагается прямо под диском и фейдером, разделена 1px hairline-линиями;
 * — Активный режим отмечается контрастом и тонкой 2px акцентной полосой-индексом по нижней грани.
 */
export const ModeRail = memo(function ModeRail({ activeTab, onChangeTab }: ModeRailProps) {
  return (
    <nav aria-label="Разделы управления" className="w-full shrink-0 border-y border-line px-5">
      <div
        role="tablist"
        aria-label="Режим управления лентой"
        data-testid="bottom-dock"
        className="grid grid-cols-4"
      >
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
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] bg-accent transition-opacity duration-150"
                style={{ opacity: active ? 1 : 0 }}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
});
