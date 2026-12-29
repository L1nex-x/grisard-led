import {
  ArrowUpCircle,
  Bluetooth,
  BluetoothSearching,
  Check,
  Download,
  Info,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Unplug,
  Vibrate,
} from 'lucide-react';
import { memo, useState } from 'react';
import { CHANNEL_ORDERS } from '../ble/channelOrder';
import { buildColorPacket, bytesToHex, PROTOCOL_LIST } from '../ble/protocols';
import type {
  BleDeviceInfo,
  BleStateSnapshot,
  ChannelOrder,
  ProtocolSelection,
  RgbColor,
} from '../ble/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { ToggleSwitch } from '../design-system/ToggleSwitch';
import {
  type AppUpdateInfo,
  checkForAppUpdate,
  GITHUB_LATEST_RELEASE_URL,
} from '../storage/updater';
import { isNativeAndroid } from '../utils/native';

interface DeviceSheetProps {
  open: boolean;
  onClose: () => void;
  ble: BleStateSnapshot;
  currentColor: RgbColor;
  brightness: number;
  channelOrder: ChannelOrder;
  protocolOverride: ProtocolSelection;
  hapticsEnabled: boolean;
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
  onToggleHaptics: () => void;
}

export const DeviceSheet = memo(function DeviceSheet({
  open,
  onClose,
  ble,
  currentColor,
  brightness,
  channelOrder,
  protocolOverride,
  hapticsEnabled,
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
  onToggleHaptics,
}: DeviceSheetProps) {
  const [showAllBle, setShowAllBle] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);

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

  const visibleDevices = showAllBle ? ble.scanResults : ble.scanResults.filter((d) => d.isKnownLed);

  const previewPacketHex = bytesToHex(
    buildColorPacket(ble.protocol, currentColor, brightness, channelOrder),
  );

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Лента и калибровка"
      subtitle={
        ble.device
          ? `${ble.isDemo ? 'Демо' : 'Подключено'}: ${ble.device.name} (${ble.protocol})`
          : 'Выберите Bluetooth-контроллер ленты'
      }
    >
      {() => (
        <div className="space-y-5">
          {/* Блок подключения и сканера */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="scan-ble-button"
                onClick={ble.isScanning ? onStopScan : onStartScan}
                className="btn-primary inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full px-4 text-[13.5px] font-semibold"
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
                  className="btn-subtle inline-flex h-10 items-center justify-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold"
                >
                  <Unplug className="h-4 w-4" aria-hidden="true" />
                  Отключить
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="enable-demo-button"
                  onClick={onEnableDemo}
                  className="btn-subtle inline-flex h-10 items-center justify-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold"
                >
                  <Radio className="h-4 w-4" aria-hidden="true" />
                  Демо-режим
                </button>
              )}
            </div>

            {ble.webBluetoothAvailable ? (
              <button
                type="button"
                onClick={onConnectWebBluetooth}
                className="btn-outline flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13.5px] font-semibold"
              >
                <Bluetooth className="h-4 w-4" aria-hidden="true" />
                Подключить через Web Bluetooth
              </button>
            ) : null}

            {ble.lastError ? (
              <div className="rounded-2xl border border-terracotta/40 bg-terracotta-soft px-3.5 py-2.5 text-[13px] text-terracotta-bright">
                {ble.lastError}
              </div>
            ) : null}

            {/* Тумблер «Показать все BLE-устройства» */}
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-raised/65 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-ink">Показать все BLE-устройства</p>
                <p className="text-[12.5px] text-ink-muted">Если контроллер назван нестандартно</p>
              </div>
              <ToggleSwitch
                checked={showAllBle}
                onChange={() => setShowAllBle((prev) => !prev)}
                label="Показать все BLE-устройства"
              />
            </div>

            {/* Список найденных устройств */}
            {visibleDevices.length > 0 ? (
              <ul className="space-y-2" data-testid="ble-device-list">
                {visibleDevices.map((dev) => {
                  const isCurrent = ble.device?.deviceId === dev.deviceId;
                  return (
                    <li key={dev.deviceId}>
                      <button
                        type="button"
                        data-testid={`ble-device-${dev.deviceId}`}
                        onClick={() => onConnectDevice(dev)}
                        className={`pressable flex w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 text-left ${
                          isCurrent
                            ? 'border-accent/60 bg-accent-soft'
                            : 'border-line bg-surface-raised/50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[14px] font-semibold text-ink">
                              {dev.name}
                            </span>
                            {dev.detectedProtocol ? (
                              <span className="shrink-0 text-[12px] font-medium text-ink-muted">
                                {dev.detectedProtocol}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-ink-subtle tabular-nums">
                            {dev.deviceId}
                            {typeof dev.rssi === 'number' ? ` · ${dev.rssi} дБм` : ''}
                          </p>
                        </div>
                        {isCurrent ? (
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-on">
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
              /* Честная диагностика, если лента не найдена (включая задел под ИК-ленту) */
              <div
                data-testid="ble-not-found-hint"
                className="space-y-1.5 rounded-2xl border border-line bg-surface-raised/60 p-3.5 text-[13px] leading-relaxed text-ink-muted"
              >
                <div className="flex items-center gap-2 font-semibold text-ink">
                  <Info className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
                  <span>Лента не найдена</span>
                </div>
                <p>
                  Проверьте, что лента подключена к питанию, на телефоне включён Bluetooth, а на
                  блоке контроллера есть значок Bluetooth или QR-код приложения. Если контроллер
                  работает только от ИК-пульта, по Bluetooth он не появится.
                </p>
              </div>
            ) : null}

            {/* Компактная подсказка про ИК-версию всегда под рукой */}
            {visibleDevices.length > 0 ? (
              <details className="disclosure rounded-2xl border border-line px-3.5 py-2.5 text-[13px] text-ink-muted">
                <summary className="flex items-center justify-between gap-2 font-semibold text-ink-muted">
                  <span>Не видите свою ленту Grisard?</span>
                  <Info className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
                </summary>
                <p className="mt-2 leading-relaxed">
                  Проверьте питание ленты, включённый Bluetooth и наличие значка Bluetooth или QR на
                  белом блоке контроллера. Если на контроллере только ИК-датчик под пульт, по
                  Bluetooth она не определяется.
                </p>
              </details>
            ) : null}
          </section>

          {/* Калибровка порядка каналов RGB (в 1 тап) */}
          <section className="space-y-2.5 border-t border-line pt-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-accent-bright" aria-hidden="true" />
                <h3 className="text-[14px] font-semibold text-ink">Порядок каналов RGB</h3>
              </div>
              <span className="tabular-nums text-[12.5px] font-semibold text-accent-bright">
                {channelOrder}
              </span>
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Если нажимаете зелёный, а горит синий или красный, переключите раскладку каналов:
            </p>
            <fieldset className="m-0 grid grid-cols-3 gap-2 border-0 p-0">
              <legend className="sr-only">Калибровка порядка каналов RGB</legend>
              {CHANNEL_ORDERS.map((order) => {
                const active = channelOrder === order;
                return (
                  <label
                    key={order}
                    data-testid={`channel-order-${order}`}
                    className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-xl border text-[13.5px] font-semibold tabular-nums has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                      active
                        ? 'border-accent/60 bg-accent-soft text-accent-bright'
                        : 'border-line bg-surface-raised/55 text-ink'
                    }`}
                  >
                    <input
                      type="radio"
                      name="channel-order"
                      value={order}
                      checked={active}
                      onChange={() => onChangeChannelOrder(order)}
                      className="sr-only"
                    />
                    <span>{order}</span>
                  </label>
                );
              })}
            </fieldset>
            <p
              data-testid="packet-preview-hex"
              className="rounded-xl bg-canvas/70 px-3 py-2 text-[12px] text-ink-muted tabular-nums"
            >
              Пакет цвета: <span className="font-semibold text-ink">{previewPacketHex}</span>
            </p>
          </section>

          {/* Выбор протокола контроллера */}
          <section className="space-y-2.5 border-t border-line pt-4">
            <h3 className="text-[14px] font-semibold text-ink">Протокол контроллера</h3>
            <fieldset className="m-0 grid grid-cols-2 gap-2 border-0 p-0">
              <legend className="sr-only">Протокол контроллера</legend>
              {(
                [
                  { id: 'auto' as const, label: 'Авто' },
                  ...PROTOCOL_LIST.map((p) => ({ id: p.id, label: p.shortLabel })),
                ] as const
              ).map((item) => {
                const active = protocolOverride === item.id;
                return (
                  <label
                    key={item.id}
                    data-testid={`protocol-${item.id}`}
                    className={`pressable flex h-10 cursor-pointer items-center justify-center rounded-xl border px-3 text-[13px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright ${
                      active
                        ? 'border-accent/60 bg-accent-soft text-accent-bright'
                        : 'border-line bg-surface-raised/55 text-ink'
                    }`}
                  >
                    <input
                      type="radio"
                      name="protocol-override"
                      value={item.id}
                      checked={active}
                      onChange={() => onChangeProtocol(item.id)}
                      className="sr-only"
                    />
                    <span>{item.label}</span>
                  </label>
                );
              })}
            </fieldset>
          </section>

          {/* Виброотклик */}
          <section className="flex items-center justify-between gap-3 border-t border-line pt-4">
            <div className="flex items-center gap-2.5">
              <Vibrate className="h-4 w-4 text-accent-bright" aria-hidden="true" />
              <span className="text-[14px] font-semibold text-ink">Тактильный отклик</span>
            </div>
            <ToggleSwitch
              checked={hapticsEnabled}
              onChange={onToggleHaptics}
              label="Тактильный отклик"
            />
          </section>

          {/* Версия и OTA / APK обновления (по схеме «Формы») */}
          <section
            data-testid="ota-update-section"
            className="space-y-2.5 border-t border-line pt-4"
          >
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-bright">
                  <ArrowUpCircle className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-semibold text-ink tabular-nums">
                    {availableUpdate
                      ? `Доступна v${availableUpdate.version}`
                      : `Grisard LED v${runningVersion}`}
                  </p>
                  <p className="text-[12px] text-ink-muted">
                    {isNativeAndroid() ? 'OTA-обновления и APK' : 'Релизы и Android APK'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="check-updates-button"
                disabled={checkingUpdate}
                onClick={() => void handleCheckUpdates()}
                className="btn-subtle inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold disabled:opacity-60"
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
                className="rounded-xl bg-surface-raised/65 px-3 py-2 text-[12.5px] text-ink-muted"
              >
                {updateNote}
              </p>
            ) : null}

            <a
              href={availableUpdate?.apkUrl ?? GITHUB_LATEST_RELEASE_URL}
              target="_blank"
              rel="noreferrer"
              data-testid="download-apk-link"
              className="btn-outline flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13px] font-semibold text-ink-muted"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {availableUpdate
                ? `Скачать Grisard-LED-v${availableUpdate.version}.apk`
                : 'Скачать Android APK (GitHub Releases)'}
            </a>
          </section>
        </div>
      )}
    </ModalDialog>
  );
});
