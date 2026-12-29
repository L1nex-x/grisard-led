import { MoonStar } from 'lucide-react';
import { memo } from 'react';
import { SCENE_PRESETS, type SceneId, type ScenePreset } from '../data/scenes';
import { ToggleSwitch } from '../design-system/ToggleSwitch';

interface ScenesPanelProps {
  activeSceneId: SceneId | null;
  nightlightFadeActive: boolean;
  onSelectScene: (scene: ScenePreset) => void;
  onToggleNightlightFade: () => void;
}

/**
 * Контекстная панель «Сцены» — 4 тактильные тональные плитки без рамок-клеток.
 */
export const ScenesPanel = memo(function ScenesPanel({
  activeSceneId,
  nightlightFadeActive,
  onSelectScene,
  onToggleNightlightFade,
}: ScenesPanelProps) {
  return (
    <section
      data-testid="scenes-panel"
      aria-label="Сцены атмосферы"
      className="animate-reveal space-y-2.5"
    >
      <div className="grid grid-cols-2 gap-2">
        {SCENE_PRESETS.map((scene) => {
          const active = activeSceneId === scene.id;
          return (
            <button
              key={scene.id}
              type="button"
              data-testid={`scene-${scene.id}`}
              aria-pressed={active}
              onClick={() => onSelectScene(scene)}
              className={`pressable flex items-center justify-between gap-2.5 rounded-[18px] px-3.5 py-3 text-left ${
                active ? 'bg-accent-soft text-accent-bright' : 'bg-surface text-ink'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 rounded-full"
                  style={{ backgroundColor: scene.hex }}
                />
                <span className="truncate text-[14px] font-semibold">{scene.label}</span>
              </div>
              <span
                className={`tabular-nums shrink-0 text-[13px] font-medium ${
                  active ? 'text-accent-bright' : 'text-ink-muted'
                }`}
              >
                {scene.brightness}%
              </span>
            </button>
          );
        })}
      </div>

      {activeSceneId === 'nightlight' || nightlightFadeActive ? (
        <div
          data-testid="nightlight-fade-bar"
          className="animate-reveal flex items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-medium text-ink">
            <MoonStar className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
            <span className="truncate">Плавное затухание (15 мин)</span>
          </div>
          <ToggleSwitch
            checked={nightlightFadeActive}
            onChange={onToggleNightlightFade}
            label="Плавное затухание ночника за 15 минут"
          />
        </div>
      ) : null}
    </section>
  );
});
