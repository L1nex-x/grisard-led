import {
  ArrowUpCircle,
  BatteryCharging,
  Bluetooth,
  BluetoothSearching,
  Check,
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
import { memo, useEffect, useMemo, useState } from 'react';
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
import { PrecisionSlider } from './PrecisionSlider';

type SettingsTab = 'strip' | 'color' | 'app';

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

const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'strip', label: 'Лента' },
  { id: 'color', label: 'Цвет' },
  { id: 'app', label: 'Ореол' },
] as const;

const STATIC_DIMMING_OPTIONS: readonly {
  id: StaticDimmingMode;
  label: string;
  hint: string;
}[] = [
  {
    id: 'software',
    label: 'Точный ШИМ',
    hint: 'Рекомендуется · шаг 1/255 с сохранением пропорций R:G:B на 1–100%',
  },
  {
    id: 'hardware',
    label: 'Регистр BR',
    hint: 'Аппаратный регистр контроллера с предкомпенсацией и адаптивным BR',
  },
] as const;

const TURN_ON_TEST_PRESETS: readonly {
  id: string;
  name: string;
  label: string;
  color: RgbColor;
  brightness: number;
  dot: string;
}[] = [
  {
    id: 'carrot-25',
    name: 'Морковный',
    label: 'Морковный 25%',
    color: { r: 255, g: 88, b: 14 },
    brightness: 25,
    dot: '#FF580E',
  },
  {
    id: 'cherry-35',
    name: 'Вишнёвый',
    label: 'Вишнёвый 35%',
    color: { r: 255, g: 0, b: 24 },
    brightness: 35,
    dot: '#FF0018',
  },
  {
    id: 'carmine-5',
    name: 'Кармин',
    label: 'Кармин 5%',
    color: { r: 255, g: 0, b: 44 },
    brightness: 5,
    dot: '#FF002C',
  },
] as const;

const TRANSITION_OPTIONS: readonly { id: TransitionSpeedMode; label: string }[] = [
  { id: 'smooth', label: 'Плавно' },
  { id: 'fast', label: 'Быстро' },
  { id: 'instant', label: 'Сразу' },
] as const;

const SMOOTHNESS_OPTIONS: readonly { id: StreamSmoothnessMode; label: string; hint: string }[] = [
  { id: 'standard', label: '20 Гц', hint: 'Стандарт (50 мс) · совместимость со старыми чипами' },
  { id: 'ultra', label: '30 Гц', hint: 'Ультра (32 мс) · атомарный жидкий перелив' },
  { id: 'adaptive', label: 'Макс', hint: 'Адаптивно (28–54 мс) · автоподбор предела чипа' },
] as const;

const APPEARANCE_OPTIONS: readonly { id: 'dark' | 'light' | 'oled'; label: string }[] = [
  { id: 'dark', label: 'Тёмная' },
  { id: 'light', label: 'Светлая' },
  { id: 'oled', label: 'OLED' },
] as const;

const STREAM_STATUS_LABELS: Record<AudioEngineSnapshot['streamStatus'], string> = {
  idle: 'Ожидание',
  active: 'Активен',
  silent: 'Тишина',
  restarting: 'Восстановление…',
};

