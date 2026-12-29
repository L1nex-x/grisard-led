import { SunMedium } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { audioEngine } from './audio/AudioEngine';
import type { AudioSourceKind, MusicPaletteId, MusicSubMode } from './audio/types';
import { bleManager } from './ble/BleManager';
import type {
  BleDeviceInfo,
  ChannelOrder,
  ProtocolSelection,
  RgbColor,
  StripMode,
} from './ble/types';
import { BottomDock, type DockTab } from './components/BottomDock';
import { BrightnessBar } from './components/BrightnessBar';
import { ColorSwatches } from './components/ColorSwatches';
import { DeviceSheet } from './components/DeviceSheet';
import { DynamicPanel } from './components/DynamicPanel';
import { LightPad } from './components/LightPad';
import { MusicPanel } from './components/MusicPanel';
import { ScenesPanel } from './components/ScenesPanel';
import { TimerSheet } from './components/TimerSheet';
import { TopBar } from './components/TopBar';
import { UpdateSheet } from './components/UpdateSheet';
import { findMatchingScene, type ScenePreset } from './data/scenes';
import { loadPersistedState, type PersistedAppState, savePersistedState } from './storage/storage';
import { APP_VERSION, type AppUpdateInfo, checkForAppUpdate } from './storage/updater';
import { applyRootThemeAndAccent, describeRgbColor, hexToRgb, rgbToHex } from './utils/colorMath';
import {
  isNativeAndroid,
  registerAndroidBackHandler,
  syncNativeStatusBar,
  triggerHaptic,
} from './utils/native';
import {
  computeDurationEndAt,
  computeSoftFadeBrightness,
  formatDurationSummary,
  type PersistedTimerState,
  SOFT_FADE_WINDOW_MS,
} from './utils/timerMath';

declare global {
  interface Window {
    __GRISARD_ENABLE_OTA_IN_PREVIEW__?: boolean;
  }
}

