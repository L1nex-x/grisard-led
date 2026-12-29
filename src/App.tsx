import { Gauge, MoonStar, SunMedium } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { audioEngine } from './audio/AudioEngine';
import type { MusicPaletteId, MusicSubMode } from './audio/types';
import { bleManager } from './ble/BleManager';
import type {
  BleDeviceInfo,
  ChannelOrder,
  ProtocolSelection,
  RgbColor,
  StripMode,
} from './ble/types';
import { ColorSwatches } from './components/ColorSwatches';
import { DeviceSheet } from './components/DeviceSheet';
import { ModeStrip } from './components/ModeStrip';
import { MusicPanel } from './components/MusicPanel';
import { RgbColorWheel } from './components/RgbColorWheel';
import { SceneStrip } from './components/SceneStrip';
import { TactileSlider } from './components/TactileSlider';
import { TimerSheet } from './components/TimerSheet';
import { TopBar } from './components/TopBar';
import { UpdateSheet } from './components/UpdateSheet';
import { findMatchingScene, type ScenePreset } from './data/scenes';
import { ToggleSwitch } from './design-system/ToggleSwitch';
import { loadPersistedState, type PersistedAppState, savePersistedState } from './storage/storage';
import { APP_VERSION, type AppUpdateInfo, checkForAppUpdate } from './storage/updater';
import { applyRootThemeAndAccent, describeRgbColor, hexToRgb, rgbToHex } from './utils/colorMath';
import {
  isNativeAndroid,
  registerAndroidBackHandler,
  syncNativeStatusBar,
  triggerHaptic,
} from './utils/native';

const NIGHTLIGHT_FADE_MS = 15 * 60 * 1000;

