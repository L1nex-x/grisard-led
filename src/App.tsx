import { App as CapApp } from '@capacitor/app';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { audioEngine } from './audio/AudioEngine';
import {
  type BackgroundKeepAliveMode,
  isNativeSystemAudioSupported,
  SystemAudio,
} from './audio/systemAudio';
import type {
  AudioSourceKind,
  MusicPaletteId,
  MusicSubMode,
  MusicTuningConfig,
} from './audio/types';
import { bleManager } from './ble/BleManager';
import { sampleCircadianFrame } from './ble/circadianEngine';
import { customDynamicEngine } from './ble/dynamicEngine';
import type {
  BleDeviceInfo,
  ChannelOrder,
  CircadianKind,
  CustomDynamicPreset,
  DynamicTransitionStyle,
  LedCalibrationProfile,
  LedRgbBalance,
  ProtocolSelection,
  RgbColor,
  StripMode,
  TransitionSpeedMode,
} from './ble/types';
import { ColorSwatches } from './components/ColorSwatches';
import { DeviceSheet } from './components/DeviceSheet';
import { DynamicPanel } from './components/DynamicPanel';
import { LightStage } from './components/LightStage';
import { type DockTab, ModeRail } from './components/ModeRail';
import { MusicPanel } from './components/MusicPanel';
import { MusicTuningSheet } from './components/MusicTuningSheet';
import { PhotoPaletteSheet } from './components/PhotoPaletteSheet';
import { PowerKey } from './components/PowerKey';
import { type ActiveCircadianView, ScenesPanel } from './components/ScenesPanel';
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

interface CircadianSession {
  kind: CircadianKind;
  durationMin: number;
  startedAtMs: number;
  endsAtMs: number;
  startBrightness: number;
}

