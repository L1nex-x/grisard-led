import { memo } from 'react';
import { SCENE_PRESETS, type SceneId, type ScenePreset } from '../data/scenes';

interface SceneStripProps {
  activeSceneId: SceneId | null;
  onSelectScene: (scene: ScenePreset) => void;
}

/**
 * Компактная 1-тап строка сцен атмосферы (Кино, Фокус, Закат, Ночник).
 * Строгий аппаратный сегментированный блок без эмодзи и лишнего хрома.
 */
export const SceneStrip = memo(function SceneStrip({
  activeSceneId,
  onSelectScene,
}: SceneStripProps) {
  return (
    <section aria-label="Сцены атмосферы" className="w-full">
      <div
        data-testid="scene-strip"
        className="grid grid-cols-4 gap-1 rounded-[14px] border border-line bg-surface p-1"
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
              className={`pressable flex h-8 items-center justify-center gap-1.5 rounded-[10px] px-1.5 text-[13px] font-semibold ${
                active ? 'bg-accent-soft text-accent-bright' : 'text-ink-muted'
              }`}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full border border-black/15"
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
