import { MoonStar, Sunrise, Sunset, X } from 'lucide-react';
import { memo } from 'react';
import type { CircadianKind } from '../ble/types';
import { SCENE_PRESETS, type SceneId, type ScenePreset } from '../data/scenes';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import { formatCountdownClock } from '../utils/timerMath';

export interface ActiveCircadianView {
  kind: CircadianKind;
  durationMin: number;
  remainingSec: number;
  progress01: number;
}

interface ScenesPanelProps {
  activeSceneId: SceneId | null;
  nightlightFadeActive: boolean;
  circadian: ActiveCircadianView | null;
  onSelectScene: (scene: ScenePreset) => void;
  onToggleNightlightFade: () => void;
  onStartCircadian: (kind: CircadianKind, durationMin: number) => void;
  onStopCircadian: () => void;
}

/**
 * Контекстная панель «Сцены» (v1.2.0):
 * — 4 атмосферные сцены в 1 тап (Кино, Фокус, Закат, Ночник);
 * — Циркадные программы «Засыпание» (закат до 1% и выкл) и «Рассвет» (мягкий подъём до 4300K).
 */
export const ScenesPanel = memo(function ScenesPanel({
  activeSceneId,
  nightlightFadeActive,
  circadian,
  onSelectScene,
  onToggleNightlightFade,
  onStartCircadian,
  onStopCircadian,
}: ScenesPanelProps) {
  return (
    <section
      data-testid="scenes-panel"
      aria-label="Сцены атмосферы и циркадный свет"
      className="space-y-2.5"
    >
      <div className="grid grid-cols-2 gap-2">
        {SCENE_PRESETS.map((scene) => {
          const active = activeSceneId === scene.id && circadian === null;
          return (
            <button
              key={scene.id}
              type="button"
              data-testid={`scene-${scene.id}`}
              aria-pressed={active}
              onClick={() => onSelectScene(scene)}
              className={`pressable flex items-center justify-between gap-2.5 rounded-[18px] px-3.5 py-2.5 text-left ${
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

      {/* Циркадные программы: Засыпание и Рассвет */}
      {circadian ? (
        <div
          data-testid="circadian-active-card"
          className="animate-reveal space-y-2 rounded-[18px] bg-accent-soft p-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {circadian.kind === 'sleep' ? (
                <Sunset className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              ) : (
                <Sunrise className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              )}
              <span className="truncate text-[14px] font-semibold text-ink">
                {circadian.kind === 'sleep' ? 'Засыпание' : 'Мягкий рассвет'}
              </span>
              <span className="tabular-nums shrink-0 text-[13px] font-semibold text-accent-bright">
                {formatCountdownClock(circadian.remainingSec)}
              </span>
            </div>
            <button
              type="button"
              data-testid="circadian-stop-button"
              onClick={onStopCircadian}
              aria-label="Остановить циркадную сцену"
              className="pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface text-ink-muted"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas/45">
            <div
              className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-300 ease-[var(--ease-out)]"
              style={{ transform: `scaleX(${Math.max(0.03, circadian.progress01).toFixed(3)})` }}
            />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="circadian-sleep-button"
            onClick={() => onStartCircadian('sleep', 20)}
            className="pressable flex items-center justify-between gap-2 rounded-[18px] bg-surface px-3.5 py-2.5 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Sunset className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              <span className="truncate text-[13.5px] font-semibold text-ink">Засыпание</span>
            </div>
            <span className="tabular-nums shrink-0 text-[13px] text-ink-muted">20 м</span>
          </button>

          <button
            type="button"
            data-testid="circadian-sunrise-button"
            onClick={() => onStartCircadian('sunrise', 20)}
            className="pressable flex items-center justify-between gap-2 rounded-[18px] bg-surface px-3.5 py-2.5 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Sunrise className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              <span className="truncate text-[13.5px] font-semibold text-ink">Рассвет</span>
            </div>
            <span className="tabular-nums shrink-0 text-[13px] text-ink-muted">20 м</span>
          </button>
        </div>
      )}

      {!circadian && (activeSceneId === 'nightlight' || nightlightFadeActive) ? (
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