/**
 * Шторка «Лента и настройки» v1.8.3 («Ореол»):
 * — 3 чистые вкладки сверху («Лента» | «Цвет» | «Ореол») вместо длинной простыни;
 * — Во вкладке «Цвет» — живая телеметрия исходящих байтов R·G·B·BR и сброс калибровки в 1 тап;
 * — В 3 раза меньше DOM за раз -> мгновенное открытие, переключение и закрытие (0 Long Tasks при 4× CPU).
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
  const [activeTab, setActiveTab] = useState<SettingsTab>('strip');
  const [pendingTab, setPendingTab] = useState<SettingsTab | null>(null);
  const [showAllBle, setShowAllBle] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [tabStage, setTabStage] = useState<0 | 1 | 2 | 3 | 4>(0);

  // Поэтапный монтаж (0..4) и плавный пошаговый спуск при смене вкладки -> строгий 0 Long Tasks на 4× CPU
  useEffect(() => {
    if (!open) {
      setPendingTab(null);
      const u1 = window.setTimeout(
        () => setTabStage((p) => Math.min(p, 2) as 0 | 1 | 2 | 3 | 4),
        195,
      );
      const u2 = window.setTimeout(() => {
        setTabStage(0);
        setDiagOpen(false);
      }, 245);
      return () => {
        window.clearTimeout(u1);
        window.clearTimeout(u2);
      };
    }
    if (pendingTab) {
      // Пошаговый невесомый спуск старой вкладки (4 -> 2 -> 1 -> 0 -> смена) без единой Long Task при 4× CPU
      const s0 = window.setTimeout(
        () => setTabStage((p) => Math.min(p, 2) as 0 | 1 | 2 | 3 | 4),
        16,
      );
      const s1 = window.setTimeout(
        () => setTabStage((p) => Math.min(p, 1) as 0 | 1 | 2 | 3 | 4),
        52,
      );
      const s2 = window.setTimeout(() => setTabStage(0), 88);
      const s3 = window.setTimeout(() => {
        setActiveTab(pendingTab);
        setPendingTab(null);
      }, 124);
      return () => {
        window.clearTimeout(s0);
        window.clearTimeout(s1);
        window.clearTimeout(s2);
        window.clearTimeout(s3);
      };
    }
    setTabStage(0);
    const t1 = window.setTimeout(() => setTabStage(1), 55);
    const t2 = window.setTimeout(() => setTabStage(2), 115);
    const t3 = window.setTimeout(() => setTabStage(3), 175);
    const t4 = window.setTimeout(() => setTabStage(4), 235);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
    };
  }, [open, activeTab, pendingTab]);

  const handleSelectSettingsTab = (next: SettingsTab) => {
    const target = pendingTab ?? activeTab;
    if (next === target) return;
    if (tabStage >= 1) {
      setPendingTab(next);
    } else {
      setPendingTab(null);
      setActiveTab(next);
    }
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
      activeTab === 'color'
        ? computeEffectiveBlePreview(currentColor, calibration, brightness)
        : null,
    [activeTab, currentColor, calibration, brightness],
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

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Лента и настройки"
      subtitle={
        ble.device
          ? `${ble.isDemo ? 'Демо-режим' : 'Подключено'}: ${ble.device.name}`
          : 'Выберите Bluetooth-контроллер ленты'
      }
    >
      {() => (
        <div className="space-y-4">
          {/* Верхний 3-сегментный переключатель разделов («Лента» | «Цвет» | «Ореол») */}
          <div
            role="tablist"
            aria-label="Разделы настроек"
            data-testid="device-sheet-tabs"
            className="grid grid-cols-3 rounded-full border border-line bg-surface-2 p-1"
          >
            {SETTINGS_TABS.map((tab) => {
              const selected = (pendingTab ?? activeTab) === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`device-tab-${tab.id}`}
                  onClick={() => handleSelectSettingsTab(tab.id)}
                  className={`pressable relative flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-full text-[13.5px] ${
                    selected
                      ? 'bg-accent-soft font-semibold text-accent-bright'
                      : 'font-normal text-ink-muted'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'app' && availableUpdate ? (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-accent-bright"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* ==================== ВКЛАДКА 1: ЛЕНТА (BLE + ФОН + DOZE) ==================== */}
          {activeTab === 'strip' ? (
            <div data-testid="device-panel-strip" className="space-y-4">
              {/* Статус связи и RSSI */}
              <section
                data-testid="ble-connection-health"
                className="space-y-1.5 rounded-[12px] border border-line bg-surface-2 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Signal className="h-4 w-4 shrink-0 text-sage-bright" aria-hidden="true" />
                    <span className="truncate text-[14px] font-medium text-ink">
                      {ble.status === 'reconnecting'
                        ? `Переподключение (${ble.reconnectAttempt})…`
                        : nativeCore
                          ? 'Нативное BLE-ядро активно'
                          : 'Автоподключение активно'}
                    </span>
                  </div>
                  {typeof ble.rssi === 'number' ? (
                    <span
                      data-testid="ble-rssi-readout"
                      className="font-display tabular-nums shrink-0 text-[13px] font-medium text-accent-bright"
                    >
                      {ble.rssi} дБм
                    </span>
                  ) : null}
                </div>
                <p className="text-[12.5px] leading-snug text-ink-muted">
                  Музыка, динамика и ночные таймеры работают автономно в фоне без зависимости от
                  открытого экрана.
                </p>
              </section>

              {/* Волна 1: Поиск и подключение контроллера */}
              {tabStage >= 1 ? (
                <section className="space-y-2.5" style={{ contain: 'layout style' }}>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="scan-ble-button"
                      onClick={ble.isScanning ? onStopScan : onStartScan}
                      className="btn-primary inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[10px] px-4 text-[14px] font-semibold"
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
                        className="btn-tonal inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[14px] font-medium"
                      >
                        <Unplug className="h-4 w-4" aria-hidden="true" />
                        Отключить
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="enable-demo-button"
                        onClick={onEnableDemo}
                        className="btn-tonal inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[14px] font-medium"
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
                      className="btn-tonal flex h-10 w-full items-center justify-center gap-2 rounded-[10px] text-[13.5px] font-medium"
                    >
                      <Bluetooth className="h-4 w-4" aria-hidden="true" />
                      Подключить через Web Bluetooth
                    </button>
                  ) : null}

                  {ble.lastError ? (
                    <div className="rounded-[10px] bg-terracotta-soft px-3.5 py-2.5 text-[13px] text-terracotta-bright">
                      {ble.lastError}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium text-ink">
                        Показать все BLE-устройства
                      </p>
                      <p className="text-[12.5px] text-ink-muted">
                        Если лента названа нестандартно
                      </p>
                    </div>
                    <ToggleSwitch
                      checked={showAllBle}
                      onChange={() => setShowAllBle((prev) => !prev)}
                      label="Показать все BLE-устройства"
                    />
                  </div>

                  {visibleDevices.length > 0 ? (
                    <ul className="space-y-1.5" data-testid="ble-device-list">
                      {visibleDevices.map((dev) => {
                        const isCurrent = ble.device?.deviceId === dev.deviceId;
                        return (
                          <li key={dev.deviceId}>
                            <button
                              type="button"
                              data-testid={`ble-device-${dev.deviceId}`}
                              onClick={() => onConnectDevice(dev)}
                              className={`pressable flex w-full items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2.5 text-left ${
                                isCurrent
                                  ? 'border-accent/45 bg-accent-soft'
                                  : 'border-line bg-surface-2'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="truncate text-[14px] font-medium text-ink">
                                    {dev.name}
                                  </span>
                                  {dev.detectedProtocol ? (
                                    <span className="shrink-0 text-[12.5px] text-ink-muted">
                                      {dev.detectedProtocol}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="tabular-nums mt-0.5 truncate text-[12px] text-ink-subtle">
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
                      className="space-y-1.5 rounded-[10px] border border-line bg-surface-2 p-3.5 text-[13px] leading-relaxed text-ink-muted"
                    >
                      <div className="flex items-center gap-2 font-medium text-ink">
                        <Info className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
                        <span>Лента не найдена</span>
                      </div>
                      <p>
                        Проверьте питание ленты, включённый Bluetooth и наличие значка Bluetooth или
                        QR-кода на контроллере.
                      </p>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Волна 2: Фоновая работа, батарея и точные ночные таймеры */}
              {tabStage >= 2 ? (
                <section
                  data-testid="background-mode-section"
                  className="space-y-2.5 border-t border-line pt-4"
                  style={{ contain: 'layout style' }}
                >
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                    <h3 className="text-[14.5px] font-semibold text-ink">Фоновая работа и Doze</h3>
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium text-ink">Работать при сворачивании</p>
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

                  <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BatteryCharging
                        className={`h-4 w-4 shrink-0 ${
                          ignoringBatteryOpt ? 'text-sage-bright' : 'text-ink-muted'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium text-ink">Оптимизация батареи</p>
                        <p className="text-[12px] text-ink-muted">
                          {ignoringBatteryOpt
                            ? 'Сняты ограничения Android'
                            : isNativeAndroid()
                              ? 'Снимите для долгой работы ночью'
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
                        className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[8px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                      >
                        Настроить
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Clock
                        className={`h-4 w-4 shrink-0 ${
                          canScheduleExactAlarms ? 'text-sage-bright' : 'text-ink-muted'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium text-ink">Точные ночные таймеры</p>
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
                        className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[8px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                      >
                        Разрешить
                      </button>
                    )}
                  </div>

                  <div
                    data-testid="stream-diagnostics-line"
                    className="tabular-nums flex items-center justify-between gap-2 rounded-[8px] border border-line bg-canvas px-3 py-2 text-[12px] text-ink-muted"
                  >
                    <span className="truncate">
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
                </section>
              ) : null}
            </div>
          ) : null}

          {/* ==================== ВКЛАДКА 2: ЦВЕТ (КАЛИБРОВКА + ТЕЛЕМЕТРИЯ + КАНАЛЫ) ==================== */}
          {activeTab === 'color' ? (
            <div data-testid="device-panel-color" className="space-y-4">
              {/* Живая телеметрия байтов, уходящих прямо сейчас на ленту + сброс в 1 тап */}
              {liveBlePreview ? (
                <section
                  data-testid="live-ble-telemetry"
                  className="flex items-center justify-between gap-3 rounded-[12px] border border-line bg-surface-2 px-3.5 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="h-5 w-5 shrink-0 rounded-full ring-1 ring-line-strong"
                      style={{ backgroundColor: rgbToHex(currentColor) }}
                    />
                    <div className="min-w-0">
                      <p className="text-[11.5px] text-ink-muted">Уходит на ленту сейчас</p>
                      <p
                        data-testid="live-ble-bytes"
                        className="tabular-nums whitespace-nowrap text-[12.5px] font-semibold text-ink"
                      >
                        R:{liveBlePreview.effectiveRgb.r} · G:{liveBlePreview.effectiveRgb.g} · B:
                        {liveBlePreview.effectiveRgb.b} · {liveBlePreview.hardwareBrightness}%
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="reset-calibration-button"
                    disabled={!isCalibrationModified}
                    onClick={onResetCalibration}
                    className="pressable inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-[8px] border border-line bg-canvas px-2.5 text-[12px] font-medium text-ink disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Сбросить</span>
                  </button>
                </section>
              ) : null}

              {/* Профиль диодов и баланс R/G/B */}
              <section className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-semibold text-ink">Профиль и баланс R/G/B</h3>
                </div>

                <div
                  role="tablist"
                  aria-label="Профиль калибровки светодиодов"
                  className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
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
                <p className="text-[12.5px] leading-snug text-ink-muted">
                  {activeProfileMeta.description}
                </p>

                {tabStage >= 1 ? (
                  <div
                    className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3.5"
                    style={{ contain: 'layout style' }}
                  >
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
                            className="w-[78px] shrink-0 text-[13px] font-medium text-ink"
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
                            className="h-1.5 flex-1 cursor-pointer accent-accent"
                          />
                          <span className="tabular-nums w-10 shrink-0 text-right text-[13px] font-medium text-ink-muted">
                            {val}%
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>

              {/* Волна 2: Пропорциональный порог зажигания G/B (0..15) + 3 теста */}
              {tabStage >= 2 ? (
                <section
                  data-testid="turn-on-floor-section"
                  className="space-y-2.5 rounded-[12px] border border-line bg-surface-2 p-3.5"
                  style={{ contain: 'layout style' }}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[13.5px] font-medium text-ink">Порог зажигания (20 м)</p>
                    <span className="tabular-nums text-[12px] text-ink-muted">
                      G {floorG} · B {floorB}
                    </span>
                  </div>

                  <PrecisionSlider
                    label="Зелёный (G)"
                    value={floorG}
                    min={MIN_TURN_ON_FLOOR}
                    max={MAX_TURN_ON_FLOOR}
                    step={1}
                    formatValue={(v) => `${Math.round(v)}`}
                    testId="turn-on-floor-g-slider"
                    onDrag={(v) => onChangeTurnOnFloors(Math.round(v), floorB)}
                    onCommit={(v) => onChangeTurnOnFloors(Math.round(v), floorB)}
                  />

                  <PrecisionSlider
                    label="Синий (B)"
                    value={floorB}
                    min={MIN_TURN_ON_FLOOR}
                    max={MAX_TURN_ON_FLOOR}
                    step={1}
                    formatValue={(v) => `${Math.round(v)}`}
                    testId="turn-on-floor-b-slider"
                    onDrag={(v) => onChangeTurnOnFloors(floorG, Math.round(v))}
                    onCommit={(v) => onChangeTurnOnFloors(floorG, Math.round(v))}
                  />

                  <div
                    data-testid="turn-on-test-presets"
                    className="grid grid-cols-3 gap-1.5 pt-0.5"
                  >
                    {TURN_ON_TEST_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`test-preset-${preset.id}`}
                        aria-label={`Тест: ${preset.label}`}
                        onClick={() =>
                          onTestCalibrationPreset(preset.color, preset.brightness, preset.label)
                        }
                        className="pressable flex h-11 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[8px] border border-line bg-canvas px-1.5 text-center"
                      >
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium leading-none text-ink">
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: preset.dot }}
                          />
                          <span>{preset.name}</span>
                        </span>
                        <span className="tabular-nums text-[10.5px] leading-none text-ink-muted">
                          {preset.brightness}%
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {/* Волна 3: Порядок каналов и режим яркости в статике */}
              {tabStage >= 3 ? (
                <section
                  className="space-y-3.5 border-t border-line pt-4"
                  style={{ contain: 'layout style' }}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <SlidersHorizontal
                          className="h-4 w-4 text-accent-bright"
                          aria-hidden="true"
                        />
                        <h3 className="text-[14px] font-semibold text-ink">Порядок каналов</h3>
                      </div>
                      <span className="font-display tabular-nums text-[13px] font-medium text-accent-bright">
                        {channelOrder}
                      </span>
                    </div>
                    <div
                      role="tablist"
                      aria-label="Калибровка порядка каналов RGB"
                      className="grid grid-cols-3 gap-px overflow-hidden rounded-[10px] border border-line bg-line"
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
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-[13.5px] font-medium text-ink">Яркость в статике</p>
                    <div
                      role="tablist"
                      aria-label="Режим яркости в статике"
                      data-testid="static-dimming-switch"
                      className="grid grid-cols-2 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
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
                            className={`pressable flex h-9 cursor-pointer items-center justify-center text-[13px] ${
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
                  </div>
                </section>
              ) : null}

              {/* Волна 4: Плавность потока, плавная смена цвета и диагностика протокола */}
              {tabStage >= 4 ? (
                <section className="space-y-3.5" style={{ contain: 'layout style' }}>
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-[13.5px] font-medium text-ink">Плавность потока</p>
                      <span
                        data-testid="stream-smoothness-readout"
                        className="tabular-nums text-[12px] text-accent-bright"
                      >
                        {ble.adaptiveIntervalMs} мс · ~
                        {Math.round(1000 / Math.max(16, ble.adaptiveIntervalMs))} Гц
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
                            className={`pressable flex h-9 cursor-pointer items-center justify-center text-[13px] ${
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
                      {SMOOTHNESS_OPTIONS.find((o) => o.id === streamSmoothness)?.hint}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-[13.5px] font-medium text-ink">Плавная смена цвета</p>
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
                            className={`pressable flex h-9 cursor-pointer items-center justify-center text-[13px] ${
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

                  <details
                    open={diagOpen}
                    onToggle={(e) => setDiagOpen(e.currentTarget.open)}
                    className="disclosure rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5 text-[13px] text-ink-muted"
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
                          className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] border border-line bg-line"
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
                          className="tabular-nums rounded-[8px] border border-line bg-canvas px-3 py-2 text-[12.5px] text-ink-muted"
                        >
                          Пакет ({ble.protocol}):{' '}
                          <span className="font-medium text-ink">{previewPacketHex}</span>
                        </p>
                      </div>
                    ) : null}
                  </details>
                </section>
              ) : null}
            </div>
          ) : null}

          {/* ==================== ВКЛАДКА 3: ОРЕОЛ (ТЕМА + ВИБРО + OTA) ==================== */}
          {activeTab === 'app' ? (
            <div data-testid="device-panel-app" className="space-y-4">
              {/* Оформление приложения */}
              <section className="space-y-2">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-semibold text-ink">Оформление</h3>
                </div>
                <div
                  role="tablist"
                  aria-label="Тема оформления Ореол"
                  data-testid="settings-theme-switch"
                  className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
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

              {/* Тактильный отклик */}
              <section className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3">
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

              {/* Обновления внутри приложения (OTA) */}
              <section
                data-testid="ota-update-section"
                className="space-y-2.5 rounded-[12px] border border-line bg-surface-2 p-3.5"
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-accent-soft text-accent-bright">
                      <ArrowUpCircle className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-ink tabular-nums">
                        {availableUpdate
                          ? `Доступна v${availableUpdate.version}`
                          : `Ореол v${runningVersion}`}
                      </p>
                      <p className="text-[12.5px] text-ink-muted">Обновление прямо в приложении</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="check-updates-button"
                    disabled={checkingUpdate}
                    onClick={() => void handleCheckUpdates()}
                    className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-semibold disabled:opacity-60 ${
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
                    className="rounded-[8px] border border-line bg-canvas px-3 py-2 text-[13px] text-ink-muted"
                  >
                    {updateNote}
                  </p>
                ) : null}
              </section>
            </div>
          ) : null}
        </div>
      )}
    </ModalDialog>
  );
});
