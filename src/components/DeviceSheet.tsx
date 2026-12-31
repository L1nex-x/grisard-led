import {
  ArrowLeft,
  ArrowUpCircle,
  BatteryCharging,
  Bluetooth,
  BluetoothSearching,
  Check,
  ChevronRight,
  Clock,
  Info,
  Layers,
  Palette,
  Radio,
  RefreshCw,
  RotateCcw,
  Signal,
  SlidersHorizontal,
  Sparkles,
  Unplug,
  Vibrate,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { AudioEngineSnapshot } from '../audio/types';
import { CHANNEL_ORDERS } from '../ble/channelOrder';
import {
  CALIBRATION_PROFILES,
  computeEffectiveBlePreview,
  DEFAULT_TURN_ON_FLOOR_B,
  DEFAULT_TURN_ON_FLOOR_G,
  MAX_TURN_ON_FLOOR,
  MIN_TURN_ON_FLOOR,
} from '../ble/ledCalibration';
import { isNativeLedAvailable } from '../ble/nativeLed';
import { buildColorPacket, bytesToHex, PROTOCOL_LIST } from '../ble/protocols';
import type {
  BleDeviceInfo,
  BleStateSnapshot,
  ChannelOrder,
  LedCalibrationConfig,
  LedCalibrationProfile,
  LedRgbBalance,
  ProtocolSelection,
  RgbColor,
  StaticDimmingMode,
  StreamSmoothnessMode,
  TransitionSpeedMode,
} from '../ble/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import type { AppTheme } from '../storage/storage';
import { type AppUpdateInfo, checkForAppUpdate } from '../storage/updater';
import { rgbToHex } from '../utils/colorMath';
import { isNativeAndroid } from '../utils/native';

type SettingsView =
  'root' | 'connection' | 'color' | 'color-advanced' | 'background' | 'appearance';

interface DeviceSheetProps {
  open: boolean;
  onClose: () => void;
  ble: BleStateSnapshot;
  audio: AudioEngineSnapshot;
  theme: AppTheme;
  oledNightMode: boolean;
  currentColor: RgbColor;
  brightness: number;
  channelOrder: ChannelOrder;
  protocolOverride: ProtocolSelection;
  calibration: LedCalibrationConfig;
  transitionSpeed: TransitionSpeedMode;
  streamSmoothness: StreamSmoothnessMode;
  hapticsEnabled: boolean;
  backgroundModeEnabled: boolean;
  ignoringBatteryOpt: boolean | null;
  canScheduleExactAlarms: boolean | null;
  runningVersion: string;
  availableUpdate: AppUpdateInfo | null;
  onUpdateFound: (update: AppUpdateInfo, currentVersion: string) => void;
  onStartScan: () => void;
  onStopScan: () => void;
  onConnectDevice: (device: BleDeviceInfo) => void;
  onConnectWebBluetooth: () => void;
  onEnableDemo: () => void;
  onDisconnect: () => void;
  onChangeChannelOrder: (order: ChannelOrder) => void;
  onChangeProtocol: (protocol: ProtocolSelection) => void;
  onChangeCalibrationProfile: (profile: LedCalibrationProfile) => void;
  onChangeCalibrationBalance: (balance: LedRgbBalance) => void;
  onChangeTurnOnFloors: (floorG: number, floorB: number) => void;
  onResetCalibration: () => void;
  onTestCalibrationPreset: (color: RgbColor, brightness: number, label: string) => void;
  onChangeStaticDimming: (mode: StaticDimmingMode) => void;
  onChangeTransitionSpeed: (speed: TransitionSpeedMode) => void;
  onChangeStreamSmoothness: (mode: StreamSmoothnessMode) => void;
  onSelectAppearance: (mode: 'dark' | 'light' | 'oled') => void;
  onToggleHaptics: () => void;
  onToggleBackgroundMode: () => void;
  onRequestIgnoreBatteryOpt: () => void;
  onRequestExactAlarms: () => void;
}

const STATIC_DIMMING_OPTIONS: readonly {
  id: StaticDimmingMode;
  label: string;
  hint: string;
}[] = [
  {
    id: 'software',
    label: 'Точный ШИМ',
    hint: 'Рекомендуется · свет над порогом G/B на всех 1–100%',
  },
  {
    id: 'hardware',
    label: 'Регистр BR',
    hint: 'Аппаратный регистр контроллера с предкомпенсацией',
  },
] as const;

/** 4 эталонных теста на стене по реальным замерам 20-метровой ленты Grisard Electric */
const WALL_TEST_PRESETS: readonly {
  id: string;
  name: string;
  label: string;
  color: RgbColor;
  brightness: number;
  dot: string;
}[] = [
  {
    id: 'scarlet-100',
    name: 'Алый',
    label: 'Алый 100%',
    color: { r: 255, g: 26, b: 0 },
    brightness: 100,
    dot: '#FF1A00',
  },
  {
    id: 'carrot-40',
    name: 'Морковный',
    label: 'Морковный 40%',
    color: { r: 255, g: 88, b: 14 },
    brightness: 40,
    dot: '#FF580E',
  },
  {
    id: 'cherry-40',
    name: 'Вишнёвый',
    label: 'Вишнёвый 40%',
    color: { r: 255, g: 0, b: 24 },
    brightness: 40,
    dot: '#FF0018',
  },
  {
    id: 'carmine-15',
    name: 'Кармин',
    label: 'Кармин 15%',
    color: { r: 255, g: 0, b: 44 },
    brightness: 15,
    dot: '#FF002C',
  },
] as const;

const TRANSITION_OPTIONS: readonly { id: TransitionSpeedMode; label: string }[] = [
  { id: 'smooth', label: 'Плавно' },
  { id: 'fast', label: 'Быстро' },
  { id: 'instant', label: 'Сразу' },
] as const;

const SMOOTHNESS_OPTIONS: readonly { id: StreamSmoothnessMode; label: string }[] = [
  { id: 'standard', label: '20 Гц' },
  { id: 'ultra', label: '30 Гц' },
  { id: 'adaptive', label: 'Макс' },
] as const;

const APPEARANCE_OPTIONS: readonly { id: 'dark' | 'light' | 'oled'; label: string }[] = [
  { id: 'dark', label: 'Тёмная' },
  { id: 'light', label: 'Светлая' },
  { id: 'oled', label: 'OLED' },
] as const;

const APPEARANCE_LABELS: Record<'dark' | 'light' | 'oled', string> = {
  dark: 'Тёмная',
  light: 'Светлая',
  oled: 'OLED',
};

const STREAM_STATUS_LABELS: Record<AudioEngineSnapshot['streamStatus'], string> = {
  idle: 'Ожидание',
  active: 'Активен',
  silent: 'Тишина',
  restarting: 'Восстановление…',
};

const VIEW_TITLES: Record<SettingsView, string> = {
  root: 'Настройки',
  connection: 'Устройство и связь',
  color: 'Настройка цвета и ленты',
  'color-advanced': 'Каналы, баланс и поток',
  background: 'Фон, батарея и будильники',
  appearance: 'Оформление и обновления',
};

/**
 * Быстрые настройки «Ореол» v1.8.4 (Apple Home / iOS Drill-Down):
 * — Корень из 4 чистых строк открывается за 1 кадр, фиксированная геометрия шторки (contain: size layout style);
 * — Посещённые экраны кэшируются в DOM под hidden -> повторные переходы без пересоздания узлов (< 3 мс);
 * — Каждый экран вмещает 3–5 компактных блоков без «портянки» и без Long Tasks даже на 4× CPU.
 */
export const DeviceSheet = memo(function DeviceSheet({
  open,
  onClose,
  ble,
  audio,
  theme,
  oledNightMode,
  currentColor,
  brightness,
  channelOrder,
  protocolOverride,
  calibration,
  transitionSpeed,
  streamSmoothness,
  hapticsEnabled,
  backgroundModeEnabled,
  ignoringBatteryOpt,
  canScheduleExactAlarms,
  runningVersion,
  availableUpdate,
  onUpdateFound,
  onStartScan,
  onStopScan,
  onConnectDevice,
  onConnectWebBluetooth,
  onEnableDemo,
  onDisconnect,
  onChangeChannelOrder,
  onChangeProtocol,
  onChangeCalibrationProfile,
  onChangeCalibrationBalance,
  onChangeTurnOnFloors,
  onResetCalibration,
  onTestCalibrationPreset,
  onChangeStaticDimming,
  onChangeTransitionSpeed,
  onChangeStreamSmoothness,
  onSelectAppearance,
  onToggleHaptics,
  onToggleBackgroundMode,
  onRequestIgnoreBatteryOpt,
  onRequestExactAlarms,
}: DeviceSheetProps) {
  const [view, setView] = useState<SettingsView>('root');
  const [visited, setVisited] = useState<Record<SettingsView, boolean>>({
    root: true,
    connection: false,
    color: false,
    'color-advanced': false,
    background: false,
    appearance: false,
  });
  // Домонтируем 2-ю половину экрана в 2 лёгких шага только 1 раз при первом визите -> строго 0 Long Tasks на 4× CPU
  const [hydrateStep, setHydrateStep] = useState<Record<SettingsView, 0 | 1 | 2>>({
    root: 2,
    connection: 0,
    color: 0,
    'color-advanced': 0,
    background: 0,
    appearance: 0,
  });

  useEffect(() => {
    if (!open) return;
    const step = hydrateStep[view];
    if (!visited[view] || step >= 2) return;
    const t = window.setTimeout(
      () => {
        setHydrateStep((prev) =>
          prev[view] >= 2 ? prev : { ...prev, [view]: (prev[view] + 1) as 0 | 1 | 2 },
        );
      },
      step === 0 ? 45 : 50,
    );
    return () => window.clearTimeout(t);
  }, [open, view, visited, hydrateStep]);

  const [showAllBle, setShowAllBle] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const paneRefs = useRef<Partial<Record<SettingsView, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (open) return;
    const t = window.setTimeout(() => {
      setView('root');
      setDiagOpen(false);
    }, 240);
    return () => window.clearTimeout(t);
  }, [open]);

  const navigateTo = (next: SettingsView) => {
    if (next === view) return;
    if (!visited[next]) {
      setVisited((prev) => ({ ...prev, [next]: true }));
    }
    setView(next);
  };

  const handleBack = () => {
    navigateTo(view === 'color-advanced' ? 'color' : 'root');
  };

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

  const visibleDevices = useMemo(
    () => (showAllBle ? ble.scanResults : ble.scanResults.filter((d) => d.isKnownLed)),
    [showAllBle, ble.scanResults],
  );

  const floorG = calibration.turnOnFloorG ?? DEFAULT_TURN_ON_FLOOR_G;
  const floorB = calibration.turnOnFloorB ?? DEFAULT_TURN_ON_FLOOR_B;
  const activeProfileMeta =
    CALIBRATION_PROFILES.find((p) => p.id === calibration.profile) ?? CALIBRATION_PROFILES[0];
  const isCalibrationModified =
    calibration.profile !== 'grisard-rgb' ||
    calibration.balance.r !== 100 ||
    calibration.balance.g !== 100 ||
    calibration.balance.b !== 100 ||
    floorG !== DEFAULT_TURN_ON_FLOOR_G ||
    floorB !== DEFAULT_TURN_ON_FLOOR_B ||
    (calibration.staticDimming ?? 'software') !== 'software' ||
    channelOrder !== 'RGB';

  const liveBlePreview = useMemo(
    () =>
      view === 'color' || view === 'color-advanced'
        ? computeEffectiveBlePreview(currentColor, calibration, brightness)
        : null,
    [view, currentColor, calibration, brightness],
  );

  const previewPacketHex = useMemo(() => {
    if (!diagOpen || !liveBlePreview) return '';
    return bytesToHex(
      buildColorPacket(
        ble.protocol,
        liveBlePreview.sentRgb,
        liveBlePreview.hardwareBrightness,
        channelOrder,
      ),
    );
  }, [diagOpen, liveBlePreview, ble.protocol, channelOrder]);

  const currentAppearance: 'dark' | 'light' | 'oled' = oledNightMode
    ? 'oled'
    : theme === 'light'
      ? 'light'
      : 'dark';
  const nativeCore = isNativeLedAvailable();

  const connectionSummary = ble.device
    ? `${ble.device.name}${typeof ble.rssi === 'number' ? ` · ${ble.rssi} дБм` : ''}`
    : ble.status === 'reconnecting'
      ? `Переподключение (${ble.reconnectAttempt})…`
      : 'Не подключено';

  const colorSummary = `${activeProfileMeta.shortLabel} · G${floorG}/B${floorB}${
    channelOrder !== 'RGB' ? ` · ${channelOrder}` : ''
  }`;

  const dimmingShortLabel =
    (calibration.staticDimming ?? 'software') === 'hardware' ? 'Регистр BR' : 'Точный ШИМ';
  const smoothShortLabel =
    SMOOTHNESS_OPTIONS.find((s) => s.id === streamSmoothness)?.label ?? '30 Гц';
  const advancedColorSummary = `${channelOrder} · ${dimmingShortLabel} · ${smoothShortLabel}`;

  const needsAndroidPerms =
    isNativeAndroid() && (ignoringBatteryOpt === false || canScheduleExactAlarms === false);
  const backgroundSummary = !backgroundModeEnabled
    ? 'Выключен'
    : needsAndroidPerms
      ? 'Нужны права'
      : 'Активен';

  const appearanceSummary = availableUpdate
    ? `v${availableUpdate.version} готова`
    : `${APPEARANCE_LABELS[currentAppearance]} · v${runningVersion}`;

  const paneState = (target: SettingsView): 'active' | 'left' | 'right' => {
    if (view === target) return 'active';
    if (target === 'root') return 'left';
    if (target === 'color' && view === 'color-advanced') return 'left';
    return 'right';
  };

  const showConnectionPane = visited.connection;
  const showColorPane = visited.color;
  const showBackgroundPane = visited.background;
  const showAppearancePane = visited.appearance;
  const showColorAdvPane = visited['color-advanced'];

  const backButton =
    view !== 'root' ? (
      <button
        type="button"
        data-testid="settings-back-button"
        aria-label="Назад"
        onClick={handleBack}
        className="btn-tonal flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-ink"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      </button>
    ) : undefined;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={VIEW_TITLES[view]}
      headerLeft={backButton}
      instantBody
      fixedHeight
      rawBody
    >
      {() => (
        <>
          {/* ==================== КОРНЕВОЙ ЭКРАН: 4 КРУПНЫЕ ЧИСТЫЕ СТРОКИ ==================== */}
          <div
            ref={(el) => {
              paneRefs.current.root = el;
            }}
            data-state={paneState('root')}
            aria-hidden={view !== 'root'}
            className="drill-pane safe-bottom-sheet px-5 pt-4"
          >
            <nav
              aria-label="Разделы настроек"
              data-testid="settings-root-menu"
              className="overflow-hidden rounded-[18px] border border-line bg-surface-2 divide-y divide-line"
            >
              <button
                type="button"
                data-testid="settings-row-connection"
                onClick={() => navigateTo('connection')}
                className="pressable flex min-h-[64px] w-full cursor-pointer items-center gap-3.5 px-4 py-3 text-left"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-sage-soft text-sage-bright">
                  <Signal className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium text-ink">
                    Устройство и связь
                  </span>
                  <span className="tabular-nums mt-0.5 block truncate text-[12.5px] text-ink-muted">
                    {connectionSummary}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="settings-row-color"
                onClick={() => navigateTo('color')}
                className="pressable flex min-h-[64px] w-full cursor-pointer items-center gap-3.5 px-4 py-3 text-left"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-accent-soft text-accent-bright">
                  <Sparkles className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium text-ink">
                    Настройка цвета и ленты
                  </span>
                  <span className="tabular-nums mt-0.5 block truncate text-[12.5px] text-ink-muted">
                    {colorSummary}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="settings-row-background"
                onClick={() => navigateTo('background')}
                className="pressable flex min-h-[64px] w-full cursor-pointer items-center gap-3.5 px-4 py-3 text-left"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-surface text-accent-bright ring-1 ring-line">
                  <Layers className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium text-ink">
                    Фон, батарея и будильники
                  </span>
                  <span
                    className={`mt-0.5 block truncate text-[12.5px] ${
                      needsAndroidPerms ? 'font-medium text-accent-bright' : 'text-ink-muted'
                    }`}
                  >
                    {backgroundSummary}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="settings-row-appearance"
                onClick={() => navigateTo('appearance')}
                className="pressable flex min-h-[64px] w-full cursor-pointer items-center gap-3.5 px-4 py-3 text-left"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-surface text-ink ring-1 ring-line">
                  <Palette className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[15px] font-medium text-ink">
                    <span className="truncate">Оформление и обновления</span>
                    {availableUpdate ? (
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full bg-accent-bright"
                      />
                    ) : null}
                  </span>
                  <span className="tabular-nums mt-0.5 block truncate text-[12.5px] text-ink-muted">
                    {appearanceSummary}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
              </button>
            </nav>
          </div>

          {/* ==================== ПОДРАЗДЕЛ 1: УСТРОЙСТВО И СВЯЗЬ ==================== */}
          {showConnectionPane ? (
            <div
              ref={(el) => {
                paneRefs.current.connection = el;
              }}
              data-testid="settings-view-connection"
              data-state={paneState('connection')}
              aria-hidden={view !== 'connection'}
              className="drill-pane safe-bottom-sheet space-y-3 px-5 pt-4"
            >
              <section
                data-testid="ble-connection-health"
                className="flex items-center justify-between gap-2 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3"
              >
                <div className="flex items-center gap-2.5">
                  <Signal className="h-4 w-4 shrink-0 text-sage-bright" aria-hidden="true" />
                  <div>
                    <p className="text-[14px] font-medium text-ink">
                      {ble.status === 'reconnecting'
                        ? `Переподключение (${ble.reconnectAttempt})…`
                        : ble.device
                          ? ble.device.name
                          : nativeCore
                            ? 'Нативное BLE-ядро готово'
                            : 'Автоподключение готово'}
                    </p>
                    <p className="text-[12px] text-ink-muted">
                      {ble.isDemo
                        ? 'Демо-контроллер · локальная эмуляция'
                        : ble.status === 'connected'
                          ? `Протокол ${ble.protocol} · автовозврат связи`
                          : 'Включите ленту рядом с телефоном'}
                    </p>
                  </div>
                </div>
                {typeof ble.rssi === 'number' ? (
                  <span
                    data-testid="ble-rssi-readout"
                    className="font-display tabular-nums shrink-0 text-[13px] font-medium text-accent-bright"
                  >
                    {ble.rssi} дБм
                  </span>
                ) : null}
              </section>

              {hydrateStep.connection >= 1 ? (
                <>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="scan-ble-button"
                      onClick={ble.isScanning ? onStopScan : onStartScan}
                      className="btn-primary inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[12px] px-4 text-[14px] font-semibold"
                    >
                      {ble.isScanning ? (
                        <>
                          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Остановить поиск
                        </>
                      ) : (
                        <>
                          <BluetoothSearching className="h-4 w-4" aria-hidden="true" />
                          Искать ленты
                        </>
                      )}
                    </button>

                    {ble.status === 'connected' || ble.status === 'demo' ? (
                      <button
                        type="button"
                        data-testid="disconnect-ble-button"
                        onClick={onDisconnect}
                        className="btn-tonal inline-flex h-11 items-center justify-center gap-1.5 rounded-[12px] px-4 text-[14px] font-medium"
                      >
                        <Unplug className="h-4 w-4" aria-hidden="true" />
                        Отключить
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="enable-demo-button"
                        onClick={onEnableDemo}
                        className="btn-tonal inline-flex h-11 items-center justify-center gap-1.5 rounded-[12px] px-4 text-[14px] font-medium"
                      >
                        <Radio className="h-4 w-4" aria-hidden="true" />
                        Демо
                      </button>
                    )}
                  </div>

                  {ble.webBluetoothAvailable ? (
                    <button
                      type="button"
                      onClick={onConnectWebBluetooth}
                      className="btn-tonal flex h-10 w-full items-center justify-center gap-2 rounded-[12px] text-[13.5px] font-medium"
                    >
                      <Bluetooth className="h-4 w-4" aria-hidden="true" />
                      Подключить через Web Bluetooth
                    </button>
                  ) : null}

                  {ble.lastError ? (
                    <div className="rounded-[12px] bg-terracotta-soft px-3.5 py-2.5 text-[13px] text-terracotta-bright">
                      {ble.lastError}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-3 rounded-[12px] border border-line bg-surface-2 px-3.5 py-2.5">
                    <div>
                      <p className="text-[13.5px] font-medium text-ink">
                        Показать все BLE-устройства
                      </p>
                      <p className="text-[12px] text-ink-muted">Если лента названа нестандартно</p>
                    </div>
                    <ToggleSwitch
                      checked={showAllBle}
                      onChange={() => setShowAllBle((prev) => !prev)}
                      label="Показать все BLE-устройства"
                    />
                  </div>
                </>
              ) : null}

              {hydrateStep.connection >= 2 ? (
                visibleDevices.length > 0 ? (
                  <ul className="space-y-1.5" data-testid="ble-device-list">
                    {visibleDevices.map((dev) => {
                      const isCurrent = ble.device?.deviceId === dev.deviceId;
                      return (
                        <li key={dev.deviceId}>
                          <button
                            type="button"
                            data-testid={`ble-device-${dev.deviceId}`}
                            onClick={() => onConnectDevice(dev)}
                            className={`pressable flex w-full items-center justify-between gap-3 rounded-[12px] border px-3.5 py-2.5 text-left ${
                              isCurrent
                                ? 'border-accent/45 bg-accent-soft'
                                : 'border-line bg-surface-2'
                            }`}
                          >
                            <div>
                              <p className="text-[14px] font-medium text-ink">
                                {dev.name}
                                {dev.detectedProtocol ? (
                                  <span className="ml-2 text-[12px] font-normal text-ink-muted">
                                    {dev.detectedProtocol}
                                  </span>
                                ) : null}
                              </p>
                              <p className="tabular-nums mt-0.5 text-[12px] text-ink-subtle">
                                {dev.deviceId}
                                {typeof dev.rssi === 'number' ? ` · ${dev.rssi} дБм` : ''}
                              </p>
                            </div>
                            {isCurrent ? (
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-accent text-accent-on">
                                <Check className="h-4 w-4 stroke-[2.6]" aria-hidden="true" />
                              </span>
                            ) : (
                              <span className="shrink-0 text-[13px] font-semibold text-accent-bright">
                                Выбрать
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : ble.scanCompleted && !ble.isScanning ? (
                  <div
                    data-testid="ble-not-found-hint"
                    className="space-y-1 rounded-[12px] border border-line bg-surface-2 p-3.5 text-[13px] text-ink-muted"
                  >
                    <div className="flex items-center gap-2 font-medium text-ink">
                      <Info className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
                      <span>Лента не найдена</span>
                    </div>
                    <p>Проверьте питание ленты и включённый Bluetooth на телефоне.</p>
                  </div>
                ) : null
              ) : null}
            </div>
          ) : null}

          {/* ==================== ПОДРАЗДЕЛ 2: НАСТРОЙКА ЦВЕТА И ЛЕНТЫ ==================== */}
          {showColorPane ? (
            <div
              ref={(el) => {
                paneRefs.current.color = el;
              }}
              data-testid="settings-view-color"
              data-state={paneState('color')}
              aria-hidden={view !== 'color'}
              className="drill-pane safe-bottom-sheet space-y-3.5 px-5 pt-4"
            >
              {/* 1. Профиль диодов: Ореол 20м | 2835 | RAW */}
              <section className="space-y-1.5">
                <div
                  role="tablist"
                  aria-label="Профиль калибровки светодиодов"
                  className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[12px] border border-line bg-surface-2"
                >
                  {CALIBRATION_PROFILES.map((item) => {
                    const active = calibration.profile === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`cal-profile-${item.id}`}
                        onClick={() => onChangeCalibrationProfile(item.id)}
                        className={`pressable flex h-10 cursor-pointer items-center justify-center px-1.5 text-[13px] ${
                          active
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'font-normal text-ink'
                        }`}
                      >
                        {item.shortLabel}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[12px] leading-snug text-ink-muted">
                  {activeProfileMeta.description}
                </p>
              </section>

              {/* 2. 4 живых теста на стене в 1 тап + живые исходящие байты прямо под ними */}
              {hydrateStep.color >= 1 ? (
                <section className="space-y-2.5 rounded-[14px] border border-line bg-surface-2 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13.5px] font-semibold text-ink">Проверка на стене</p>
                    <button
                      type="button"
                      data-testid="reset-calibration-button"
                      disabled={!isCalibrationModified}
                      onClick={onResetCalibration}
                      className="pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-[8px] border border-line bg-canvas px-2.5 text-[12px] font-medium text-ink disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Сбросить</span>
                    </button>
                  </div>

                  <div data-testid="turn-on-test-presets" className="grid grid-cols-2 gap-2">
                    {WALL_TEST_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`test-preset-${preset.id}`}
                        aria-label={`Тест на стене: ${preset.label}`}
                        onClick={() =>
                          onTestCalibrationPreset(preset.color, preset.brightness, preset.label)
                        }
                        className="pressable flex h-11 cursor-pointer items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-3 text-left"
                      >
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: preset.dot }}
                          />
                          <span className="text-[13px] font-medium text-ink">{preset.name}</span>
                        </span>
                        <span className="tabular-nums shrink-0 text-[12px] font-medium text-ink-muted">
                          {preset.brightness}%
                        </span>
                      </button>
                    ))}
                  </div>

                  {liveBlePreview ? (
                    <div
                      data-testid="live-ble-telemetry"
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-line-strong"
                          style={{ backgroundColor: rgbToHex(currentColor) }}
                        />
                        <span className="text-[12px] text-ink-muted">Уходит на ленту</span>
                      </div>
                      <span
                        data-testid="live-ble-bytes"
                        className="tabular-nums shrink-0 text-[12.5px] font-semibold text-ink"
                      >
                        R:{liveBlePreview.effectiveRgb.r} · G:{liveBlePreview.effectiveRgb.g} · B:
                        {liveBlePreview.effectiveRgb.b} · {liveBlePreview.hardwareBrightness}%
                      </span>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 3. Пороги зажигания G/B (0..16) и переход к каналам/балансу (1 раз при 1-м визите) */}
              {hydrateStep.color >= 2 ? (
                <section
                  data-testid="turn-on-floor-section"
                  className="space-y-2.5 rounded-[14px] border border-line bg-surface-2 p-3.5"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[13.5px] font-semibold text-ink">Порог зажигания (20 м)</p>
                    <span className="tabular-nums text-[12px] text-ink-muted">
                      G {floorG} · B {floorB} (0–{MAX_TURN_ON_FLOOR})
                    </span>
                  </div>

                  {(
                    [
                      {
                        key: 'g' as const,
                        label: 'Зелёный G',
                        dot: '#28D97A',
                        val: floorG,
                        testId: 'turn-on-floor-g-slider',
                        onStep: (d: number) =>
                          onChangeTurnOnFloors(
                            Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, floorG + d)),
                            floorB,
                          ),
                      },
                      {
                        key: 'b' as const,
                        label: 'Синий B',
                        dot: '#4D8AFF',
                        val: floorB,
                        testId: 'turn-on-floor-b-slider',
                        onStep: (d: number) =>
                          onChangeTurnOnFloors(
                            floorG,
                            Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, floorB + d)),
                          ),
                      },
                    ] as const
                  ).map((row) => (
                    <div
                      key={row.key}
                      data-testid={row.testId}
                      className="flex items-center gap-2.5"
                    >
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: row.dot }}
                      />
                      <span className="w-[82px] shrink-0 text-[13px] font-medium text-ink">
                        {row.label}
                      </span>
                      <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-canvas">
                        <div
                          className="h-full w-full origin-left rounded-full bg-accent"
                          style={{
                            transform: `scaleX(${row.val / MAX_TURN_ON_FLOOR})`,
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        aria-label={`Уменьшить порог ${row.label}`}
                        disabled={row.val <= MIN_TURN_ON_FLOOR}
                        onClick={() => row.onStep(-1)}
                        className="pressable flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-line bg-canvas text-[16px] font-medium text-ink disabled:opacity-35"
                      >
                        −
                      </button>
                      <span className="tabular-nums w-6 shrink-0 text-center text-[13.5px] font-semibold text-ink">
                        {row.val}
                      </span>
                      <button
                        type="button"
                        aria-label={`Увеличить порог ${row.label}`}
                        disabled={row.val >= MAX_TURN_ON_FLOOR}
                        onClick={() => row.onStep(1)}
                        className="pressable flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-line bg-canvas text-[16px] font-medium text-ink disabled:opacity-35"
                      >
                        +
                      </button>
                    </div>
                  ))}
                </section>
              ) : null}

              {hydrateStep.color >= 2 ? (
                <button
                  type="button"
                  data-testid="settings-row-color-advanced"
                  onClick={() => navigateTo('color-advanced')}
                  className="pressable flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-[14px] border border-line bg-surface-2 px-3.5 py-2.5 text-left"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-surface text-accent-bright ring-1 ring-line">
                    <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-ink">
                      Каналы, баланс и поток
                    </span>
                    <span className="tabular-nums mt-0.5 block truncate text-[12px] text-ink-muted">
                      {advancedColorSummary}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          {/* ==================== ПОДРАЗДЕЛ 2B: КАНАЛЫ, БАЛАНС И ПОТОК ==================== */}
          {showColorAdvPane ? (
            <div
              ref={(el) => {
                paneRefs.current['color-advanced'] = el;
              }}
              data-testid="settings-view-color-advanced"
              data-state={paneState('color-advanced')}
              aria-hidden={view !== 'color-advanced'}
              className="drill-pane safe-bottom-sheet space-y-3.5 px-5 pt-4"
            >
              <section className="space-y-2.5 rounded-[14px] border border-line bg-surface-2 p-3.5">
                <p className="text-[13.5px] font-semibold text-ink">Тонкий баланс R / G / B</p>
                {(
                  [
                    { key: 'r' as const, label: 'Красный R', dot: '#FF4E42' },
                    { key: 'g' as const, label: 'Зелёный G', dot: '#28D97A' },
                    { key: 'b' as const, label: 'Синий B', dot: '#4D8AFF' },
                  ] as const
                ).map((ch) => {
                  const val = calibration.balance[ch.key];
                  return (
                    <div key={ch.key} className="flex items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: ch.dot }}
                      />
                      <label
                        htmlFor={`balance-${ch.key}`}
                        className="w-[82px] shrink-0 text-[13px] font-medium text-ink"
                      >
                        {ch.label}
                      </label>
                      <input
                        id={`balance-${ch.key}`}
                        data-testid={`balance-slider-${ch.key}`}
                        type="range"
                        min={50}
                        max={100}
                        step={1}
                        value={val}
                        onChange={(e) =>
                          onChangeCalibrationBalance({
                            ...calibration.balance,
                            [ch.key]: Number(e.target.value),
                          })
                        }
                        className="h-2 flex-1 cursor-pointer accent-accent"
                      />
                      <span className="tabular-nums w-10 shrink-0 text-right text-[12.5px] font-medium text-ink-muted">
                        {val}%
                      </span>
                    </div>
                  );
                })}
              </section>

              <section className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-[13.5px] font-medium text-ink">Порядок каналов</p>
                  <span className="font-display tabular-nums text-[13px] font-medium text-accent-bright">
                    {channelOrder}
                  </span>
                </div>
                <div
                  role="tablist"
                  aria-label="Калибровка порядка каналов RGB"
                  className="grid grid-cols-3 gap-px overflow-hidden rounded-[12px] border border-line bg-line"
                >
                  {CHANNEL_ORDERS.map((order) => {
                    const active = channelOrder === order;
                    return (
                      <button
                        key={order}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`channel-order-${order}`}
                        onClick={() => onChangeChannelOrder(order)}
                        className={`pressable tabular-nums flex h-10 cursor-pointer items-center justify-center text-[13.5px] ${
                          active
                            ? 'bg-accent-soft font-semibold text-accent-bright'
                            : 'bg-surface-2 font-normal text-ink'
                        }`}
                      >
                        {order}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-1.5">
                <p className="text-[13.5px] font-medium text-ink">Яркость в статике</p>
                <div
                  role="tablist"
                  aria-label="Режим яркости в статике"
                  data-testid="static-dimming-switch"
                  className="grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[12px] border border-line bg-surface-2"
                >
                  {STATIC_DIMMING_OPTIONS.map((opt) => {
                    const active = (calibration.staticDimming ?? 'software') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`static-dimming-${opt.id}`}
                        onClick={() => onChangeStaticDimming(opt.id)}
                        className={`pressable flex h-10 cursor-pointer items-center justify-center text-[13px] ${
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
                <p className="text-[12px] leading-snug text-ink-muted">
                  {
                    STATIC_DIMMING_OPTIONS.find(
                      (o) => o.id === (calibration.staticDimming ?? 'software'),
                    )?.hint
                  }
                </p>
              </section>

              <section className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-1">
                    <p className="text-[13px] font-medium text-ink">Поток BLE</p>
                    <span
                      data-testid="stream-smoothness-readout"
                      className="tabular-nums text-[11.5px] text-accent-bright"
                    >
                      {ble.adaptiveIntervalMs} мс
                    </span>
                  </div>
                  <div
                    role="tablist"
                    aria-label="Плавность потока BLE"
                    data-testid="stream-smoothness-switch"
                    className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
                  >
                    {SMOOTHNESS_OPTIONS.map((opt) => {
                      const active = streamSmoothness === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-testid={`stream-smoothness-${opt.id}`}
                          onClick={() => onChangeStreamSmoothness(opt.id)}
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
                  <p className="text-[13px] font-medium text-ink">Смена цвета</p>
                  <div
                    role="tablist"
                    aria-label="Скорость плавной смены цвета"
                    className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
                  >
                    {TRANSITION_OPTIONS.map((opt) => {
                      const active = transitionSpeed === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-testid={`transition-speed-${opt.id}`}
                          onClick={() => onChangeTransitionSpeed(opt.id)}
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

              <details
                open={diagOpen}
                onToggle={(e) => setDiagOpen(e.currentTarget.open)}
                className="disclosure rounded-[12px] border border-line bg-surface-2 px-3.5 py-2.5 text-[13px] text-ink-muted"
              >
                <summary className="flex items-center justify-between gap-2 font-medium text-ink-muted">
                  <span>Протокол и диагностика пакетов</span>
                  <Info className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
                </summary>
                {diagOpen ? (
                  <div className="mt-3 space-y-2.5">
                    <div
                      role="tablist"
                      aria-label="Протокол контроллера"
                      className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line"
                    >
                      {(
                        [
                          { id: 'auto' as const, label: 'Авто' },
                          ...PROTOCOL_LIST.map((p) => ({ id: p.id, label: p.shortLabel })),
                        ] as const
                      ).map((item) => {
                        const active = protocolOverride === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-testid={`protocol-${item.id}`}
                            onClick={() => onChangeProtocol(item.id)}
                            className={`pressable flex h-9 cursor-pointer items-center justify-center px-2.5 text-[13px] ${
                              active
                                ? 'bg-accent-soft font-semibold text-accent-bright'
                                : 'bg-canvas font-normal text-ink'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                    <p
                      data-testid="packet-preview-hex"
                      className="tabular-nums rounded-[10px] border border-line bg-canvas px-3 py-2 text-[12px] text-ink-muted"
                    >
                      Пакет ({ble.protocol}):{' '}
                      <span className="font-medium text-ink">{previewPacketHex}</span>
                    </p>
                  </div>
                ) : null}
              </details>
            </div>
          ) : null}

          {/* ==================== ПОДРАЗДЕЛ 3: ФОН, БАТАРЕЯ И БУДИЛЬНИКИ ==================== */}
          {showBackgroundPane ? (
            <div
              ref={(el) => {
                paneRefs.current.background = el;
              }}
              data-testid="settings-view-background"
              data-state={paneState('background')}
              aria-hidden={view !== 'background'}
              className="drill-pane safe-bottom-sheet space-y-3 px-5 pt-4"
            >
              <div
                data-testid="background-mode-section"
                className="flex items-center justify-between gap-3 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3"
              >
                <div>
                  <p className="text-[14.5px] font-medium text-ink">Работать при сворачивании</p>
                  <p className="mt-0.5 text-[12.5px] leading-snug text-ink-muted">
                    Автономный Java-сервис для музыки, динамики и ночных таймеров
                  </p>
                </div>
                <ToggleSwitch
                  checked={backgroundModeEnabled}
                  onChange={onToggleBackgroundMode}
                  label="Работать в фоне при сворачивании"
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="flex items-center gap-2.5">
                  <BatteryCharging
                    className={`h-4 w-4 shrink-0 ${
                      ignoringBatteryOpt ? 'text-sage-bright' : 'text-ink-muted'
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-[14px] font-medium text-ink">Оптимизация батареи</p>
                    <p className="text-[12px] text-ink-muted">
                      {ignoringBatteryOpt
                        ? 'Ограничения Android сняты'
                        : isNativeAndroid()
                          ? 'Снимите для стабильной работы ночью'
                          : 'Доступно в Android-приложении'}
                    </p>
                  </div>
                </div>
                {ignoringBatteryOpt ? (
                  <span
                    data-testid="battery-opt-status"
                    className="shrink-0 rounded-[8px] bg-sage-soft px-2.5 py-1 text-[12px] font-semibold text-sage-bright"
                  >
                    Ок
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="battery-opt-button"
                    onClick={onRequestIgnoreBatteryOpt}
                    className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[10px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                  >
                    Настроить
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="flex items-center gap-2.5">
                  <Clock
                    className={`h-4 w-4 shrink-0 ${
                      canScheduleExactAlarms ? 'text-sage-bright' : 'text-ink-muted'
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-[14px] font-medium text-ink">Точные ночные таймеры</p>
                    <p className="text-[12px] text-ink-muted">
                      {canScheduleExactAlarms
                        ? 'Сработают минута в минуту в Doze'
                        : isNativeAndroid()
                          ? 'Разрешите точные будильники Android'
                          : 'Доступно в Android-приложении'}
                    </p>
                  </div>
                </div>
                {canScheduleExactAlarms ? (
                  <span
                    data-testid="exact-alarm-status"
                    className="shrink-0 rounded-[8px] bg-sage-soft px-2.5 py-1 text-[12px] font-semibold text-sage-bright"
                  >
                    Ок
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="exact-alarm-button"
                    onClick={onRequestExactAlarms}
                    className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[10px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                  >
                    Разрешить
                  </button>
                )}
              </div>

              <div
                data-testid="stream-diagnostics-line"
                className="tabular-nums flex items-center justify-between gap-2 rounded-[12px] border border-line bg-canvas px-3.5 py-2.5 text-[12px] text-ink-muted"
              >
                <span>
                  Поток:{' '}
                  <span className="font-medium text-ink">
                    {STREAM_STATUS_LABELS[audio.streamStatus]}
                  </span>
                  {audio.audioRestarts > 0 ? ` (${audio.audioRestarts})` : ''}
                </span>
                <span className="shrink-0">
                  BLE: <span className="font-medium text-ink">{ble.adaptiveIntervalMs} мс</span>
                  {ble.recoveriesCount > 0 ? ` · восст. ${ble.recoveriesCount}` : ''}
                  {ble.writeTimeouts > 0 ? ` · t/o ${ble.writeTimeouts}` : ''}
                </span>
              </div>
            </div>
          ) : null}

          {/* ==================== ПОДРАЗДЕЛ 4: ОФОРМЛЕНИЕ И ОБНОВЛЕНИЯ ==================== */}
          {showAppearancePane ? (
            <div
              ref={(el) => {
                paneRefs.current.appearance = el;
              }}
              data-testid="settings-view-appearance"
              data-state={paneState('appearance')}
              aria-hidden={view !== 'appearance'}
              className="drill-pane safe-bottom-sheet space-y-3.5 px-5 pt-4"
            >
              <section className="space-y-2">
                <p className="text-[13.5px] font-medium text-ink">Тема оформления</p>
                <div
                  role="tablist"
                  aria-label="Тема оформления Ореол"
                  data-testid="settings-theme-switch"
                  className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[12px] border border-line bg-surface-2"
                >
                  {APPEARANCE_OPTIONS.map((opt) => {
                    const active = currentAppearance === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`settings-theme-${opt.id}`}
                        onClick={() => onSelectAppearance(opt.id)}
                        className={`pressable flex h-10 cursor-pointer items-center justify-center text-[13.5px] ${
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

              <section className="flex items-center justify-between gap-3 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="flex items-center gap-2.5">
                  <Vibrate className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                  <span className="text-[14px] font-medium text-ink">Тактильный отклик</span>
                </div>
                <ToggleSwitch
                  checked={hapticsEnabled}
                  onChange={onToggleHaptics}
                  label="Тактильный отклик"
                />
              </section>

              {hydrateStep.appearance >= 1 ? (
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
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </ModalDialog>
  );
});