export default function App() {
  const [state, setState] = useState<PersistedAppState>(() => loadPersistedState());
  const ble = useSyncExternalStore(bleManager.subscribe, bleManager.getSnapshot);
  const audio = useSyncExternalStore(audioEngine.subscribe, audioEngine.getSnapshot);

  // Нижний док: Свет (по умолчанию — сверхчистый экран) · Сцены · Динамика · Музыка
  const [dockTab, setDockTab] = useState<DockTab>(() => {
    if (state.mode === 'music') return 'music';
    if (state.mode !== 'static') return 'dynamic';
    return 'light';
  });
  const lastDynamicModeRef = useRef<StripMode>(
    state.mode !== 'static' && state.mode !== 'music' ? state.mode : 'smooth',
  );

  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  // Бесшовная проверка OTA-обновлений (1 в 1 с «Формой»)
  const [runningVersion, setRunningVersion] = useState(APP_VERSION);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateSheetTarget, setUpdateSheetTarget] = useState<AppUpdateInfo | null>(null);

  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(() => {
    const t = state.activeTimer;
    if (!t) return null;
    const rem = Math.ceil((t.endAtMs - Date.now()) / 1000);
    return rem > 0 ? rem : null;
  });

  const stateRef = useRef(state);
  stateRef.current = state;
  const toastTimerRef = useRef<number | null>(null);
  const prevModeRef = useRef<StripMode>(state.mode);
  const fadeStartBrightnessRef = useRef<number | null>(
    state.activeTimer?.fadeStartBrightness ?? null,
  );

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

  // Жизненный цикл музыкального режима (источник по умолчанию «Устройство», 0 Long Tasks на клике)
  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = state.mode;

    if (state.mode === 'music' && state.power) {
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
      const preferDemo = !isNativeAndroid() && state.musicSource === 'device' && ble.isDemo;
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          void audioEngine.start(state.musicSource, preferDemo);
        });
      });
      return () => {
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
      };
    }

    audioEngine.stop();

    if (prevMode === 'music' && state.mode === 'static' && state.power) {
      bleManager.resetMusicDeadband();
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
      bleManager.sendBrightness(stateRef.current.color, stateRef.current.brightness, true);
    }
  }, [state.mode, state.power, state.musicSource, ble.isDemo]);

  // Синхронизация темы, OKLCH-акцента и статус-бара Android (только на коммите, никогда в драге)
  useEffect(() => {
    applyRootThemeAndAccent(state.theme, state.color, state.power);
    void syncNativeStatusBar(state.theme);
  }, [state.theme, state.color, state.power]);

  // Отложенное сохранение в localStorage + flush при сворачивании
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

  // Тихая фоновая проверка OTA-обновлений (пропускаем на localhost в обычном превью)
  useEffect(() => {
    const isLocalPreview =
      !isNativeAndroid() &&
      typeof window !== 'undefined' &&
      !window.__GRISARD_ENABLE_OTA_IN_PREVIEW__ &&
      (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
    if (isLocalPreview) return;

    const delay = window.__GRISARD_ENABLE_OTA_IN_PREVIEW__ ? 120 : 2200;
    const timer = window.setTimeout(() => {
      void checkForAppUpdate(Boolean(window.__GRISARD_ENABLE_OTA_IN_PREVIEW__)).then((res) => {
        setRunningVersion(res.currentVersion);
        if (res.update) {
          setAvailableUpdate(res.update);
        }
      });
    }, delay);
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

  // Перехват системной кнопки «Назад» Android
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

  // Персистентный обратный отсчёт таймера + мягкое затухание за последние 2 минуты
  const activeTimerEndAt = state.activeTimer?.endAtMs ?? null;
  const activeTimerSoftFade = state.activeTimer?.softFade ?? false;

  useEffect(() => {
    if (activeTimerEndAt === null) {
      fadeStartBrightnessRef.current = null;
      setTimerRemainingSec(null);
      return;
    }

    const tick = () => {
      const now = Date.now();
      const remainingMs = Math.max(0, activeTimerEndAt - now);
      const remainingSec = Math.ceil(remainingMs / 1000);
      setTimerRemainingSec(remainingSec);

      if (activeTimerSoftFade && remainingMs > 0 && remainingMs <= SOFT_FADE_WINDOW_MS) {
        if (fadeStartBrightnessRef.current === null) {
          fadeStartBrightnessRef.current = Math.max(2, stateRef.current.brightness);
        }
        const nextBr = computeSoftFadeBrightness(remainingMs, fadeStartBrightnessRef.current);
        if (nextBr !== stateRef.current.brightness && stateRef.current.power) {
          setState((prev) => ({
            ...prev,
            brightness: nextBr,
            activeTimer: prev.activeTimer
              ? { ...prev.activeTimer, fadeStartBrightness: fadeStartBrightnessRef.current }
              : null,
          }));
          bleManager.sendBrightness(stateRef.current.color, nextBr, true);
        }
      }

      if (remainingMs <= 0) {
        fadeStartBrightnessRef.current = null;
        setTimerRemainingSec(null);
        setState((prev) => ({ ...prev, power: false, activeTimer: null }));
        bleManager.sendPower(false);
        triggerHaptic('medium', stateRef.current.hapticsEnabled);
        showToast('Таймер завершён, лента выключена');
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [activeTimerEndAt, activeTimerSoftFade, showToast]);

  // ==================== ОБРАБОТЧИКИ ГЛАВНОГО ЭКРАНА ====================

  const handleTogglePower = useCallback(() => {
    const nextPower = !stateRef.current.power;
    triggerHaptic('medium', stateRef.current.hapticsEnabled);
    setState((prev) => ({
      ...prev,
      power: nextPower,
      activeTimer: nextPower ? prev.activeTimer : null,
    }));
    bleManager.sendPower(nextPower);
  }, []);

  const handleToggleTheme = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }));
  }, []);

  const handleDockChange = useCallback((nextTab: DockTab) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setToastText(null);
    setDockTab(nextTab);

    if (nextTab === 'light' || nextTab === 'scenes') {
      if (stateRef.current.mode !== 'static') {
        setState((prev) => ({ ...prev, mode: 'static' }));
        bleManager.sendMode(
          'static',
          stateRef.current.speed,
          stateRef.current.color,
          stateRef.current.brightness,
        );
      }
      return;
    }

    if (nextTab === 'dynamic') {
      const targetMode =
        stateRef.current.mode !== 'static' && stateRef.current.mode !== 'music'
          ? stateRef.current.mode
          : lastDynamicModeRef.current;
      lastDynamicModeRef.current = targetMode;
      setState((prev) => ({ ...prev, mode: targetMode }));
      bleManager.sendMode(
        targetMode,
        stateRef.current.speed,
        stateRef.current.color,
        stateRef.current.brightness,
      );
      return;
    }

    if (nextTab === 'music') {
      setState((prev) => ({ ...prev, mode: 'music' }));
    }
  }, []);

  /** 0-rerender троттлинг отправки RGB при движении пальца по 2D полотну */
  const handlePadDrag = useCallback((rgb: RgbColor) => {
    bleManager.sendColor(rgb, stateRef.current.brightness, false);
  }, []);

  /** Фиксация цвета и гарантированный flush на pointerup */
  const handlePadCommit = useCallback((rgb: RgbColor) => {
    bleManager.sendColor(rgb, stateRef.current.brightness, true);
    setState((prev) => ({
      ...prev,
      color: rgb,
      mode: prev.mode === 'music' ? 'music' : 'static',
    }));
  }, []);

  const handleSelectSwatch = useCallback((rgb: RgbColor) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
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
      showToast(`${scene.label} · ${scene.brightness}%`);
    },
    [showToast],
  );

  const handleToggleNightlightFade = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    if (stateRef.current.activeTimer !== null) {
      fadeStartBrightnessRef.current = null;
      setState((prev) => ({ ...prev, activeTimer: null }));
      showToast('Затухание отменено');
      return;
    }
    const endAtMs = computeDurationEndAt(Date.now(), 0, 15);
    if (!endAtMs) return;
    fadeStartBrightnessRef.current = null;
    setState((prev) => ({
      ...prev,
      activeTimer: {
        endAtMs,
        mode: 'duration',
        softFade: true,
        targetClockLabel: null,
        fadeStartBrightness: null,
      },
    }));
    showToast('Ночник погаснет через 15 мин');
  }, [showToast]);

  const handleAddCurrentSwatch = useCallback(() => {
    const currentHex = rgbToHex(stateRef.current.color);
    const exists = stateRef.current.customSwatches.some((s) => s.hex === currentHex);
    if (exists) {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      showToast('Этот цвет уже сохранён');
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
      showToast('Цвет удалён');
    },
    [showToast],
  );

  const handleBrightnessDrag = useCallback((val: number) => {
    if (stateRef.current.mode === 'music') {
      audioEngine.updateRuntimeParams({ baseBrightness: val });
      return;
    }
    bleManager.sendBrightness(stateRef.current.color, val, false);
  }, []);

  const handleBrightnessCommit = useCallback((val: number) => {
    if (stateRef.current.mode !== 'music') {
      bleManager.sendBrightness(stateRef.current.color, val, true);
    }
    setState((prev) => ({ ...prev, brightness: val }));
  }, []);

  const handleDynamicModeChange = useCallback((nextMode: StripMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    lastDynamicModeRef.current = nextMode;
    setState((prev) => ({ ...prev, mode: nextMode }));
    bleManager.sendMode(
      nextMode,
      stateRef.current.speed,
      stateRef.current.color,
      stateRef.current.brightness,
    );
  }, []);

  const handleSpeedDrag = useCallback((val: number) => {
    bleManager.sendSpeed(stateRef.current.mode, val, false);
  }, []);

  const handleSpeedCommit = useCallback((val: number) => {
    bleManager.sendSpeed(stateRef.current.mode, val, true);
    setState((prev) => ({ ...prev, speed: val }));
  }, []);

  // ==================== ОБРАБОТЧИКИ МУЗЫКИ ====================

  const handleMusicSourceChange = useCallback((source: AudioSourceKind) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, musicSource: source }));
  }, []);

  const handleMusicSubMode = useCallback((subMode: MusicSubMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, musicSubMode: subMode }));
  }, []);

  const handleMusicPalette = useCallback((palette: MusicPaletteId) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, musicPalette: palette }));
  }, []);

  const handleSensitivityDrag = useCallback((val: number) => {
    audioEngine.setSensitivityLive(val);
  }, []);

  const handleSensitivityCommit = useCallback((val: number) => {
    audioEngine.setSensitivity(val);
    setState((prev) => ({ ...prev, musicSensitivity: val }));
  }, []);

  const handleRetryAudioSource = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    const preferDemo =
      !isNativeAndroid() && stateRef.current.musicSource === 'device' && ble.isDemo;
    void audioEngine.start(stateRef.current.musicSource, preferDemo);
  }, [ble.isDemo]);

  const handleStartPlaybackCapture = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    void audioEngine.startAndroidPlaybackCapture();
  }, []);

  const handleStartDemoBeat = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    void audioEngine.start(stateRef.current.musicSource, true);
  }, []);

  // ==================== ОБРАБОТЧИКИ ТАЙМЕРА ====================

  const handleApplyTimer = useCallback(
    (next: PersistedTimerState) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      fadeStartBrightnessRef.current = null;
      setState((prev) => ({
        ...prev,
        activeTimer: next,
        timerSoftFadeDefault: next.softFade,
      }));
      if (next.mode === 'clock' && next.targetClockLabel) {
        showToast(`Выключение в ${next.targetClockLabel}`);
      } else {
        const totalMin = Math.max(1, Math.round((next.endAtMs - Date.now()) / 60000));
        showToast(
          `Выключение через ${formatDurationSummary(Math.floor(totalMin / 60), totalMin % 60)}`,
        );
      }
    },
    [showToast],
  );

  const handleExtendTimer = useCallback(
    (extraMinutes: number) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      fadeStartBrightnessRef.current = null;
      setState((prev) => {
        if (!prev.activeTimer) return prev;
        const base = Math.max(Date.now(), prev.activeTimer.endAtMs);
        const nextEnd = base + extraMinutes * 60 * 1000;
        const d = new Date(nextEnd);
        const nextClockLabel =
          prev.activeTimer.mode === 'clock'
            ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
            : null;
        return {
          ...prev,
          activeTimer: {
            ...prev.activeTimer,
            endAtMs: nextEnd,
            targetClockLabel: nextClockLabel,
            fadeStartBrightness: null,
          },
        };
      });
      showToast(`Таймер продлён на +${extraMinutes} мин`);
    },
    [showToast],
  );

  const handleCancelTimer = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    fadeStartBrightnessRef.current = null;
    setState((prev) => ({ ...prev, activeTimer: null }));
    showToast('Таймер отключён');
  }, [showToast]);

  const handleChangeDefaultSoftFade = useCallback((enabled: boolean) => {
    setState((prev) => ({ ...prev, timerSoftFadeDefault: enabled }));
  }, []);

  // ==================== ОБРАБОТЧИКИ ШТОРКИ УСТРОЙСТВА ====================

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

  const activeSceneId = useMemo(
    () => findMatchingScene(state.color, state.brightness, state.mode === 'static'),
    [state.color, state.brightness, state.mode],
  );

  return (
    <div className="flex min-h-dvh w-full justify-center bg-canvas text-ink sm:items-center sm:py-5">
      <div className="relative flex min-h-dvh w-full max-w-[420px] flex-col sm:min-h-[790px] sm:max-h-[854px] sm:rounded-[32px] sm:bg-canvas sm:ring-1 sm:ring-line">
        <TopBar
          ble={ble}
          power={state.power}
          theme={state.theme}
          timerRemainingSec={timerRemainingSec}
          timerMode={state.activeTimer?.mode ?? null}
          timerClockLabel={state.activeTimer?.targetClockLabel ?? null}
          updateVersion={availableUpdate?.version ?? null}
          onOpenDeviceSheet={() => setDeviceSheetOpen(true)}
          onOpenUpdateSheet={() => {
            if (availableUpdate) setUpdateSheetTarget(availableUpdate);
          }}
          onOpenTimerSheet={() => setTimerSheetOpen(true)}
          onToggleTheme={handleToggleTheme}
          onTogglePower={handleTogglePower}
        />

        {/* Сверхчистый главный экран управления одной рукой (390×844 без скролла) */}
        <main className="safe-bottom-area flex flex-1 flex-col justify-between gap-3 px-5 pt-1">
          {/* Верхний блок: 2D Световое Полотно (Цвет / Белый), строка точек и монолитный бар яркости */}
          <div className="flex flex-col gap-3.5">
            <LightPad
              color={state.color}
              power={state.power}
              mode={state.mode}
              expanded={dockTab === 'light'}
              onDragColor={handlePadDrag}
              onCommitColor={handlePadCommit}
            />

            <ColorSwatches
              currentColor={state.color}
              customSwatches={state.customSwatches}
              dimmed={!state.power}
              onSelectColor={handleSelectSwatch}
              onAddCurrent={handleAddCurrentSwatch}
              onRemoveCustom={handleRemoveCustomSwatch}
            />

            <BrightnessBar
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
          </div>

          {/* Нижний блок: контекстная область (пустая в «Свет») + компактный 4-кнопочный док */}
          <div className="flex flex-col gap-3">
            {dockTab === 'scenes' ? (
              <ScenesPanel
                activeSceneId={activeSceneId}
                nightlightFadeActive={Boolean(state.activeTimer?.softFade)}
                onSelectScene={handleSelectScene}
                onToggleNightlightFade={handleToggleNightlightFade}
              />
            ) : dockTab === 'dynamic' ? (
              <DynamicPanel
                mode={state.mode}
                speed={state.speed}
                dimmed={!state.power}
                onChangeMode={handleDynamicModeChange}
                onDragSpeed={handleSpeedDrag}
                onCommitSpeed={handleSpeedCommit}
              />
            ) : dockTab === 'music' ? (
              <MusicPanel
                audio={audio}
                selectedSource={state.musicSource}
                theme={state.theme}
                color={state.color}
                power={state.power}
                dimmed={!state.power}
                onChangeSource={handleMusicSourceChange}
                onChangeSubMode={handleMusicSubMode}
                onChangePalette={handleMusicPalette}
                onDragSensitivity={handleSensitivityDrag}
                onCommitSensitivity={handleSensitivityCommit}
                onRetrySource={handleRetryAudioSource}
                onStartPlaybackCapture={handleStartPlaybackCapture}
                onStartDemoBeat={handleStartDemoBeat}
              />
            ) : null}

            <BottomDock activeTab={dockTab} onChangeTab={handleDockChange} />
          </div>
        </main>

        {/* Короткий тихий статус-тост над нижним доком (никогда не перекрывает полотно и шапку) */}
        {toastText ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="status-toast"
            className="animate-reveal pointer-events-none fixed bottom-[76px] left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink px-4 py-1.5 text-[13px] font-semibold text-canvas"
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
          activeTimer={state.activeTimer}
          remainingSec={timerRemainingSec}
          defaultSoftFade={state.timerSoftFadeDefault}
          onApplyTimer={handleApplyTimer}
          onExtendTimer={handleExtendTimer}
          onCancelTimer={handleCancelTimer}
          onChangeDefaultSoftFade={handleChangeDefaultSoftFade}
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
