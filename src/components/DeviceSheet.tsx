import {
  AlarmClock,
  ArrowUpCircle,
  BatteryCharging,
  Bluetooth,
  BluetoothSearching,
  Check,
  Info,
  Layers,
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
import type { AudioEngineSnapshot, AudioStreamHealth } from '../audio/types';
import { CHANNEL_ORDERS } from '../ble/channelOrder';
import {
  CALIBRATION_PROFILES,
  calibrateRgbForLed,
  DEFAULT_CALIBRATION_CONFIG,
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
import { type AppUpdateInfo, checkForAppUpdate } from '../storage/updater';
import { PrecisionSlider } from './PrecisionSlider';

interface DeviceSheetProps {
  open: boolean;
  onClose: () => void;
  ble: BleStateSnapshot;
  audio: AudioEngineSnapshot;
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
  onUpdateFound: (info: AppUpdateInfo, currentVersion: string) => void;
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
  onTestCalibrationPreset: (color: RgbColor, brightness: number, label: string) => void;
  onChangeStaticDimming: (mode: StaticDimmingMode) => void;
  onChangeTransitionSpeed: (speed: TransitionSpeedMode) => void;
  onChangeStreamSmoothness: (mode: StreamSmoothnessMode) => void;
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
    hint: 'Рекомендуется (20 м) · шаг 1/255 и точная компенсация порога G/B на 1–100%',
  },
  {
    id: 'hardware',
    label: 'Регистр BR',
    hint: 'Аппаратный регистр контроллера с предкомпенсацией порога и адаптивным BR',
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
  { id: 'smooth', label: 'Мягко' },
  { id: 'fast', label: 'Быстро' },
  { id: 'instant', label: 'Мгновенно' },
] as const;

const SMOOTHNESS_OPTIONS: readonly { id: StreamSmoothnessMode; label: string; hint: string }[] = [
  { id: 'standard', label: '20 Гц', hint: 'Стандарт (50 мс) · максимальный запас для любых чипов' },
  { id: 'ultra', label: '30 Гц', hint: 'Ультра (32 мс) · атомарный жидкий перелив' },
  {
    id: 'adaptive',
    label: 'Макс',
    hint: 'Адаптивно (до 35 Гц) · автоподстройка под скорость GATT',
  },
] as const;

const BALANCE_CHANNELS: readonly { key: keyof LedRgbBalance; label: string; dot: string }[] = [
  { key: 'r', label: 'Красный R', dot: '#FF4B42' },
  { key: 'g', label: 'Зелёный G', dot: '#39D97A' },
  { key: 'b', label: 'Синий B', dot: '#4287FF' },
] as const;

const STREAM_STATUS_LABELS: Record<AudioStreamHealth, string> = {
  idle: 'ожидание',
  active: 'активен',
  silent: 'тишина',
  restarting: 'автоперезапуск',
};

/**
 * Архитектурная шторка ленты и настроек v1.6.0 (Monolith Dial):
 * — Единый язык 1px hairline-секций, нативное ядро Android + точные будильники Doze + OTA.
 */
export const DeviceSheet = memo(function DeviceSheet({
  open,
  onClose,
  ble,
  audio,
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
  onTestCalibrationPreset,
  onChangeStaticDimming,
  onChangeTransitionSpeed,
  onChangeStreamSmoothness,
  onToggleHaptics,
  onToggleBackgroundMode,
  onRequestIgnoreBatteryOpt,
  onRequestExactAlarms,
}: DeviceSheetProps) {
  const [showAllBle, setShowAllBle] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [mountStage, setMountStage] = useState<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8>(0);

  // Поэтапное монтирование и размонтирование по 1 лёгкой секции (0 Long Tasks при 4× CPU)
  useEffect(() => {
    if (!open) {
      const u1 = window.setTimeout(
        () => setMountStage((prev) => Math.min(prev, 6) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8),
        195,
      );
      const u2 = window.setTimeout(
        () => setMountStage((prev) => Math.min(prev, 4) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8),
        245,
      );
      const u3 = window.setTimeout(
        () => setMountStage((prev) => Math.min(prev, 3) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8),
        295,
      );
      const u4 = window.setTimeout(
        () => setMountStage((prev) => Math.min(prev, 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8),
        345,
      );
      const u5 = window.setTimeout(() => {
        setMountStage(0);
        setDiagOpen(false);
      }, 395);
      return () => {
        window.clearTimeout(u1);
        window.clearTimeout(u2);
        window.clearTimeout(u3);
        window.clearTimeout(u4);
        window.clearTimeout(u5);
      };
    }
    const t1 = window.setTimeout(() => setMountStage(1), 90);
    const t2 = window.setTimeout(() => setMountStage(2), 140);
    const t3 = window.setTimeout(() => setMountStage(3), 190);
    const t4 = window.setTimeout(() => setMountStage(4), 240);
    const t5 = window.setTimeout(() => setMountStage(5), 290);
    const t6 = window.setTimeout(() => setMountStage(6), 340);
    const t7 = window.setTimeout(() => setMountStage(7), 390);
    const t8 = window.setTimeout(() => setMountStage(8), 440);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
      window.clearTimeout(t5);
      window.clearTimeout(t6);
      window.clearTimeout(t7);
      window.clearTimeout(t8);
    };
  }, [open]);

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
  const previewPacketHex = useMemo(() => {
    if (!diagOpen) return '';
    const calibratedPreview = calibrateRgbForLed(currentColor, calibration);
    return bytesToHex(buildColorPacket(ble.protocol, calibratedPreview, brightness, channelOrder));
  }, [diagOpen, currentColor, calibration, ble.protocol, brightness, channelOrder]);
  const activeProfileMeta =
    CALIBRATION_PROFILES.find((p) => p.id === calibration.profile) ?? CALIBRATION_PROFILES[0];
  const floorG = calibration.turnOnFloorG ?? DEFAULT_TURN_ON_FLOOR_G;
  const floorB = calibration.turnOnFloorB ?? DEFAULT_TURN_ON_FLOOR_B;
  const balanceModified =
    calibration.balance.r !== 100 ||
    calibration.balance.g !== 100 ||
    calibration.balance.b !== 100 ||
    floorG !== DEFAULT_TURN_ON_FLOOR_G ||
    floorB !== DEFAULT_TURN_ON_FLOOR_B;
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
        <div className="space-y-5">
          {/* Статус удержания связи и RSSI */}
          <section
            data-testid="ble-connection-health"
            className="space-y-1.5 rounded-[10px] border border-line bg-surface-2 p-3.5"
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

          {/* Волна 1: Подключение и сканер (монтируется на +65 мс, чтобы 1-й кадр showModal был сверхлёгким) */}
          {mountStage >= 1 ? (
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
                  <p className="text-[13.5px] font-medium text-ink">Показать все BLE-устройства</p>
                  <p className="text-[12.5px] text-ink-muted">Если лента названа нестандартно</p>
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
                    Проверьте питание ленты, включённый Bluetooth и наличие значка Bluetooth или QR
                    на блоке контроллера. Если контроллер работает только от ИК-пульта, по Bluetooth
                    он не появится.
                  </p>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Волна 2: Калибровка профилей и плавности */}
          {mountStage >= 2 ? (
            <section
              data-testid="grisard-calibration-section"
              className="space-y-3 border-t border-line pt-4"
              style={{ contain: 'layout style' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-semibold text-ink">Калибровка RGB-ленты</h3>
                </div>
                {balanceModified ? (
                  <button
                    type="button"
                    data-testid="reset-rgb-balance"
                    onClick={() => {
                      onChangeCalibrationBalance({ ...DEFAULT_CALIBRATION_CONFIG.balance });
                      onChangeTurnOnFloors(DEFAULT_TURN_ON_FLOOR_G, DEFAULT_TURN_ON_FLOOR_B);
                    }}
                    className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent-bright"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    Сброс
                  </button>
                ) : null}
              </div>

              <div
                role="tablist"
                aria-label="Профиль диодов ленты"
                className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-surface-2"
              >
                {CALIBRATION_PROFILES.map((prof) => {
                  const active = calibration.profile === prof.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`calibration-profile-${prof.id}`}
                      onClick={() => onChangeCalibrationProfile(prof.id)}
                      className={`pressable flex h-10 cursor-pointer items-center justify-center px-2 text-[13.5px] ${
                        active
                          ? 'bg-accent-soft font-semibold text-accent-bright'
                          : 'font-normal text-ink'
                      }`}
                    >
                      {prof.shortLabel}
                    </button>
                  );
                })}
              </div>

              <p className="text-[12.5px] leading-snug text-ink-muted">
                {activeProfileMeta.description}
              </p>

              {/* Волна 3: 3 нативных range-слайдера R/G/B (выделено в отдельную волну для 0 Long Tasks) */}
              {mountStage >= 3 ? (
                <div
                  className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3.5"
                  style={{ contain: 'layout style' }}
                >
                  {BALANCE_CHANNELS.map((ch) => {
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
                          className="w-[74px] shrink-0 text-[13px] font-medium text-ink"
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

              {/* Волна 4: Порог зажигания (20 м) — изолированная лёгкая волна */}
              {mountStage >= 4 ? (
                <div
                  data-testid="turn-on-floor-section"
                  className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3.5"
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
                </div>
              ) : null}

              {/* Волна 5: Яркость в статике, плавность потока и смена цвета */}
              {mountStage >= 5 ? (
                <div className="space-y-3" style={{ contain: 'layout style' }}>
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
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Волна 6: Порядок каналов RGB */}
          {mountStage >= 6 ? (
            <section
              className="space-y-2.5 border-t border-line pt-4"
              style={{
                contain: 'layout style',
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 160px',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-semibold text-ink">Порядок каналов</h3>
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

          {/* Волна 7: Фоновая работа и Doze-таймеры */}
          {mountStage >= 7 ? (
            <section
              data-testid="background-mode-section"
              className="space-y-2.5 border-t border-line pt-4"
              style={{
                contain: 'layout style',
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 280px',
              }}
            >
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                <h3 className="text-[14.5px] font-semibold text-ink">Фоновая работа и Doze</h3>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-ink">Работать при сворачивании</p>
                  <p className="mt-0.5 text-[12.5px] leading-snug text-ink-muted">
                    Автономный Java-сервис для музыки, динамики и таймеров с погашенным экраном
                  </p>
                </div>
                <ToggleSwitch
                  checked={backgroundModeEnabled}
                  onChange={onToggleBackgroundMode}
                  label="Работать при сворачивании"
                  testId="background-mode-toggle"
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <BatteryCharging
                    className={`h-4 w-4 shrink-0 ${
                      ignoringBatteryOpt === true ? 'text-sage-bright' : 'text-accent-bright'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-ink">
                      {ignoringBatteryOpt === true
                        ? 'Ограничения батареи сняты'
                        : 'Оптимизация батареи Android'}
                    </p>
                    <p className="text-[12px] leading-snug text-ink-muted">
                      {ignoringBatteryOpt === true
                        ? 'Система не остановит фоновый сервис'
                        : 'Защищает фоновую музыку от сна системы'}
                    </p>
                  </div>
                </div>
                {ignoringBatteryOpt === true ? (
                  <span
                    data-testid="battery-optimization-ok"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-sage-soft text-sage-bright"
                  >
                    <Check className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="battery-optimization-button"
                    onClick={onRequestIgnoreBatteryOpt}
                    className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[8px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                  >
                    Снять ограничения
                  </button>
                )}
              </div>

              {/* Точные ночные будильники (Android 12–16 SCHEDULE_EXACT_ALARM) */}
              <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AlarmClock
                    className={`h-4 w-4 shrink-0 ${
                      canScheduleExactAlarms === true ? 'text-sage-bright' : 'text-accent-bright'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-ink">
                      {canScheduleExactAlarms === true
                        ? 'Точные таймеры разрешены'
                        : 'Точные ночные таймеры'}
                    </p>
                    <p className="text-[12px] leading-snug text-ink-muted">
                      {canScheduleExactAlarms === true
                        ? 'Таймер и расписание пробивают Doze Mode'
                        : 'Для гарантированного выключения ночью'}
                    </p>
                  </div>
                </div>
                {canScheduleExactAlarms === true ? (
                  <span
                    data-testid="exact-alarms-ok"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-sage-soft text-sage-bright"
                  >
                    <Check className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="exact-alarms-button"
                    onClick={onRequestExactAlarms}
                    className="btn-tonal inline-flex h-9 shrink-0 items-center justify-center rounded-[8px] bg-surface px-3 text-[12.5px] font-semibold text-ink"
                  >
                    Разрешить
                  </button>
                )}
              </div>

              {/* Компактная 1-строчная диагностика живого ядра, потока и BLE */}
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

          {/* Волна 8: Виброотклик и OTA-обновления */}
          {mountStage >= 8 ? (
            <div
              className="space-y-4"
              style={{
                contain: 'layout style',
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 160px',
              }}
            >
              {/* Виброотклик */}
              <section
                className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3.5 py-3"
                style={{ contain: 'layout style' }}
              >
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
                className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3.5"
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
