import { ArrowUpCircle, Check, RefreshCw, Vibrate, X } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import type {
  AppAccentMode,
  AppThemeId,
  ArcStyle,
  DomeIntensity,
  HapticLevel,
  StartTabPref,
} from '../storage/storage';
import { type AppUpdateInfo, checkForAppUpdate } from '../storage/updater';
import { THEME_PALETTES } from '../utils/colorMath';

const THEME_IDS_ORDER: readonly AppThemeId[] = [
  'obsidian',
  'ceramic',
  'oled',
  'graphite',
  'midnight',
  'warm-silk',
] as const;

const ACCENT_OPTIONS: readonly { id: AppAccentMode; label: string; dot: string }[] = [
  { id: 'live', label: 'Живой', dot: 'var(--accent)' },
  { id: 'amber', label: 'Янтарь', dot: '#F29440' },
  { id: 'ice', label: 'Лёд', dot: '#5CA8FF' },
  { id: 'jade', label: 'Нефрит', dot: '#3AC488' },
  { id: 'rose', label: 'Роза', dot: '#E86C8C' },
  { id: 'mono', label: 'Моно', dot: '#B6B6B2' },
] as const;

const DOME_OPTIONS: readonly { id: DomeIntensity; label: string }[] = [
  { id: 'rich', label: 'Насыщ.' },
  { id: 'subtle', label: 'Мягкий' },
  { id: 'off', label: 'Выкл' },
] as const;

const ARC_OPTIONS: readonly { id: ArcStyle; label: string }[] = [
  { id: 'classic', label: 'Классика' },
  { id: 'slim', label: 'Тонкая' },
  { id: 'bold', label: 'Выразит.' },
] as const;

const START_TAB_OPTIONS: readonly { id: StartTabPref; label: string }[] = [
  { id: 'last', label: 'Последн.' },
  { id: 'light', label: 'Цвет' },
  { id: 'dynamic', label: 'Динам.' },
  { id: 'music', label: 'Музыка' },
  { id: 'scenes', label: 'Сцены' },
] as const;

const HAPTIC_OPTIONS: readonly { id: HapticLevel; label: string }[] = [
  { id: 'off', label: 'Выкл' },
  { id: 'soft', label: 'Мягкая' },
  { id: 'crisp', label: 'Чёткая' },
] as const;

interface DeviceAppearancePaneProps {
  themeId: AppThemeId;
  accentMode: AppAccentMode;
  domeIntensity: DomeIntensity;
  arcStyle: ArcStyle;
  customStripName: string;
  showColorCode: boolean;
  startTab: StartTabPref;
  hapticLevel: HapticLevel;
  runningVersion: string;
  availableUpdate: AppUpdateInfo | null;
  onUpdateFound: (update: AppUpdateInfo, currentVersion: string) => void;
  onSelectThemeId: (id: AppThemeId) => void;
  onSelectAccentMode: (mode: AppAccentMode) => void;
  onSelectDomeIntensity: (intensity: DomeIntensity) => void;
  onSelectArcStyle: (style: ArcStyle) => void;
  onChangeCustomStripName: (name: string) => void;
  onToggleShowColorCode: () => void;
  onSelectStartTab: (tab: StartTabPref) => void;
  onSelectHapticLevel: (level: HapticLevel) => void;
}

/**
 * Изолированная панель «Персонализация и Ореол» (v1.9.0):
 * — Обёрнута в React.memo и не зависит от `view`, поэтому переходы по шторке настроек не вызывают
 *   её перерендера (0.0 мс на повторных визитах);
 * — При самом первом открытии дорисовывается в 3 ультра-лёгких шага (0 Long Tasks даже при 4× CPU).
 */
