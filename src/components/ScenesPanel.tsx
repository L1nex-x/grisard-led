import { BookmarkPlus, Check, MoonStar, Sunrise, Sunset, X } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import type { CircadianKind } from '../ble/types';
import { SCENE_PRESETS, type SceneId, type ScenePreset } from '../data/scenes';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import type { RoomMoment } from '../storage/storage';
import { rgbToHex } from '../utils/colorMath';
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
  moments: RoomMoment[];
  onSelectScene: (scene: ScenePreset) => void;
  onToggleNightlightFade: () => void;
  onStartCircadian: (kind: CircadianKind, durationMin: number) => void;
  onStopCircadian: () => void;
  onSaveCurrentMoment: (name: string) => void;
  onApplyMoment: (moment: RoomMoment) => void;
  onDeleteMoment: (id: string) => void;
}

const LONG_PRESS_MS = 460;

/**
 * Архитектурная консоль «Сцены и Моменты» v1.6.0:
 * — Единый 2×2 блок 4 атмосферных сцен + циркадная пара Засыпание/Рассвет;
 * — Ниже — компактная строка «Моменты»: сохранение полного состояния комнаты в 1 тап.
 */
export const ScenesPanel = memo(function ScenesPanel({
  activeSceneId,
  nightlightFadeActive,
  circadian,
  moments,
  onSelectScene,
  onToggleNightlightFade,
  onStartCircadian,
  onStopCircadian,
  onSaveCurrentMoment,
  onApplyMoment,
  onDeleteMoment,
}: ScenesPanelProps) {
  const [creatingMoment, setCreatingMoment] = useState(false);
  const [momentName, setMomentName] = useState('');
  const longPressRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const handleConfirmMoment = () => {
    const trimmed = momentName.trim();
    onSaveCurrentMoment(trimmed || `Момент ${moments.length + 1}`);
    setMomentName('');
    setCreatingMoment(false);
  };

  return (
    <section
      data-testid="scenes-panel"
      aria-label="Сцены атмосферы, циркадный свет и Моменты"
      className="flex w-full flex-col gap-2.5"
      style={{ contain: 'layout style' }}
    >
      {/* 1. 4 атмосферных сцены в мягкой сетке 2×2 «Ореол» */}
      <div className="grid grid-cols-2 gap-1.5">
        {SCENE_PRESETS.map((scene) => {
          const active = activeSceneId === scene.id && circadian === null;
          return (
            <button
              key={scene.id}
              type="button"
              data-testid={`scene-${scene.id}`}
              aria-pressed={active}
              onClick={() => onSelectScene(scene)}
              className={`pressable flex h-[44px] cursor-pointer items-center justify-between gap-2 rounded-[14px] border px-3.5 text-left ${
                active
                  ? 'border-accent/50 bg-accent-soft text-accent-bright'
                  : 'border-line bg-surface text-ink'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/15"
                  style={{ backgroundColor: scene.hex }}
                />
                <span className="truncate text-[14px] font-medium">{scene.label}</span>
              </div>
              <span
                className={`font-display tabular-nums shrink-0 text-[12.5px] font-normal ${
                  active ? 'text-accent-bright' : 'text-ink-muted'
                }`}
              >
                {scene.brightness}%
              </span>
            </button>
          );
        })}
      </div>

      {/* 2. Циркадные программы: Засыпание и Рассвет */}
      {circadian ? (
        <div
          data-testid="circadian-active-card"
          className="space-y-2 rounded-[12px] border border-accent/40 bg-accent-soft p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {circadian.kind === 'sleep' ? (
                <Sunset className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              ) : (
                <Sunrise className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              )}
              <span className="truncate text-[14px] font-medium text-ink">
                {circadian.kind === 'sleep' ? 'Засыпание' : 'Мягкий рассвет'}
              </span>
              <span className="font-display tabular-nums shrink-0 text-[13.5px] font-medium text-accent-bright">
                {formatCountdownClock(circadian.remainingSec)}
              </span>
            </div>
            <button
              type="button"
              data-testid="circadian-stop-button"
              onClick={onStopCircadian}
              aria-label="Остановить циркадную сцену"
              className="pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink-muted"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-[4px] bg-canvas/45">
            <div
              className="h-full w-full origin-left bg-accent transition-transform duration-300 ease-[var(--ease-spring)]"
              style={{ transform: `scaleX(${Math.max(0.03, circadian.progress01).toFixed(3)})` }}
            />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="circadian-sleep-button"
            onClick={() => onStartCircadian('sleep', 20)}
            className="pressable flex h-[40px] cursor-pointer items-center justify-between gap-2 rounded-full border border-line bg-surface px-3.5 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Sunset className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              <span className="truncate text-[13px] font-medium text-ink">Засыпание</span>
            </div>
            <span className="tabular-nums shrink-0 text-[12px] text-ink-muted">20 м</span>
          </button>

          <button
            type="button"
            data-testid="circadian-sunrise-button"
            onClick={() => onStartCircadian('sunrise', 20)}
            className="pressable flex h-[40px] cursor-pointer items-center justify-between gap-2 rounded-full border border-line bg-surface px-3.5 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Sunrise className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
              <span className="truncate text-[13px] font-medium text-ink">Рассвет</span>
            </div>
            <span className="tabular-nums shrink-0 text-[12px] text-ink-muted">20 м</span>
          </button>
        </div>
      )}

      {/* 3. Моменты: сохранение и вызов полного состояния комнаты в 1 тап */}
      <div data-testid="moments-rail" className="flex items-center gap-1.5">
        {creatingMoment ? (
          <div className="pop-enter flex flex-1 items-center gap-1.5">
            <input
              type="text"
              data-testid="moment-name-input"
              maxLength={24}
              placeholder="Название момента…"
              value={momentName}
              onChange={(e) => setMomentName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmMoment();
                if (e.key === 'Escape') setCreatingMoment(false);
              }}
              className="h-8 min-w-0 flex-1 rounded-[8px] border border-accent/55 bg-surface px-2.5 text-[13px] text-ink placeholder:text-ink-subtle outline-none"
            />
            <button
              type="button"
              data-testid="moment-save-confirm"
              aria-label="Сохранить момент"
              onClick={handleConfirmMoment}
              className="btn-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px]"
            >
              <Check className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Отмена"
              onClick={() => setCreatingMoment(false)}
              className="pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-line bg-surface text-ink-muted"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="flex w-full items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              data-testid="moment-add-button"
              onClick={() => setCreatingMoment(true)}
              className="pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink"
            >
              <BookmarkPlus className="h-3.5 w-3.5 text-accent-bright" aria-hidden="true" />
              <span>Сохранить момент</span>
            </button>

            {moments.map((moment) => {
              const dotHex =
                moment.mode === 'custom-dynamic' && moment.dynamicColors?.length
                  ? moment.dynamicColors[0]
                  : rgbToHex(moment.color);
              return (
                <button
                  key={moment.id}
                  type="button"
                  data-testid={`moment-item-${moment.id}`}
                  title="Тап — применить, удержание — удалить"
                  onContextMenu={(e) => e.preventDefault()}
                  onPointerDown={() => {
                    longPressedRef.current = false;
                    clearLongPress();
                    longPressRef.current = window.setTimeout(() => {
                      longPressedRef.current = true;
                      longPressRef.current = null;
                      onDeleteMoment(moment.id);
                    }, LONG_PRESS_MS);
                  }}
                  onPointerUp={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onPointerLeave={clearLongPress}
                  onClick={() => {
                    if (longPressedRef.current) {
                      longPressedRef.current = false;
                      return;
                    }
                    onApplyMoment(moment);
                  }}
                  className="pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12.5px] font-medium text-ink"
                >
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/20"
                    style={{ backgroundColor: dotHex }}
                  />
                  <span>{moment.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {!circadian && (activeSceneId === 'nightlight' || nightlightFadeActive) ? (
        <div
          data-testid="nightlight-fade-bar"
          className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface/70 px-3.5 py-2"
        >
          <div className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink">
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