export default function App() {
  const [state, setState] = useState<PersistedAppState>(() => loadPersistedState());
  const ble = useSyncExternalStore(bleManager.subscribe, bleManager.getSnapshot);
  const audio = useSyncExternalStore(audioEngine.subscribe, audioEngine.getSnapshot);

  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  // Встроенная проверка обновлений (GitHub Pages OTA + GitHub Releases APK)
  const [runningVersion, setRunningVersion] = useState(APP_VERSION);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateSheetTarget, setUpdateSheetTarget] = useState<AppUpdateInfo | null>(null);

  // Таймер выключения + опциональное плавное затухание «Ночника» (15 мин)
  const [timerPresetMinutes, setTimerPresetMinutes] = useState<number>(0);
  const [timerEndAt, setTimerEndAt] = useState<number | null>(null);
  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(null);
  const [nightlightFadeActive, setNightlightFadeActive] = useState<boolean>(false);
  const fadeStartBrightnessRef = useRef<number>(10);
  const fadeStartAtRef = useRef<number>(0);

  // Актуальные refs для 0-rerender колбэков драга на 120 Гц
  const stateRef = useRef(state);
  stateRef.current = state;
  const toastTimerRef = useRef<number | null>(null);
  const prevModeRef = useRef<StripMode>(state.mode);

  const showToast = useCallback((message: string) => {
    setToastText(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastText(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      audioEngine.stop();
    };
  }, []);

  // Синхронизация конфигурации BLE-движка
  useEffect(() => {
    bleManager.setConfig({
      channelOrder: state.channelOrder,
      protocolOverride: state.protocolOverride,
    });
  }, [state.channelOrder, state.protocolOverride]);

  // Синхронизация параметров аудио-движка
  useEffect(() => {
    audioEngine.setSubMode(state.musicSubMode);
    audioEngine.setPalette(state.musicPalette);
    audioEngine.setSensitivity(state.musicSensitivity);
    audioEngine.updateRuntimeParams({
      baseColor: state.color,
      baseBrightness: state.brightness,
      customPaletteColors: state.customSwatches.map((s) => hexToRgb(s.hex)),
    });
  }, [
    state.musicSubMode,
    state.musicPalette,
    state.musicSensitivity,
    state.color,
    state.brightness,
    state.customSwatches,
  ]);

  // Жизненный цикл музыкального режима (запуск/остановка микрофона и WakeLock + чистый возврат статики)
  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = state.mode;

    if (state.mode === 'music' && state.power) {
      // Переводим контроллер в статический RGB-канал, а движок запускаем на следующем кадре (0 Long Tasks на клике)
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
      const startRaf = window.requestAnimationFrame(() => {
        void audioEngine.start(ble.isDemo);
      });
      return () => {
        window.cancelAnimationFrame(startRaf);
      };
    }

    audioEngine.stop();

    if (prevMode === 'music' && state.mode === 'static' && state.power) {
      bleManager.resetMusicDeadband();
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
      bleManager.sendBrightness(stateRef.current.color, stateRef.current.brightness, true);
    }
  }, [state.mode, state.power, ble.isDemo]);

  // Синхронизация темы, OKLCH-акцента и статус-бара Android (только на коммите, никогда в драге)
  useEffect(() => {
    applyRootThemeAndAccent(state.theme, state.color, state.power);
    void syncNativeStatusBar(state.theme);
  }, [state.theme, state.color, state.power]);

  // Отложенное сохранение в localStorage (не блокирует 120 Гц кадр нажатия) + flush при сворачивании
  useEffect(() => {
    const timer = window.setTimeout(() => {
      savePersistedState(state);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    const flushState = () => savePersistedState(stateRef.current);
    window.addEventListener('pagehide', flushState);
    return () => window.removeEventListener('pagehide', flushState);
  }, []);

  // Тихое автоподключение к последней сохранённой ленте при запуске
  useEffect(() => {
    void bleManager.autoConnectLastDevice(stateRef.current.lastDevice);
  }, []);

  // Тихая фоновая проверка обновлений (пропускаем на localhost/127.0.0.1, чтобы не шуметь в превью)
  useEffect(() => {
    const isLocalPreview =
      !isNativeAndroid() &&
      typeof window !== 'undefined' &&
      (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
    if (isLocalPreview) return;

    const timer = window.setTimeout(() => {
      void checkForAppUpdate(false).then((res) => {
        setRunningVersion(res.currentVersion);
        if (res.update) {
          setAvailableUpdate(res.update);
        }
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  // Запоминание последнего подключённого устройства
  useEffect(() => {
    if (!ble.device || ble.status !== 'connected') return;
    const nextRef = {
      deviceId: ble.device.deviceId,
      name: ble.device.name,
      protocol: ble.protocol,
    };
    setState((prev) => {
      if (
        prev.lastDevice?.deviceId === nextRef.deviceId &&
        prev.lastDevice?.protocol === nextRef.protocol &&
        prev.lastDevice?.name === nextRef.name
      ) {
        return prev;
      }
      return { ...prev, lastDevice: nextRef };
    });
  }, [ble.device, ble.status, ble.protocol]);

  // Перехват системной кнопки «Назад» Android для закрытия открытой шторки
  useEffect(() => {
    return registerAndroidBackHandler(() => {
      if (updateSheetTarget) {
        setUpdateSheetTarget(null);
        return true;
      }
      if (deviceSheetOpen) {
        setDeviceSheetOpen(false);
        return true;
      }
      if (timerSheetOpen) {
        setTimerSheetOpen(false);
        return true;
      }
      return false;
    });
  }, [deviceSheetOpen, timerSheetOpen, updateSheetTarget]);

  // Обратный отсчёт таймера выключения (+ плавное затухание ночника, если включено)
  useEffect(() => {
    if (timerEndAt === null) {
      setTimerRemainingSec(null);
      return;
    }

    const tick = () => {
      const now = Date.now();
      const remaining = Math.max(0, Math.ceil((timerEndAt - now) / 1000));
      setTimerRemainingSec(remaining);

      if (nightlightFadeActive && remaining > 0) {
        const totalMs = Math.max(1000, timerEndAt - fadeStartAtRef.current);
        const progress = Math.max(0, Math.min(1, (now - fadeStartAtRef.current) / totalMs));
        const nextBr = Math.max(
          1,
          Math.round(fadeStartBrightnessRef.current * (1 - progress * 0.9)),
        );
        if (nextBr !== stateRef.current.brightness) {
          setState((prev) => ({ ...prev, brightness: nextBr }));
          bleManager.sendBrightness(stateRef.current.color, nextBr, true);
        }
      }

      if (remaining <= 0) {
        setTimerEndAt(null);
        setTimerPresetMinutes(0);
        setNightlightFadeActive(false);
        setState((prev) => ({ ...prev, power: false }));
        bleManager.sendPower(false);
        triggerHaptic('medium', stateRef.current.hapticsEnabled);
        showToast('Таймер завершён, лента выключена');
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [timerEndAt, nightlightFadeActive, showToast]);

  // ==================== ОБРАБОТЧИКИ ГЛАВНОГО ЭКРАНА ====================

  const handleTogglePower = useCallback(() => {
    const nextPower = !stateRef.current.power;
    triggerHaptic('medium', stateRef.current.hapticsEnabled);
    if (!nextPower) {
      setNightlightFadeActive(false);
    }
    setState((prev) => ({ ...prev, power: nextPower }));
    bleManager.sendPower(nextPower);
  }, []);

  const handleToggleTheme = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }));
  }, []);

  /** 0-rerender троттлинг отправки RGB при движении пальца по кругу */
  const handleWheelDrag = useCallback((rgb: RgbColor) => {
    bleManager.sendColor(rgb, stateRef.current.brightness, false);
  }, []);

  /** Фиксация цвета и гарантированная финальная отправка пакета на pointerup */
  const handleWheelCommit = useCallback((rgb: RgbColor) => {
    setNightlightFadeActive(false);
    bleManager.sendColor(rgb, stateRef.current.brightness, true);
    setState((prev) => ({
      ...prev,
      color: rgb,
      mode: prev.mode === 'music' ? 'music' : 'static',
    }));
  }, []);

  const handleSelectSwatch = useCallback((rgb: RgbColor) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setNightlightFadeActive(false);
    bleManager.sendColor(rgb, stateRef.current.brightness, true);
    setState((prev) => ({
      ...prev,
      color: rgb,
      mode: prev.mode === 'music' ? 'music' : 'static',
    }));
  }, []);

  const handleSelectScene = useCallback(
    (scene: ScenePreset) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      if (scene.id !== 'nightlight') {
        setNightlightFadeActive(false);
      }
      setState((prev) => ({
        ...prev,
        power: true,
        mode: 'static',
        color: scene.color,
        brightness: scene.brightness,
      }));
      bleManager.sendPower(true);
      bleManager.sendColor(scene.color, scene.brightness, true);
      bleManager.sendBrightness(scene.color, scene.brightness, true);
      showToast(`Сцена: ${scene.label} (${scene.brightness}%)`);
    },
    [showToast],
  );

  const handleToggleNightlightFade = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    if (nightlightFadeActive) {
      setNightlightFadeActive(false);
      setTimerEndAt(null);
      setTimerPresetMinutes(0);
      showToast('Плавное затухание отменено');
      return;
    }
    const now = Date.now();
    fadeStartAtRef.current = now;
    fadeStartBrightnessRef.current = Math.max(2, stateRef.current.brightness);
    setNightlightFadeActive(true);
    setTimerPresetMinutes(15);
    setTimerEndAt(now + NIGHTLIGHT_FADE_MS);
    setTimerRemainingSec(15 * 60);
    showToast('Ночник погаснет плавно за 15 мин');
  }, [nightlightFadeActive, showToast]);

  const handleAddCurrentSwatch = useCallback(() => {
    const currentHex = rgbToHex(stateRef.current.color);
    const exists = stateRef.current.customSwatches.some((s) => s.hex === currentHex);
    if (exists) {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      showToast('Этот цвет уже в избранных');
      return;
    }
    triggerHaptic('success', stateRef.current.hapticsEnabled);
    const entry = {
      id: `${Date.now().toString(36)}-${currentHex.slice(1)}`,
      hex: currentHex,
      name: describeRgbColor(stateRef.current.color),
    };
    setState((prev) => ({
      ...prev,
      customSwatches: [entry, ...prev.customSwatches].slice(0, 12),
    }));
    showToast(`Сохранено: ${entry.name}`);
  }, [showToast]);

  const handleRemoveCustomSwatch = useCallback(
    (id: string) => {
      triggerHaptic('medium', stateRef.current.hapticsEnabled);
      setState((prev) => ({
        ...prev,
        customSwatches: prev.customSwatches.filter((item) => item.id !== id),
      }));
      showToast('Цвет удалён из избранных');
    },
    [showToast],
  );

  /** 0-rerender троттлинг яркости во время перетаскивания */
  const handleBrightnessDrag = useCallback((val: number) => {
    if (stateRef.current.mode === 'music') {
      audioEngine.updateRuntimeParams({ baseBrightness: val });
      return;
    }
    bleManager.sendBrightness(stateRef.current.color, val, false);
  }, []);

  const handleBrightnessCommit = useCallback((val: number) => {
    setNightlightFadeActive(false);
    if (stateRef.current.mode !== 'music') {
      bleManager.sendBrightness(stateRef.current.color, val, true);
    }
    setState((prev) => ({ ...prev, brightness: val }));
  }, []);

  const handleModeChange = useCallback((nextMode: StripMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setNightlightFadeActive(false);
    setToastText(null);
    setState((prev) => ({ ...prev, mode: nextMode }));
    if (nextMode !== 'music') {
      bleManager.sendMode(
        nextMode,
        stateRef.current.speed,
        stateRef.current.color,
        stateRef.current.brightness,
      );
    }
  }, []);

  /** 0-rerender троттлинг скорости динамического режима */
  const handleSpeedDrag = useCallback((val: number) => {
    bleManager.sendSpeed(stateRef.current.mode, val, false);
  }, []);

  const handleSpeedCommit = useCallback((val: number) => {
    bleManager.sendSpeed(stateRef.current.mode, val, true);
    setState((prev) => ({ ...prev, speed: val }));
  }, []);

  // ==================== ОБРАБОТЧИКИ МУЗЫКАЛЬНОГО РЕЖИМА ====================

  const handleMusicSubMode = useCallback((subMode: MusicSubMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    audioEngine.setSubMode(subMode);
    setState((prev) => ({ ...prev, musicSubMode: subMode }));
  }, []);

  const handleMusicPalette = useCallback((palette: MusicPaletteId) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    audioEngine.setPalette(palette);
    setState((prev) => ({ ...prev, musicPalette: palette }));
  }, []);

  const handleSensitivityDrag = useCallback((val: number) => {
    audioEngine.setSensitivityLive(val);
  }, []);

  const handleSensitivityCommit = useCallback((val: number) => {
    audioEngine.setSensitivity(val);
    setState((prev) => ({ ...prev, musicSensitivity: val }));
  }, []);

  const handleRetryMicrophone = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    void audioEngine.retryMicrophone();
  }, []);

  const handleStartDemoBeat = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    void audioEngine.start(true);
  }, []);

  // ==================== ОБРАБОТЧИКИ ШТОРОК ====================

  const handleSelectTimer = useCallback(
    (minutes: number) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      setNightlightFadeActive(false);
      setTimerPresetMinutes(minutes);
      if (minutes <= 0) {
        setTimerEndAt(null);
        setTimerRemainingSec(null);
        showToast('Таймер отключён');
      } else {
        setTimerEndAt(Date.now() + minutes * 60 * 1000);
        setTimerRemainingSec(minutes * 60);
        showToast(`Выключение через ${minutes >= 60 ? `${minutes / 60} ч` : `${minutes} мин`}`);
      }
    },
    [showToast],
  );

  const handleChangeChannelOrder = useCallback((order: ChannelOrder) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    bleManager.setConfig({ channelOrder: order });
    setState((prev) => ({ ...prev, channelOrder: order }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
  }, []);

  const handleChangeProtocol = useCallback((protocolOverride: ProtocolSelection) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    bleManager.setConfig({ protocolOverride });
    setState((prev) => ({ ...prev, protocolOverride }));
  }, []);

  const handleConnectDevice = useCallback(async (device: BleDeviceInfo) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    const ok = await bleManager.connect(device);
    if (ok) {
      triggerHaptic('success', stateRef.current.hapticsEnabled);
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
    }
  }, []);

  const handleConnectWebBluetooth = useCallback(async () => {
    const ok = await bleManager.connectWebBluetooth();
    if (ok) {
      triggerHaptic('success', stateRef.current.hapticsEnabled);
    }
  }, []);

  const handleEnableDemo = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    bleManager.enableDemoMode();
  }, []);

  const handleDisconnect = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    void bleManager.disconnect();
  }, []);

  const handleToggleHaptics = useCallback(() => {
    setState((prev) => ({ ...prev, hapticsEnabled: !prev.hapticsEnabled }));
  }, []);

  const handleUpdateFound = useCallback((info: AppUpdateInfo, currentVer: string) => {
    setRunningVersion(currentVer);
    setAvailableUpdate(info);
    setDeviceSheetOpen(false);
    setUpdateSheetTarget(info);
  }, []);

  const isDynamicChipMode = state.mode !== 'static' && state.mode !== 'music';
  const isMusicMode = state.mode === 'music';
  const activeSceneId = useMemo(
    () => findMatchingScene(state.color, state.brightness, state.mode === 'static'),
    [state.color, state.brightness, state.mode],
  );

  return (
    <div className="flex min-h-dvh w-full justify-center bg-canvas text-ink">
      <div className="relative flex min-h-dvh w-full max-w-[430px] flex-col">
        <TopBar
          ble={ble}
          power={state.power}
          theme={state.theme}
          timerRemainingSec={timerRemainingSec}
          hasUpdateAvailable={availableUpdate !== null}
          onOpenDeviceSheet={() => setDeviceSheetOpen(true)}
          onOpenTimerSheet={() => setTimerSheetOpen(true)}
          onToggleTheme={handleToggleTheme}
          onTogglePower={handleTogglePower}
        />

        {/* Главный и единственный экран управления одной рукой */}
        <main className="safe-bottom-area flex flex-1 flex-col justify-between gap-3 px-5 pt-0.5">
          {/* Верхняя зона: 120 Гц цветовой круг, свотчи и 1-тап сцены */}
          <div className="my-auto flex flex-col items-center gap-3 py-0.5">
            <RgbColorWheel
              color={state.color}
              power={state.power}
              mode={state.mode}
              musicSubMode={state.musicSubMode}
              onDragColor={handleWheelDrag}
              onCommitColor={handleWheelCommit}
            />

            <ColorSwatches
              currentColor={state.color}
              customSwatches={state.customSwatches}
              onSelectColor={handleSelectSwatch}
              onAddCurrent={handleAddCurrentSwatch}
              onRemoveCustom={handleRemoveCustomSwatch}
            />

            <SceneStrip activeSceneId={activeSceneId} onSelectScene={handleSelectScene} />
          </div>

          {/* Нижняя аппаратная консоль: Яркость, Режимы и контекстная панель */}
          <div className="flex flex-col gap-2.5 border-t border-line pt-2.5 pb-0.5">
            <TactileSlider
              label="Яркость"
              value={state.brightness}
              min={1}
              max={100}
              icon={SunMedium}
              testId="brightness-slider"
              dimmed={!state.power}
              onDrag={handleBrightnessDrag}
              onCommit={handleBrightnessCommit}
            />

            <ModeStrip mode={state.mode} onChange={handleModeChange} />

            {/* Контекстный блок: Скорость (динамика), Музыка (DSP + VU) или Затухание ночника */}
            {isDynamicChipMode ? (
              <div className="animate-reveal" data-testid="speed-slider-container">
                <TactileSlider
                  label="Скорость"
                  value={state.speed}
                  min={1}
                  max={100}
                  icon={Gauge}
                  testId="speed-slider"
                  compact
                  dimmed={!state.power}
                  onDrag={handleSpeedDrag}
                  onCommit={handleSpeedCommit}
                />
              </div>
            ) : isMusicMode ? (
              <MusicPanel
                audio={audio}
                theme={state.theme}
                color={state.color}
                power={state.power}
                dimmed={!state.power}
                onChangeSubMode={handleMusicSubMode}
                onChangePalette={handleMusicPalette}
                onDragSensitivity={handleSensitivityDrag}
                onCommitSensitivity={handleSensitivityCommit}
                onRetryMicrophone={handleRetryMicrophone}
                onStartDemoBeat={handleStartDemoBeat}
              />
            ) : activeSceneId === 'nightlight' || nightlightFadeActive ? (
              <div
                data-testid="nightlight-fade-bar"
                className="animate-reveal flex items-center justify-between gap-3 rounded-[14px] border border-line bg-surface px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold text-ink">
                  <MoonStar className="h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
                  <span className="truncate">Плавное затухание (15 мин)</span>
                </div>
                <ToggleSwitch
                  checked={nightlightFadeActive}
                  onChange={handleToggleNightlightFade}
                  label="Плавное затухание ночника за 15 минут"
                />
              </div>
            ) : null}
          </div>
        </main>

        {/* Короткий тихий статус-тост под шапкой (строго GPU transform + opacity, не перекрывает слайдеры) */}
        {toastText ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="status-toast"
            className="animate-reveal pointer-events-none fixed top-[60px] left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-line-strong bg-surface-raised px-4 py-1.5 text-[13px] font-semibold text-ink"
          >
            {toastText}
          </div>
        ) : null}

        <DeviceSheet
          open={deviceSheetOpen}
          onClose={() => setDeviceSheetOpen(false)}
          ble={ble}
          currentColor={state.color}
          brightness={state.brightness}
          channelOrder={state.channelOrder}
          protocolOverride={state.protocolOverride}
          hapticsEnabled={state.hapticsEnabled}
          runningVersion={runningVersion}
          availableUpdate={availableUpdate}
          onUpdateFound={handleUpdateFound}
          onStartScan={() => void bleManager.startScan()}
          onStopScan={() => void bleManager.stopScan()}
          onConnectDevice={(dev) => void handleConnectDevice(dev)}
          onConnectWebBluetooth={() => void handleConnectWebBluetooth()}
          onEnableDemo={handleEnableDemo}
          onDisconnect={handleDisconnect}
          onChangeChannelOrder={handleChangeChannelOrder}
          onChangeProtocol={handleChangeProtocol}
          onToggleHaptics={handleToggleHaptics}
        />

        <TimerSheet
          open={timerSheetOpen}
          onClose={() => setTimerSheetOpen(false)}
          activePresetMinutes={timerPresetMinutes}
          remainingSec={timerRemainingSec}
          onSelectMinutes={handleSelectTimer}
        />

        <UpdateSheet
          update={updateSheetTarget}
          currentVersion={runningVersion}
          onClose={() => setUpdateSheetTarget(null)}
        />
      </div>
    </div>
  );
}
