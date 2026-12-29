import { memo } from 'react';
import { SCENE_PRESETS, type SceneId, type ScenePreset } from '../data/scenes';

interface SceneStripProps {
  activeSceneId: SceneId | null;
  onSelectScene: (scene: ScenePreset) => void;
}

/**
 * Монолитная 4-секционная линейка быстрых сцен (Кино, Фокус, Закат, Ночник).
 * Без разрозненных пилюль — цельный аппаратный переключатель с hairline-разделителями.
 */
export const SceneStrip = memo(function SceneStrip({
  activeSceneId,
  onSelectScene,
}: SceneStripProps) {
  return (
    <section aria-label="Сцены атмосферы" className="w-full">
      <div
        data-testid="scene-strip"
        className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-deck"
      >
        {SCENE_PRESETS.map((scene) => {
          const active = activeSceneId === scene.id;
          return (
            <button
              key={scene.id}
              type="button"
              data-testid={`scene-${scene.id}`}
              aria-pressed={active}
              title={scene.description}
              onClick={() => onSelectScene(scene)}
              className={`pressable flex h-[34px] items-center justify-center gap-1.5 px-1.5 text-[13px] font-medium ${
                active ? 'bg-accent-soft font-semibold text-accent-bright' : 'text-ink-muted'
              }`}
            >
              <span
                aria-hidden="true"
                className="h-[6px] w-[6px] shrink-0 rounded-[2px] border border-black/20"
                style={{ backgroundColor: scene.hex }}
              />
              <span className="truncate">{scene.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
});