export default function App() {
  const [state, setState] = useState<PersistedAppState>(() => loadPersistedState());
  const ble = useSyncExternalStore(bleManager.subscribe, bleManager.getSnapshot);
  const audio = useSyncExternalStore(audioEngine.subscribe, audioEngine.getSnapshot);
  const dynamicSnap = useSyncExternalStore(
    customDynamicEngine.subscribe,
    customDynamicEngine.getSnapshot,
  );

  // Типографическая линейка режимов: Цвет · Динамика · Музыка · Сцены
  const [dockTab, setDockTab] = useState<DockTab>(() => {
    if (state.mode === 'music') return 'music';
    if (
      state.mode === 'custom-dynamic' ||
      state.mode === 'smooth' ||
      state.mode === 'pulse' ||
      state.mode === 'strobe' ||
      state.mode === 'cozy'
    ) {
      return 'dynamic';
    }
    return 'light';
  });

  const lastHardwareModeRef = useRef<StripMode>(
    state.mode === 'smooth' ||
      state.mode === 'pulse' ||
      state.mode === 'strobe' ||
      state.mode === 'cozy'
      ? state.mode
      : 'smooth',
  );

  const [selectedDynamicIndex, setSelectedDynamicIndex] = useState(0);
  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false);
  const [deviceSheetMounted, setDeviceSheetMounted] = useState(false);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [timerSheetMounted, setTimerSheetMounted] = useState(false);
  const [photoSheetOpen, setPhotoSheetOpen] = useState(false);
  const [photoSheetMounted, setPhotoSheetMounted] = useState(false);
  const [tuningSheetOpen, setTuningSheetOpen] = useState(false);
  const [tuningSheetMounted, setTuningSheetMounted] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  // Циркадная программа (Засыпание / Рассвет)
  const [circadianSession, setCircadianSession] = useState<CircadianSession | null>(null);
  const [circadianView, setCircadianView] = useState<ActiveCircadianView | null>(null);

  // Бесшовные OTA-обновления
  const [runningVersion, setRunningVersion] = useState(APP_VERSION);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateSheetTarget, setUpdateSheetTarget] = useState<AppUpdateInfo | null>(null);

  // Статус снятия ограничений батареи Android (null вне Android)
  const [ignoringBatteryOpt, setIgnoringBatteryOpt] = useState<boolean | null>(null);

  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(() => {
    const t = state.activeTimer;
    if (!t) return null;
    const rem = Math.ceil((t.endAtMs - Date.now()) / 1000);
    return rem > 0 ? rem : null;
  });

  const stateRef = useRef(state);
  stateRef.current = state;
  const dockTabRef = useRef(dockTab);
  dockTabRef.current = dockTab;
  const selectedDynamicIndexRef = useRef(selectedDynamicIndex);
  selectedDynamicIndexRef.current = selectedDynamicIndex;

  const toastTimerRef = useRef<number | null>(null);
  const prevModeRef = useRef<StripMode>(state.mode);
  const fadeStartBrightnessRef = useRef<number | null>(
    state.activeTimer?.fadeStartBrightness ?? null,
  );
  const circadianTickRef = useRef<(() => void) | null>(null);
  const timerTickRef = useRef<(() => void) | null>(null);
  const bgNotifRequestedRef = useRef(false);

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
    if (selectedDynamicIndex >= state.dynamicColors.length) {
      setSelectedDynamicIndex(Math.max(0, state.dynamicColors.length - 1));
    }
  }, [selectedDynamicIndex, state.dynamicColors.length]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      audioEngine.stop();
      customDynamicEngine.stop();
    };
  }, []);

  // Синхронизация конфигурации BLE-движка (калибровка Grisard + плавная смена цвета)
  useEffect(() => {
    bleManager.setConfig({
      channelOrder: state.channelOrder,
      protocolOverride: state.protocolOverride,
      calibration: state.calibration,
      transitionSpeed: state.transitionSpeed,
    });
  }, [state.channelOrder, state.protocolOverride, state.calibration, state.transitionSpeed]);

  // Синхронизация флага фоновой работы с движками
  useEffect(() => {
    audioEngine.setBackgroundModeEnabled(state.backgroundModeEnabled);
    customDynamicEngine.setUseNativeBackground(state.backgroundModeEnabled);
  }, [state.backgroundModeEnabled]);

  // Синхронизация параметров аудио-движка
  useEffect(() => {
    audioEngine.setSubMode(state.musicSubMode);
    audioEngine.setPalette(state.musicPalette);
    audioEngine.setSensitivity(state.musicSensitivity);
    audioEngine.setTuning(state.musicTuning);
    audioEngine.updateRuntimeParams({
      baseColor: state.color,
      baseBrightness: state.brightness,
      customPaletteColors: state.customSwatches.map((s) => hexToRgb(s.hex)),
    });
  }, [
    state.musicSubMode,
    state.musicPalette,
    state.musicSensitivity,
    state.musicTuning,
    state.color,
    state.brightness,
    state.customSwatches,
  ]);

  // Синхронизация параметров конструктора кастомной Динамики
  useEffect(() => {
    customDynamicEngine.updateParams({
      colors: state.dynamicColors,
      style: state.dynamicStyle,
      stepSeconds: state.dynamicStepSeconds,
      baseBrightness: state.brightness,
    });
  }, [state.dynamicColors, state.dynamicStyle, state.dynamicStepSeconds, state.brightness]);

  // Жизненный цикл музыкального режима (2-rAF отложенный старт для 0 Long Tasks)
  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = state.mode;

    if (state.mode === 'music' && state.power) {
      customDynamicEngine.stop();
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
      bleManager.sendColorSmooth(stateRef.current.color, stateRef.current.brightness, true);
    }
  }, [state.mode, state.power, state.musicSource, ble.isDemo]);

  // Жизненный цикл кастомной Динамики (2-rAF отложенный старт)
  useEffect(() => {
    if (state.mode === 'custom-dynamic' && state.power) {
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          customDynamicEngine.start();
        });
      });
      return () => {
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
        customDynamicEngine.stop();
      };
    }
    customDynamicEngine.stop();
  }, [state.mode, state.power]);

  // Жизненный цикл циркадной программы (Засыпание / Рассвет)
  useEffect(() => {
    if (!circadianSession || state.mode !== 'circadian' || !state.power) {
      setCircadianView(null);
      return;
    }

    bleManager.resetStreamDeadband();
    bleManager.setStreamActive(true);
    const totalMs = Math.max(1000, circadianSession.endsAtMs - circadianSession.startedAtMs);

    const tick = (forceSend: boolean) => {
      const now = Date.now();
      const elapsedMs = Math.max(0, now - circadianSession.startedAtMs);
      const progress01 = Math.min(1, elapsedMs / totalMs);
      const remainingSec = Math.max(0, Math.ceil((circadianSession.endsAtMs - now) / 1000));

      const frame = sampleCircadianFrame(
        circadianSession.kind,
        progress01,
        circadianSession.startBrightness,
      );

      setCircadianView({
        kind: circadianSession.kind,
        durationMin: circadianSession.durationMin,
        remainingSec,
        progress01,
      });

      bleManager.sendStreamFrame(frame.color, frame.brightness, forceSend);
      setState((prev) => {
        if (
          prev.color.r === frame.color.r &&
          prev.color.g === frame.color.g &&
          prev.color.b === frame.color.b &&
          prev.brightness === frame.brightness
        ) {
          return prev;
        }
        return { ...prev, color: frame.color, brightness: frame.brightness };
      });

      if (frame.done) {
        const finishedKind = circadianSession.kind;
        setCircadianSession(null);
        setCircadianView(null);
        if (finishedKind === 'sleep') {
          setState((prev) => ({ ...prev, power: false, mode: 'static' }));
          bleManager.sendPower(false);
          showToast('Засыпание завершено, лента выключена');
        } else {
          setState((prev) => ({ ...prev, mode: 'static' }));
          showToast('Рассвет завершён');
        }
      }
    };

    tick(true);
    circadianTickRef.current = () => tick(false);
    const id = window.setInterval(() => tick(false), 1000);
    return () => {
      circadianTickRef.current = null;
      bleManager.setStreamActive(false);
      window.clearInterval(id);
    };
  }, [circadianSession, state.mode, state.power, showToast]);

  // Синхронизация 3 материальных тем, OKLab-акцента и статус-бара Android
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      applyRootThemeAndAccent(state.theme, state.color, state.power, state.oledNightMode);
      void syncNativeStatusBar(state.theme, state.oledNightMode);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [state.theme, state.oledNightMode, state.color, state.power]);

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

  // Мгновенное тихое автоподключение при холодном старте
  useEffect(() => {
    void bleManager.autoConnectLastDevice(stateRef.current.lastDevice);
  }, []);

  // Тихая фоновая проверка OTA-обновлений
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
      if (tuningSheetOpen) {
        setTuningSheetOpen(false);
        return true;
      }
      if (photoSheetOpen) {
        setPhotoSheetOpen(false);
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
  }, [deviceSheetOpen, timerSheetOpen, photoSheetOpen, tuningSheetOpen, updateSheetTarget]);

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
        setCircadianSession(null);
        setState((prev) => ({ ...prev, power: false, activeTimer: null }));
        bleManager.sendPower(false);
        triggerHaptic('medium', stateRef.current.hapticsEnabled);
        showToast('Таймер завершён, лента выключена');
      }
    };

    tick();
    timerTickRef.current = tick;
    const id = window.setInterval(tick, 1000);
    return () => {
      timerTickRef.current = null;
      window.clearInterval(id);
    };
  }, [activeTimerEndAt, activeTimerSoftFade, showToast]);

  // Управление нативным Foreground Service для фоновой Динамики, Циркадных сцен и Таймера
  const bgKeepAliveMode: BackgroundKeepAliveMode | null = useMemo(() => {
    if (!state.backgroundModeEnabled || !state.power) return null;
    if (state.mode === 'custom-dynamic') return 'dynamic';
    if (state.mode === 'circadian' && circadianSession) return circadianSession.kind;
    if (state.activeTimer !== null) return 'timer';
    return null;
  }, [state.backgroundModeEnabled, state.power, state.mode, circadianSession, state.activeTimer]);

  useEffect(() => {
    if (!isNativeSystemAudioSupported()) return;

    if (!bgKeepAliveMode) {
      void SystemAudio.stopBackgroundKeepAlive().catch(() => {});
      return;
    }

    let cancelled = false;
    const run = async () => {
      if (!bgNotifRequestedRef.current) {
        bgNotifRequestedRef.current = true;
        try {
          await SystemAudio.requestNotificationPermission();
        } catch {
          // Отказ от уведомлений не должен останавливать фоновую работу
        }
      }
      if (cancelled) return;
      const tickIntervalMs = bgKeepAliveMode === 'dynamic' ? 70 : 1000;
      const label =
        bgKeepAliveMode === 'timer' && stateRef.current.activeTimer?.targetClockLabel
          ? `Выключение в ${stateRef.current.activeTimer.targetClockLabel}`
          : undefined;
      await SystemAudio.startBackgroundKeepAlive({
        mode: bgKeepAliveMode,
        label,
        tickIntervalMs,
      }).catch(() => {});
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [bgKeepAliveMode]);

  // Глобальные слушатели нативного LedBackgroundService: тикер в фоне + кнопка «Стоп» в шторке Android
  useEffect(() => {
    if (!isNativeSystemAudioSupported()) return;

    let tickHandle: { remove: () => Promise<void> } | null = null;
    let stopHandle: { remove: () => Promise<void> } | null = null;
    let cancelled = false;

    const bind = async () => {
      const h1 = await SystemAudio.addListener('backgroundTick', (ev) => {
        if (ev.mode === 'dynamic') {
          customDynamicEngine.tickNow(ev.timestamp);
        } else if (ev.mode === 'sleep' || ev.mode === 'sunrise') {
          circadianTickRef.current?.();
        }
        if (timerTickRef.current) {
          timerTickRef.current();
        }
      });

      const h2 = await SystemAudio.addListener('backgroundStopped', () => {
        audioEngine.stop();
        customDynamicEngine.stop();
        setCircadianSession(null);
        setCircadianView(null);
        fadeStartBrightnessRef.current = null;
        setTimerRemainingSec(null);
        setState((prev) => ({
          ...prev,
          mode: 'static',
          activeTimer: null,
        }));
        if (stateRef.current.power) {
          bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
        }
        showToast('Фоновый режим остановлен');
      });

      if (cancelled) {
        await h1.remove();
        await h2.remove();
        return;
      }
      tickHandle = h1;
      stopHandle = h2;
    };

    void bind().catch(() => {});

    return () => {
      cancelled = true;
      if (tickHandle) void tickHandle.remove().catch(() => {});
      if (stopHandle) void stopHandle.remove().catch(() => {});
    };
  }, [showToast]);

  // Обновление статуса оптимизации батареи Android при открытии шторки и возврате в приложение
  const refreshBatteryOptimizationStatus = useCallback(() => {
    if (!isNativeSystemAudioSupported()) return;
    void SystemAudio.isIgnoringBatteryOptimizations()
      .then((res) => setIgnoringBatteryOpt(Boolean(res.ignoring)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isNativeSystemAudioSupported()) return;
    refreshBatteryOptimizationStatus();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshBatteryOptimizationStatus();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    let appHandle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) refreshBatteryOptimizationStatus();
    })
      .then((h) => {
        appHandle = h;
      })
      .catch(() => {});

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (appHandle) void appHandle.remove().catch(() => {});
    };
  }, [refreshBatteryOptimizationStatus]);

  // ==================== ОБРАБОТЧИКИ ГЛАВНОГО ЭКРАНА ====================

  const handleTogglePower = useCallback(() => {
    const nextPower = !stateRef.current.power;
    triggerHaptic('medium', stateRef.current.hapticsEnabled);
    if (!nextPower) {
      setCircadianSession(null);
    }
    setState((prev) => ({
      ...prev,
      power: nextPower,
      activeTimer: nextPower ? prev.activeTimer : null,
      mode: !nextPower && prev.mode === 'circadian' ? 'static' : prev.mode,
    }));
    bleManager.sendPowerSmooth(nextPower, stateRef.current.color, stateRef.current.brightness);
  }, []);

  const handleToggleTheme = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => {
      if (prev.oledNightMode) {
        return { ...prev, oledNightMode: false, theme: 'light' };
      }
      return { ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' };
    });
  }, []);

  const handleToggleOledNight = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => {
      const next = !prev.oledNightMode;
      showToast(next ? 'Ночной OLED-пульт' : 'Обычный режим экрана');
      return { ...prev, oledNightMode: next };
    });
  }, [showToast]);

  const handleDockChange = useCallback((nextTab: DockTab) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setToastText(null);
    setDockTab(nextTab);

    // Разводим мгновенный UI-показ панели и запуск фонового режима на соседний кадр (0 Long Tasks при 4× CPU)
    window.requestAnimationFrame(() => {
      if (dockTabRef.current !== nextTab) return;

      if (nextTab === 'light') {
        setCircadianSession(null);
        if (stateRef.current.mode !== 'static') {
          setState((prev) => ({ ...prev, mode: 'static' }));
          bleManager.sendColorSmooth(stateRef.current.color, stateRef.current.brightness, true);
        }
        return;
      }

      if (nextTab === 'scenes') {
        if (stateRef.current.mode !== 'static' && stateRef.current.mode !== 'circadian') {
          setState((prev) => ({ ...prev, mode: 'static' }));
          bleManager.sendColorSmooth(stateRef.current.color, stateRef.current.brightness, true);
        }
        return;
      }

      if (nextTab === 'dynamic') {
        setCircadianSession(null);
        if (stateRef.current.dynamicSource === 'custom') {
          setState((prev) => ({ ...prev, mode: 'custom-dynamic' }));
        } else {
          const targetMode = lastHardwareModeRef.current;
          setState((prev) => ({ ...prev, mode: targetMode }));
          bleManager.sendMode(
            targetMode,
            stateRef.current.speed,
            stateRef.current.color,
            stateRef.current.brightness,
          );
        }
        return;
      }

      if (nextTab === 'music') {
        setCircadianSession(null);
        setState((prev) => ({ ...prev, mode: 'music' }));
      }
    });
  }, []);

  const handleWheelDrag = useCallback((rgb: RgbColor) => {
    bleManager.sendColor(rgb, stateRef.current.brightness, false);
  }, []);

  const applyWheelCommit = useCallback((rgb: RgbColor, smooth: boolean) => {
    if (dockTabRef.current === 'dynamic' && stateRef.current.dynamicSource === 'custom') {
      const hex = rgbToHex(rgb);
      const idx = selectedDynamicIndexRef.current;
      setState((prev) => {
        const nextColors = [...prev.dynamicColors];
        if (idx >= 0 && idx < nextColors.length) {
          nextColors[idx] = hex;
        }
        return { ...prev, dynamicColors: nextColors };
      });
      if (smooth) {
        bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
      } else {
        bleManager.sendColor(rgb, stateRef.current.brightness, true);
      }
      return;
    }

    setCircadianSession(null);
    if (smooth) {
      bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
    } else {
      bleManager.sendColor(rgb, stateRef.current.brightness, true);
    }
    setState((prev) => ({
      ...prev,
      color: rgb,
      mode: prev.mode === 'music' ? 'music' : 'static',
    }));
  }, []);

  const handleWheelTap = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      applyWheelCommit(rgb, true);
    },
    [applyWheelCommit],
  );

  const handleWheelCommit = useCallback(
    (rgb: RgbColor) => {
      applyWheelCommit(rgb, false);
    },
    [applyWheelCommit],
  );

  const handleWheelPoleCross = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
  }, []);

  const handleSelectSwatch = useCallback((rgb: RgbColor) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setCircadianSession(null);
    bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
    setState((prev) => ({
      ...prev,
      color: rgb,
      mode: prev.mode === 'music' ? 'music' : 'static',
    }));
  }, []);

  const handleSelectScene = useCallback(
    (scene: ScenePreset) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      setCircadianSession(null);
      const wasOff = !stateRef.current.power;
      setState((prev) => ({
        ...prev,
        power: true,
        mode: 'static',
        color: scene.color,
        brightness: scene.brightness,
      }));
      if (wasOff) {
        bleManager.sendPowerSmooth(true, scene.color, scene.brightness);
      }
      bleManager.sendColorSmooth(scene.color, scene.brightness, true);
      showToast(`${scene.label} · ${scene.brightness}%`);
    },
    [showToast],
  );

  const handleStartCircadian = useCallback(
    (kind: CircadianKind, durationMin: number) => {
      triggerHaptic('medium', stateRef.current.hapticsEnabled);
      const now = Date.now();
      const startBr = kind === 'sleep' ? Math.max(25, stateRef.current.brightness) : 85;
      if (!stateRef.current.power) {
        bleManager.sendPower(true);
      }
      setCircadianSession({
        kind,
        durationMin,
        startedAtMs: now,
        endsAtMs: now + durationMin * 60 * 1000,
        startBrightness: startBr,
      });
      setState((prev) => ({ ...prev, power: true, mode: 'circadian' }));
      showToast(
        kind === 'sleep' ? `Засыпание · ${durationMin} мин` : `Рассвет · ${durationMin} мин`,
      );
    },
    [showToast],
  );

  const handleStopCircadian = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setCircadianSession(null);
    setCircadianView(null);
    setState((prev) => ({ ...prev, mode: 'static' }));
    showToast('Циркадная сцена остановлена');
  }, [showToast]);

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

  // ==================== ОБРАБОТЧИКИ ФОТО-ПАЛИТРЫ ====================

  const handleApplyPhotoColor = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      setCircadianSession(null);
      setDockTab('light');
      setState((prev) => ({ ...prev, power: true, color: rgb, mode: 'static' }));
      bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
      showToast(`Оттенок: ${describeRgbColor(rgb)}`);
    },
    [showToast],
  );

  const handlePhotoToDynamic = useCallback(
    (hexColors: string[], presetLabel: string) => {
      if (hexColors.length < 2) return;
      triggerHaptic('success', stateRef.current.hapticsEnabled);
      setCircadianSession(null);
      setSelectedDynamicIndex(0);
      setDockTab('dynamic');
      setState((prev) => ({
        ...prev,
        power: true,
        dynamicSource: 'custom',
        dynamicColors: hexColors.slice(0, 8),
        dynamicStyle: 'crossfade',
        mode: 'custom-dynamic',
      }));
      showToast(`Динамика: ${presetLabel}`);
    },
    [showToast],
  );

  const handleBrightnessDrag = useCallback((val: number) => {
    if (stateRef.current.mode === 'music') {
      audioEngine.updateRuntimeParams({ baseBrightness: val });
      return;
    }
    if (stateRef.current.mode === 'custom-dynamic') {
      customDynamicEngine.updateParams({ baseBrightness: val });
      return;
    }
    bleManager.sendBrightness(stateRef.current.color, val, false);
  }, []);

  const handleBrightnessCommit = useCallback((val: number) => {
    if (stateRef.current.mode !== 'music' && stateRef.current.mode !== 'custom-dynamic') {
      bleManager.sendBrightness(stateRef.current.color, val, true);
    }
    setState((prev) => ({ ...prev, brightness: val }));
  }, []);

  // ==================== ОБРАБОТЧИКИ ДИНАМИКИ ====================

  const handleDynamicSourceChange = useCallback((src: 'custom' | 'hardware') => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    if (src === 'custom') {
      setState((prev) => ({ ...prev, dynamicSource: 'custom', mode: 'custom-dynamic' }));
      return;
    }
    const hwMode = lastHardwareModeRef.current;
    setState((prev) => ({ ...prev, dynamicSource: 'hardware', mode: hwMode }));
    bleManager.sendMode(
      hwMode,
      stateRef.current.speed,
      stateRef.current.color,
      stateRef.current.brightness,
    );
  }, []);

  const handleSelectColorStep = useCallback((index: number) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setSelectedDynamicIndex(index);
  }, []);

  const handleAddColorStep = useCallback(() => {
    if (stateRef.current.dynamicColors.length >= 8) return;
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    const currentHex = rgbToHex(stateRef.current.color);
    const fallbackPalette = ['#2CE0B8', '#FF5277', '#5570FF', '#FFD15C', '#A64DFF', '#FF7833'];
    const nextHex = stateRef.current.dynamicColors.includes(currentHex)
      ? (fallbackPalette.find((c) => !stateRef.current.dynamicColors.includes(c)) ?? currentHex)
      : currentHex;
    const nextIdx = stateRef.current.dynamicColors.length;
    setState((prev) => ({
      ...prev,
      dynamicColors: [...prev.dynamicColors, nextHex].slice(0, 8),
    }));
    setSelectedDynamicIndex(nextIdx);
  }, []);

  const handleRemoveColorStep = useCallback((index: number) => {
    if (stateRef.current.dynamicColors.length <= 2) return;
    triggerHaptic('medium', stateRef.current.hapticsEnabled);
    setState((prev) => ({
      ...prev,
      dynamicColors: prev.dynamicColors.filter((_, i) => i !== index),
    }));
    setSelectedDynamicIndex((prevIdx) => Math.max(0, Math.min(prevIdx, index - 1)));
  }, []);

  const handleMoveColorStep = useCallback((index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= stateRef.current.dynamicColors.length) return;
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => {
      const next = [...prev.dynamicColors];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return { ...prev, dynamicColors: next };
    });
    setSelectedDynamicIndex(target);
  }, []);

  const handleDynamicStyleChange = useCallback((nextStyle: DynamicTransitionStyle) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => ({ ...prev, dynamicStyle: nextStyle }));
  }, []);

  const handleDynamicTempoDrag = useCallback((sec: number) => {
    customDynamicEngine.updateParams({ stepSeconds: sec });
  }, []);

  const handleDynamicTempoCommit = useCallback((sec: number) => {
    customDynamicEngine.updateParams({ stepSeconds: sec });
    setState((prev) => ({ ...prev, dynamicStepSeconds: sec }));
  }, []);

  const handleApplyDynamicPreset = useCallback(
    (preset: CustomDynamicPreset) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      setSelectedDynamicIndex(0);
      setState((prev) => ({
        ...prev,
        dynamicSource: 'custom',
        dynamicColors: [...preset.colors],
        dynamicStyle: preset.style,
        dynamicStepSeconds: preset.stepSeconds,
        mode: 'custom-dynamic',
      }));
      showToast(`Набор: ${preset.name}`);
    },
    [showToast],
  );

  const handleSaveDynamicPreset = useCallback(() => {
    triggerHaptic('success', stateRef.current.hapticsEnabled);
    const num = stateRef.current.savedDynamicPresets.length + 1;
    const entry: CustomDynamicPreset = {
      id: `user-${Date.now().toString(36)}`,
      name: `Свой ${num}`,
      colors: [...stateRef.current.dynamicColors],
      style: stateRef.current.dynamicStyle,
      stepSeconds: stateRef.current.dynamicStepSeconds,
    };
    setState((prev) => ({
      ...prev,
      savedDynamicPresets: [...prev.savedDynamicPresets, entry].slice(-8),
    }));
    showToast(`Сохранён набор «${entry.name}»`);
  }, [showToast]);

  const handleDeleteSavedDynamicPreset = useCallback(
    (id: string) => {
      triggerHaptic('medium', stateRef.current.hapticsEnabled);
      setState((prev) => ({
        ...prev,
        savedDynamicPresets: prev.savedDynamicPresets.filter((p) => p.id !== id),
      }));
      showToast('Набор удалён');
    },
    [showToast],
  );

  const handleHardwareDynamicModeChange = useCallback((nextMode: StripMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    lastHardwareModeRef.current = nextMode;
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

  const handleTuningLiveChange = useCallback((patch: Partial<MusicTuningConfig>) => {
    audioEngine.setTuningLive(patch);
  }, []);

  const handleTuningCommitChange = useCallback((patch: Partial<MusicTuningConfig>) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    audioEngine.setTuning(patch);
    setState((prev) => ({
      ...prev,
      musicTuning: { ...prev.musicTuning, ...patch },
    }));
  }, []);

  const handleApplyTuningPreset = useCallback(
    (tuning: MusicTuningConfig, label: string) => {
      triggerHaptic('light', stateRef.current.hapticsEnabled);
      audioEngine.setTuning(tuning);
      setState((prev) => ({ ...prev, musicTuning: { ...tuning } }));
      showToast(`Профиль: ${label}`);
    },
    [showToast],
  );

  const handleOpenTuningSheet = useCallback(() => {
    setTuningSheetMounted(true);
    setTuningSheetOpen(true);
  }, []);
  const handleCloseTuningSheet = useCallback(() => setTuningSheetOpen(false), []);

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

  const handleChangeCalibrationProfile = useCallback((profile: LedCalibrationProfile) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    const nextCal = { ...stateRef.current.calibration, profile };
    bleManager.setConfig({ calibration: nextCal });
    setState((prev) => ({ ...prev, calibration: nextCal }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
  }, []);

  const handleChangeCalibrationBalance = useCallback((balance: LedRgbBalance) => {
    const nextCal = { ...stateRef.current.calibration, balance };
    bleManager.setConfig({ calibration: nextCal });
    setState((prev) => ({ ...prev, calibration: nextCal }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
  }, []);

  const handleChangeTransitionSpeed = useCallback((transitionSpeed: TransitionSpeedMode) => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    bleManager.setConfig({ transitionSpeed });
    setState((prev) => ({ ...prev, transitionSpeed }));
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

  const handleToggleBackgroundMode = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    setState((prev) => {
      const next = !prev.backgroundModeEnabled;
      showToast(next ? 'Работа в фоне включена' : 'Работа в фоне отключена');
      return { ...prev, backgroundModeEnabled: next };
    });
  }, [showToast]);

  const handleRequestIgnoreBatteryOpt = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticsEnabled);
    if (!isNativeSystemAudioSupported()) {
      showToast('Доступно в Android-приложении');
      return;
    }
    void SystemAudio.requestIgnoreBatteryOptimizations()
      .then((res) => {
        setIgnoringBatteryOpt(Boolean(res.ignoring));
        if (res.ignoring) {
          showToast('Ограничения батареи уже сняты');
        }
      })
      .catch(() => {
        showToast('Откройте настройки батареи Android вручную');
      });
  }, [showToast]);

  const handleUpdateFound = useCallback((info: AppUpdateInfo, currentVer: string) => {
    setRunningVersion(currentVer);
    setAvailableUpdate(info);
    setDeviceSheetOpen(false);
    setUpdateSheetTarget(info);
  }, []);

  const handleOpenDeviceSheet = useCallback(() => {
    setDeviceSheetMounted(true);
    setDeviceSheetOpen(true);
    refreshBatteryOptimizationStatus();
  }, [refreshBatteryOptimizationStatus]);
  const handleCloseDeviceSheet = useCallback(() => setDeviceSheetOpen(false), []);
  const handleOpenTimerSheet = useCallback(() => {
    setTimerSheetMounted(true);
    setTimerSheetOpen(true);
  }, []);
  const handleCloseTimerSheet = useCallback(() => setTimerSheetOpen(false), []);
  const handleOpenPhotoSheet = useCallback(() => {
    setPhotoSheetMounted(true);
    setPhotoSheetOpen(true);
  }, []);
  const handleClosePhotoSheet = useCallback(() => setPhotoSheetOpen(false), []);
  const handleCloseUpdateSheet = useCallback(() => setUpdateSheetTarget(null), []);
  const handleStartScan = useCallback(() => void bleManager.startScan(), []);
  const handleStopScan = useCallback(() => void bleManager.stopScan(), []);
  const handleConnectDeviceCb = useCallback(
    (dev: BleDeviceInfo) => void handleConnectDevice(dev),
    [handleConnectDevice],
  );
  const handleConnectWebBtCb = useCallback(
    () => void handleConnectWebBluetooth(),
    [handleConnectWebBluetooth],
  );
  const handleOpenUpdateSheet = useCallback(() => {
    setAvailableUpdate((cur) => {
      if (cur) setUpdateSheetTarget(cur);
      return cur;
    });
  }, []);

  const activeSceneId = useMemo(
    () => findMatchingScene(state.color, state.brightness, state.mode === 'static'),
    [state.color, state.brightness, state.mode],
  );

  const isEditingCustomDynamic = dockTab === 'dynamic' && state.dynamicSource === 'custom';
  const wheelDisplayColor = useMemo(() => {
    if (isEditingCustomDynamic) {
      const hex = state.dynamicColors[selectedDynamicIndex] ?? state.dynamicColors[0];
      return hexToRgb(hex);
    }
    return state.color;
  }, [isEditingCustomDynamic, state.dynamicColors, selectedDynamicIndex, state.color]);

  const wheelOverrideTitle = useMemo(() => {
    if (circadianView) {
      return circadianView.kind === 'sleep' ? 'Засыпание' : 'Рассвет';
    }
    if (isEditingCustomDynamic) {
      return describeRgbColor(wheelDisplayColor);
    }
    return null;
  }, [circadianView, isEditingCustomDynamic, wheelDisplayColor]);

  const wheelOverrideHint = isEditingCustomDynamic
    ? `${selectedDynamicIndex + 1}/${state.dynamicColors.length}`
    : null;

  return (
    <div className="flex min-h-dvh w-full justify-center bg-canvas text-ink sm:items-center sm:py-5">
      <div className="relative flex min-h-dvh w-full max-w-[420px] flex-col bg-canvas sm:min-h-[820px] sm:max-h-[860px] sm:rounded-[24px] sm:border sm:border-line">
        {/* 1. Верхняя утилитарная строка (без кнопки питания) */}
        <TopBar
          ble={ble}
          theme={state.theme}
          oledNightMode={state.oledNightMode}
          timerRemainingSec={timerRemainingSec}
          timerMode={state.activeTimer?.mode ?? null}
          timerClockLabel={state.activeTimer?.targetClockLabel ?? null}
          updateVersion={availableUpdate?.version ?? null}
          onOpenDeviceSheet={handleOpenDeviceSheet}
          onOpenUpdateSheet={handleOpenUpdateSheet}
          onOpenTimerSheet={handleOpenTimerSheet}
          onToggleOledNight={handleToggleOledNight}
          onToggleTheme={handleToggleTheme}
        />

        {/* 2. Главная студийная сцена: гигантская цифра 82%, калиброванный диск Leica и вертикальный фейдер яркости */}
        <LightStage
          color={wheelDisplayColor}
          brightness={state.brightness}
          power={state.power}
          mode={state.mode}
          overrideTitle={wheelOverrideTitle}
          overrideHint={wheelOverrideHint}
          onDragColor={handleWheelDrag}
          onTapColor={handleWheelTap}
          onCommitColor={handleWheelCommit}
          onPoleCross={handleWheelPoleCross}
          onDragBrightness={handleBrightnessDrag}
          onCommitBrightness={handleBrightnessCommit}
        />

        {/* 3. Архитектурная типографическая линейка режимов */}
        <ModeRail activeTab={dockTab} onChangeTab={handleDockChange} />

        {/* 4. Бескаркасная контекстная зона (Цвет / Динамика / Музыка / Сцены; предсмонтирована для 0 Long Tasks) */}
        <main className="flex flex-1 flex-col justify-center px-5 py-3">
          <div className={dockTab === 'light' ? undefined : 'hidden'}>
            <ColorSwatches
              currentColor={state.color}
              customSwatches={state.customSwatches}
              dimmed={!state.power}
              onSelectColor={handleSelectSwatch}
              onAddCurrent={handleAddCurrentSwatch}
              onRemoveCustom={handleRemoveCustomSwatch}
              onOpenPhotoPalette={handleOpenPhotoSheet}
            />
          </div>

          <div className={dockTab === 'dynamic' ? undefined : 'hidden'}>
            <DynamicPanel
              source={state.dynamicSource}
              mode={state.mode}
              speed={state.speed}
              dimmed={!state.power}
              colors={state.dynamicColors}
              selectedIndex={selectedDynamicIndex}
              runningIndex={dynamicSnap.activeIndex}
              style={state.dynamicStyle}
              stepSeconds={state.dynamicStepSeconds}
              savedPresets={state.savedDynamicPresets}
              onChangeSource={handleDynamicSourceChange}
              onSelectColorStep={handleSelectColorStep}
              onAddColorStep={handleAddColorStep}
              onRemoveColorStep={handleRemoveColorStep}
              onMoveColorStep={handleMoveColorStep}
              onChangeStyle={handleDynamicStyleChange}
              onDragStepSeconds={handleDynamicTempoDrag}
              onCommitStepSeconds={handleDynamicTempoCommit}
              onApplyPreset={handleApplyDynamicPreset}
              onSaveCurrentPreset={handleSaveDynamicPreset}
              onDeleteSavedPreset={handleDeleteSavedDynamicPreset}
              onChangeHardwareMode={handleHardwareDynamicModeChange}
              onDragSpeed={handleSpeedDrag}
              onCommitSpeed={handleSpeedCommit}
            />
          </div>

          <div className={dockTab === 'music' ? undefined : 'hidden'}>
            <MusicPanel
              audio={audio}
              selectedSource={state.musicSource}
              theme={state.oledNightMode ? 'dark' : state.theme}
              color={state.color}
              power={state.power}
              dimmed={!state.power}
              active={dockTab === 'music'}
              onChangeSource={handleMusicSourceChange}
              onChangeSubMode={handleMusicSubMode}
              onChangePalette={handleMusicPalette}
              onDragSensitivity={handleSensitivityDrag}
              onCommitSensitivity={handleSensitivityCommit}
              onRetrySource={handleRetryAudioSource}
              onStartPlaybackCapture={handleStartPlaybackCapture}
              onStartDemoBeat={handleStartDemoBeat}
              onOpenTuningSheet={handleOpenTuningSheet}
            />
          </div>

          {dockTab === 'scenes' ? (
            <ScenesPanel
              activeSceneId={activeSceneId}
              nightlightFadeActive={Boolean(state.activeTimer?.softFade)}
              circadian={circadianView}
              onSelectScene={handleSelectScene}
              onToggleNightlightFade={handleToggleNightlightFade}
              onStartCircadian={handleStartCircadian}
              onStopCircadian={handleStopCircadian}
            />
          ) : null}
        </main>

        {/* 5. Нижняя аппаратная клавиша питания под большой палец */}
        <PowerKey
          power={state.power}
          color={wheelDisplayColor}
          mode={state.mode}
          onTogglePower={handleTogglePower}
        />

        {/* Тихий статус-тост прямо над нижней клавишей питания (не перекрывает шапку и таймер) */}
        {toastText ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="status-toast"
            className="pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom,0px)+76px)] left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-[8px] bg-ink px-3.5 py-1.5 text-[13px] font-medium text-canvas"
          >
            {toastText}
          </div>
        ) : null}

        {deviceSheetMounted ? (
          <DeviceSheet
            open={deviceSheetOpen}
            onClose={handleCloseDeviceSheet}
            ble={ble}
            audio={audio}
            currentColor={state.color}
            brightness={state.brightness}
            channelOrder={state.channelOrder}
            protocolOverride={state.protocolOverride}
            calibration={state.calibration}
            transitionSpeed={state.transitionSpeed}
            hapticsEnabled={state.hapticsEnabled}
            backgroundModeEnabled={state.backgroundModeEnabled}
            ignoringBatteryOpt={ignoringBatteryOpt}
            runningVersion={runningVersion}
            availableUpdate={availableUpdate}
            onUpdateFound={handleUpdateFound}
            onStartScan={handleStartScan}
            onStopScan={handleStopScan}
            onConnectDevice={handleConnectDeviceCb}
            onConnectWebBluetooth={handleConnectWebBtCb}
            onEnableDemo={handleEnableDemo}
            onDisconnect={handleDisconnect}
            onChangeChannelOrder={handleChangeChannelOrder}
            onChangeProtocol={handleChangeProtocol}
            onChangeCalibrationProfile={handleChangeCalibrationProfile}
            onChangeCalibrationBalance={handleChangeCalibrationBalance}
            onChangeTransitionSpeed={handleChangeTransitionSpeed}
            onToggleHaptics={handleToggleHaptics}
            onToggleBackgroundMode={handleToggleBackgroundMode}
            onRequestIgnoreBatteryOpt={handleRequestIgnoreBatteryOpt}
          />
        ) : null}

        {photoSheetMounted ? (
          <PhotoPaletteSheet
            open={photoSheetOpen}
            onClose={handleClosePhotoSheet}
            onApplyColor={handleApplyPhotoColor}
            onSendToDynamic={handlePhotoToDynamic}
          />
        ) : null}

        {tuningSheetMounted ? (
          <MusicTuningSheet
            open={tuningSheetOpen}
            onClose={handleCloseTuningSheet}
            tuning={state.musicTuning}
            onLiveChange={handleTuningLiveChange}
            onCommitChange={handleTuningCommitChange}
            onApplyPreset={handleApplyTuningPreset}
          />
        ) : null}

        {timerSheetMounted ? (
          <TimerSheet
            open={timerSheetOpen}
            onClose={handleCloseTimerSheet}
            activeTimer={state.activeTimer}
            remainingSec={timerRemainingSec}
            defaultSoftFade={state.timerSoftFadeDefault}
            onApplyTimer={handleApplyTimer}
            onExtendTimer={handleExtendTimer}
            onCancelTimer={handleCancelTimer}
            onChangeDefaultSoftFade={handleChangeDefaultSoftFade}
          />
        ) : null}

        {updateSheetTarget ? (
          <UpdateSheet
            update={updateSheetTarget}
            currentVersion={runningVersion}
            onClose={handleCloseUpdateSheet}
          />
        ) : null}
      </div>
    </div>
  );
}