export const DeviceAppearancePane = memo(function DeviceAppearancePane({
  themeId,
  accentMode,
  domeIntensity,
  arcStyle,
  customStripName,
  showColorCode,
  startTab,
  hapticLevel,
  runningVersion,
  availableUpdate,
  onUpdateFound,
  onSelectThemeId,
  onSelectAccentMode,
  onSelectDomeIntensity,
  onSelectArcStyle,
  onChangeCustomStripName,
  onToggleShowColorCode,
  onSelectStartTab,
  onSelectHapticLevel,
}: DeviceAppearancePaneProps) {
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);

  useEffect(() => {
    if (step >= 3) return;
    const t = window.setTimeout(() => {
      setStep((prev) => (prev >= 3 ? prev : ((prev + 1) as 0 | 1 | 2 | 3)));
    }, 65);
    return () => window.clearTimeout(t);
  }, [step]);

  const handleCheckUpdates = async () => {
    if (availableUpdate) {
      onUpdateFound(availableUpdate, runningVersion);
      return;
    }
    setCheckingUpdate(true);
    setUpdateNote(null);
    const res = await checkForAppUpdate(true);
    setCheckingUpdate(false);
    if (res.update) {
      onUpdateFound(res.update, res.currentVersion);
    } else if (res.error) {
      setUpdateNote(res.error);
    } else {
      setUpdateNote(`Установлена актуальная версия v${res.currentVersion}`);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Шаг 0: 6 авторских тем оформления */}
      <section className="space-y-2">
        <p className="text-[13.5px] font-medium text-ink">Тема оформления</p>
        <div
          role="tablist"
          aria-label="Тема оформления Ореол"
          data-testid="settings-theme-switch"
          className="grid grid-cols-3 gap-2"
        >
          {THEME_IDS_ORDER.map((id) => {
            const pal = THEME_PALETTES[id];
            const active = themeId === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`settings-theme-${id}`}
                onClick={() => onSelectThemeId(id)}
                className={`pressable flex h-[56px] cursor-pointer flex-col items-start justify-between rounded-[12px] border px-2.5 py-2 text-left ${
                  active ? 'border-accent bg-accent-soft' : 'border-line bg-surface-2'
                }`}
              >
                <span className="flex w-full items-center justify-between">
                  <span
                    aria-hidden="true"
                    className="flex h-4 w-7 items-center justify-end rounded-full border border-white/15 px-1"
                    style={{ backgroundColor: pal.canvas }}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: pal.previewDot }}
                    />
                  </span>
                  {active ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent-bright" aria-hidden="true" />
                  ) : null}
                </span>
                <span
                  className={`w-full truncate text-[12px] leading-tight ${
                    active ? 'font-semibold text-accent-bright' : 'font-medium text-ink'
                  }`}
                >
                  {pal.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Шаг 1: Акцент интерфейса + Световой купол и Дуга яркости */}
      {step >= 1 ? (
        <>
          <section className="space-y-2">
            <p className="text-[13.5px] font-medium text-ink">Акцент интерфейса</p>
            <div
              role="tablist"
              aria-label="Акцент интерфейса"
              data-testid="settings-accent-switch"
              className="grid grid-cols-3 gap-1.5"
            >
              {ACCENT_OPTIONS.map((opt) => {
                const active = accentMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`settings-accent-${opt.id}`}
                    onClick={() => onSelectAccentMode(opt.id)}
                    className={`pressable flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border px-2 text-[12.5px] ${
                      active
                        ? 'border-accent bg-accent-soft font-semibold text-accent-bright'
                        : 'border-line bg-surface-2 font-normal text-ink'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/25"
                      style={{ backgroundColor: opt.dot }}
                    />
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1.5">
              <p className="text-[13px] font-medium text-ink">Световой купол</p>
              <div
                role="tablist"
                aria-label="Световой купол"
                data-testid="settings-dome-switch"
                className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
              >
                {DOME_OPTIONS.map((opt) => {
                  const active = domeIntensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`settings-dome-${opt.id}`}
                      onClick={() => onSelectDomeIntensity(opt.id)}
                      className={`pressable flex h-9 cursor-pointer items-center justify-center text-[11.5px] ${
                        active
                          ? 'bg-accent-soft font-semibold text-accent-bright'
                          : 'font-normal text-ink'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[13px] font-medium text-ink">Дуга яркости</p>
              <div
                role="tablist"
                aria-label="Стиль дуги яркости"
                data-testid="settings-arc-switch"
                className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
              >
                {ARC_OPTIONS.map((opt) => {
                  const active = arcStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`settings-arc-${opt.id}`}
                      onClick={() => onSelectArcStyle(opt.id)}
                      className={`pressable flex h-9 cursor-pointer items-center justify-center text-[11.5px] ${
                        active
                          ? 'bg-accent-soft font-semibold text-accent-bright'
                          : 'font-normal text-ink'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </>
      ) : null}

      {/* Шаг 2: Имя ленты + Показывать HEX и RGB */}
      {step >= 2 ? (
        <section className="space-y-2.5 rounded-[14px] border border-line bg-surface-2 p-3.5">
          <div className="space-y-1.5">
            <label htmlFor="custom-strip-name" className="block text-[13px] font-medium text-ink">
              Имя ленты или комнаты
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="custom-strip-name"
                data-testid="custom-strip-name-input"
                type="text"
                maxLength={28}
                value={customStripName}
                onChange={(e) => onChangeCustomStripName(e.target.value)}
                placeholder="Ореол · например, Спальня"
                className="h-10 min-w-0 flex-1 rounded-[10px] border border-line bg-canvas px-3 text-[13.5px] text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
              />
              {customStripName.trim() ? (
                <button
                  type="button"
                  data-testid="clear-strip-name-button"
                  aria-label="Сбросить имя ленты"
                  onClick={() => onChangeCustomStripName('')}
                  className="pressable flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-line bg-canvas text-ink-muted"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-line pt-2.5">
            <div>
              <p className="text-[13.5px] font-medium text-ink">Показывать HEX и RGB</p>
              <p className="text-[11.5px] text-ink-muted">
                Код оттенка под названием на главном экране
              </p>
            </div>
            <ToggleSwitch
              checked={showColorCode}
              onChange={onToggleShowColorCode}
              label="Показывать HEX и RGB"
            />
          </div>
        </section>
      ) : null}

      {/* Шаг 3: Стартовая вкладка + Тактильный отклик + OTA */}
      {step >= 3 ? (
        <>
          <section className="space-y-1.5">
            <p className="text-[13px] font-medium text-ink">Открывать при запуске</p>
            <div
              role="tablist"
              aria-label="Стартовая вкладка при открытии"
              data-testid="settings-start-tab-switch"
              className="grid grid-cols-5 divide-x divide-line overflow-hidden rounded-[12px] border border-line bg-surface-2"
            >
              {START_TAB_OPTIONS.map((opt) => {
                const active = startTab === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`settings-start-tab-${opt.id}`}
                    onClick={() => onSelectStartTab(opt.id)}
                    className={`pressable flex h-9 cursor-pointer items-center justify-center px-0.5 text-[11px] ${
                      active
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-normal text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Vibrate className="h-3.5 w-3.5 text-accent-bright" aria-hidden="true" />
              <p className="text-[13px] font-medium text-ink">Тактильный отклик</p>
            </div>
            <div
              role="tablist"
              aria-label="Уровень тактильного отклика"
              data-testid="settings-haptic-switch"
              className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[12px] border border-line bg-surface-2"
            >
              {HAPTIC_OPTIONS.map((opt) => {
                const active = hapticLevel === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`settings-haptic-${opt.id}`}
                    onClick={() => onSelectHapticLevel(opt.id)}
                    className={`pressable flex h-9 cursor-pointer items-center justify-center text-[12.5px] ${
                      active
                        ? 'bg-accent-soft font-semibold text-accent-bright'
                        : 'font-normal text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          <section
            data-testid="ota-update-section"
            className="space-y-2.5 rounded-[14px] border border-line bg-surface-2 p-3.5"
          >
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-accent-soft text-accent-bright">
                  <ArrowUpCircle className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[14.5px] font-medium text-ink tabular-nums">
                    {availableUpdate
                      ? `Доступна v${availableUpdate.version}`
                      : `Ореол v${runningVersion}`}
                  </p>
                  <p className="text-[12px] text-ink-muted">Обновление прямо в приложении</p>
                </div>
              </div>
              <button
                type="button"
                data-testid="check-updates-button"
                disabled={checkingUpdate}
                onClick={() => void handleCheckUpdates()}
                className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-semibold disabled:opacity-60 ${
                  availableUpdate ? 'btn-primary' : 'btn-tonal bg-surface'
                }`}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {availableUpdate ? 'Обновить' : 'Проверить'}
              </button>
            </div>

            {updateNote ? (
              <p
                data-testid="update-note"
                className="rounded-[10px] border border-line bg-canvas px-3 py-2 text-[13px] text-ink-muted"
              >
                {updateNote}
              </p>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
});
