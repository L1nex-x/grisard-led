import { App as CapApp } from '@capacitor/app';
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { audioEngine } from './audio/AudioEngine';
import type {
  AudioSourceKind,
  MusicBackdrop,
  MusicBaseMode,
  MusicPaletteId,
  MusicSubMode,
  MusicTuningConfig,
} from './audio/types';
import { bleManager } from './ble/BleManager';
import { sampleCircadianFrame } from './ble/circadianEngine';
import {
  BUILTIN_DYNAMIC_PRESETS,
  customDynamicEngine,
  DYNAMIC_STYLES,
  FULL_SPECTRUM_PRESET,
} from './ble/dynamicEngine';
import {
  DEFAULT_CALIBRATION_CONFIG,
  MAX_TURN_ON_FLOOR,
  MIN_TURN_ON_FLOOR,
} from './ble/ledCalibration';
import { isNativeLedAvailable, NativeLed } from './ble/nativeLed';
import { CHIP_SPECTRUM_STYLES } from './ble/protocols';
import type {
  BleDeviceInfo,
  ChannelOrder,
  ChipSpectrumStyle,
  CircadianKind,
  CustomDynamicPreset,
  DynamicTransitionStyle,
  LedCalibrationProfile,
  LedRgbBalance,
  ProtocolSelection,
  RgbColor,
  SpectrumSubMode,
  StaticDimmingMode,
  StreamSmoothnessMode,
  StripMode,
  TransitionSpeedMode,
} from './ble/types';
import { ColorSwatches } from './components/ColorSwatches';
import { DeviceSheet } from './components/DeviceSheet';
import { DynamicPanel } from './components/DynamicPanel';
import { DynamicStudioSheet } from './components/DynamicStudioSheet';
import { LightStage } from './components/LightStage';
import { type DockTab, ModeRail } from './components/ModeRail';
import { MusicPanel } from './components/MusicPanel';
import { MusicTuningSheet } from './components/MusicTuningSheet';
import { PhotoPaletteSheet } from './components/PhotoPaletteSheet';
import { type ActiveCircadianView, ScenesPanel } from './components/ScenesPanel';
import { TimerSheet } from './components/TimerSheet';
import { TopBar } from './components/TopBar';
import { UpdateSheet } from './components/UpdateSheet';
import { findMatchingScene, type ScenePreset } from './data/scenes';
import {
  type AppAccentMode,
  type AppThemeId,
  type ArcStyle,
  type DomeIntensity,
  type HapticLevel,
  isLightThemeId,
  loadPersistedState,
  type PersistedAppState,
  type RoomMoment,
  type StartTabPref,
  savePersistedState,
  themeIdToBaseTheme,
} from './storage/storage';
import { APP_VERSION, type AppUpdateInfo, checkForAppUpdate } from './storage/updater';
import {
  applyRootThemeAndAccent,
  describeRgbColor,
  hexToRgb,
  rgbToHex,
  THEME_PALETTES,
} from './utils/colorMath';
import {
  isNativeAndroid,
  registerAndroidBackHandler,
  syncNativeStatusBar,
  triggerHaptic,
} from './utils/native';
import {
  findNextActiveSchedule,
  formatScheduleClock,
  type LedSchedule,
  MAX_SCHEDULES,
} from './utils/scheduleMath';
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

  const [dockTab, setDockTab] = useState<DockTab>(() => {
    if (state.startTab !== 'last') {
      return state.startTab;
    }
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
    return state.lastDockTab ?? 'light';
  });
  // Разводим смену шапки/масштаба LightStage и раскрытие контента новой вкладки на 2 кадра (0 Long Tasks на 4× CPU)
  const [panelTab, setPanelTab] = useState<DockTab>(dockTab);
  const panelTabTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (panelTab === dockTab) return;
    if (panelTabTimerRef.current !== null) {
      window.clearTimeout(panelTabTimerRef.current);
    }
    panelTabTimerRef.current = window.setTimeout(() => {
      panelTabTimerRef.current = null;
      startTransition(() => setPanelTab(dockTab));
    }, 36);
    return () => {
      if (panelTabTimerRef.current !== null) {
        window.clearTimeout(panelTabTimerRef.current);
        panelTabTimerRef.current = null;
      }
    };
  }, [dockTab, panelTab]);

  const lastNonOledThemeRef = useRef<AppThemeId>(
    state.themeId === 'oled' ? 'obsidian' : state.themeId,
  );
  const lastDarkThemeRef = useRef<AppThemeId>(
    !isLightThemeId(state.themeId) && state.themeId !== 'oled' ? state.themeId : 'obsidian',
  );
  const lastLightThemeRef = useRef<AppThemeId>(
    isLightThemeId(state.themeId) ? state.themeId : 'ceramic',
  );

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
  const [studioSheetOpen, setStudioSheetOpen] = useState(false);
  const [studioSheetMounted, setStudioSheetMounted] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  const [circadianSession, setCircadianSession] = useState<CircadianSession | null>(null);
  const [circadianView, setCircadianView] = useState<ActiveCircadianView | null>(null);

  const [runningVersion, setRunningVersion] = useState(APP_VERSION);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateSheetTarget, setUpdateSheetTarget] = useState<AppUpdateInfo | null>(null);

  const [ignoringBatteryOpt, setIgnoringBatteryOpt] = useState<boolean | null>(null);
  const [canScheduleExactAlarms, setCanScheduleExactAlarms] = useState<boolean | null>(null);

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
  const sheetUnmountTimersRef = useRef<Record<string, number>>({});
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
    if (selectedDynamicIndex >= state.dynamicColors.length) {
      setSelectedDynamicIndex(Math.max(0, state.dynamicColors.length - 1));
    }
  }, [selectedDynamicIndex, state.dynamicColors.length]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (!isNativeLedAvailable()) {
        audioEngine.stop();
        customDynamicEngine.stop();
      }
    };
  }, []);

  // Синхронизация конфигурации BLE-движка (включая профиль плавности потока и имя ленты v1.9.0)
  useEffect(() => {
    bleManager.setConfig({
      channelOrder: state.channelOrder,
      protocolOverride: state.protocolOverride,
      calibration: state.calibration,
      transitionSpeed: state.transitionSpeed,
      streamSmoothness: state.streamSmoothness,
      customStripName: state.customStripName,
    });
  }, [
    state.channelOrder,
    state.protocolOverride,
    state.calibration,
    state.transitionSpeed,
    state.streamSmoothness,
    state.customStripName,
  ]);

  useEffect(() => {
    audioEngine.setBackgroundModeEnabled(state.backgroundModeEnabled);
    customDynamicEngine.setUseNativeBackground(state.backgroundModeEnabled);
  }, [state.backgroundModeEnabled]);

  const currentDynamicEffectLabel = useMemo(() => {
    const all = [...BUILTIN_DYNAMIC_PRESETS, ...state.savedDynamicPresets];
    const match = all.find(
      (p) =>
        p.style === state.dynamicStyle &&
        p.colors.length === state.dynamicColors.length &&
        p.colors.every((c, i) => c === state.dynamicColors[i]),
    );
    if (match) return match.name;
    return DYNAMIC_STYLES.find((s) => s.id === state.dynamicStyle)?.label ?? 'Эффект';
  }, [state.savedDynamicPresets, state.dynamicStyle, state.dynamicColors]);

  // Синхронизация параметров аудио-движка (развязана через macrotask от кадра клика -> 0 Long Tasks на 4× CPU)
  useEffect(() => {
    const id = window.setTimeout(() => {
      audioEngine.setSubMode(state.musicSubMode);
      audioEngine.setBaseMode(state.musicBaseMode);
      audioEngine.setPalette(state.musicPalette);
      audioEngine.setSensitivity(state.musicSensitivity);
      audioEngine.setTuning(state.musicTuning);
      audioEngine.updateRuntimeParams({
        baseColor: state.color,
        baseBrightness: state.brightness,
        customPaletteColors: state.customSwatches.map((s) => hexToRgb(s.hex)),
        backdrop: state.musicBackdrop,
        dynamicLayer: {
          colorsHex: state.dynamicColors,
          colorsRgb: state.dynamicColors.map(hexToRgb),
          style: state.dynamicStyle,
          spectrumMode: state.dynamicSpectrumMode === 'chip' ? 'ring' : state.dynamicSpectrumMode,
          stepSeconds: state.dynamicStepSeconds,
          depth: state.dynamicDepth,
          brightness: state.dynamicBrightness,
          label: currentDynamicEffectLabel,
        },
      });
    }, 12);
    return () => window.clearTimeout(id);
  }, [
    state.musicSubMode,
    state.musicBaseMode,
    state.musicBackdrop,
    state.musicPalette,
    state.musicSensitivity,
    state.musicTuning,
    state.color,
    state.brightness,
    state.customSwatches,
    state.dynamicColors,
    state.dynamicStyle,
    state.dynamicSpectrumMode,
    state.dynamicStepSeconds,
    state.dynamicDepth,
    state.dynamicBrightness,
    currentDynamicEffectLabel,
  ]);

  // Синхронизация параметров Студии Динамики (развязана через macrotask от кадра клика -> 0 Long Tasks на 4× CPU)
  useEffect(() => {
    const id = window.setTimeout(() => {
      customDynamicEngine.updateParams({
        colors: state.dynamicColors,
        style: state.dynamicStyle,
        spectrumMode: state.dynamicSpectrumMode,
        chipStyle: state.dynamicChipStyle,
        stepSeconds: state.dynamicStepSeconds,
        depth: state.dynamicDepth,
        baseBrightness: state.dynamicBrightness,
      });
    }, 16);
    return () => window.clearTimeout(id);
  }, [
    state.dynamicColors,
    state.dynamicStyle,
    state.dynamicSpectrumMode,
    state.dynamicChipStyle,
    state.dynamicStepSeconds,
    state.dynamicDepth,
    state.dynamicBrightness,
  ]);

  // Синхронизация еженедельных расписаний в нативный AlarmManager Android
  useEffect(() => {
    if (!isNativeLedAvailable()) return;
    void NativeLed.setSchedules({ schedulesJson: JSON.stringify(state.schedules) }).catch(() => {});
  }, [state.schedules]);

  // Синхронизация одноразового ночного таймера в нативный AlarmManager Android
  useEffect(() => {
    if (!isNativeLedAvailable()) return;
    if (state.activeTimer && state.activeTimer.endAtMs > Date.now() + 2000) {
      void NativeLed.setSleepTimer({
        endAtMs: state.activeTimer.endAtMs,
        softFade: state.activeTimer.softFade,
        mode: state.activeTimer.mode,
        clockLabel: state.activeTimer.targetClockLabel,
      }).catch(() => {});
    } else {
      void NativeLed.cancelSleepTimer().catch(() => {});
    }
  }, [state.activeTimer]);

  // Жизненный цикл музыкального режима (2-rAF старт для 0 Long Tasks)
  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = state.mode;

    if (state.mode === 'music' && state.power) {
      customDynamicEngine.stop();
      const s = stateRef.current;
      const isDynBase =
        s.musicBaseMode === 'dynamic' ||
        (s.musicBaseMode === 'inherit' && s.musicBackdrop?.kind === 'dynamic');
      if (!isDynBase) {
        const initCol =
          s.musicBaseMode === 'inherit' && s.musicBackdrop ? s.musicBackdrop.color : s.color;
        bleManager.sendMusicColorImmediate(initCol, s.brightness, false);
      }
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
      const bd = stateRef.current.musicBackdrop;
      const restoreColor = bd && bd.kind !== 'dynamic' ? bd.color : stateRef.current.color;
      const restoreBr = bd && bd.kind !== 'dynamic' ? bd.brightness : stateRef.current.brightness;
      bleManager.sendColorSmooth(restoreColor, restoreBr, true);
    }
  }, [state.mode, state.power, state.musicSource, ble.isDemo]);

  // Жизненный цикл кастомной Динамики (запуск через 125 мс после отрисовки вкладки -> 0 Long Tasks на 4× CPU)
  useEffect(() => {
    if (state.mode === 'custom-dynamic' && state.power) {
      const startTimer = window.setTimeout(() => {
        customDynamicEngine.start();
      }, 125);
      return () => {
        window.clearTimeout(startTimer);
        customDynamicEngine.stop();
      };
    }
    customDynamicEngine.stop();
  }, [state.mode, state.power]);

  // Жизненный цикл циркадной программы (на Android — автономный Java-цикл в LedBackgroundService)
  useEffect(() => {
    if (!circadianSession || state.mode !== 'circadian' || !state.power) {
      setCircadianView(null);
      if (isNativeLedAvailable()) {
        void NativeLed.stopNativeCircadian().catch(() => {});
      }
      return;
    }

    if (isNativeLedAvailable() && !ble.isDemo) {
      let frameHandle: { remove: () => Promise<void> } | null = null;
      let cancelled = false;
      const runNative = async () => {
        const h = await NativeLed.addListener('circadianFrame', (ev) => {
          if (cancelled) return;
          setCircadianView({
            kind: ev.kind,
            durationMin: circadianSession.durationMin,
            remainingSec: ev.remainingMinutes * 60,
            progress01: ev.progress,
          });
          setState((prev) => ({
            ...prev,
            color: { r: ev.r, g: ev.g, b: ev.b },
            brightness: Math.max(1, ev.brightness),
          }));
          if (ev.completed) {
            setCircadianSession(null);
            setCircadianView(null);
            if (ev.kind === 'sleep') {
              setState((prev) => ({ ...prev, power: false, mode: 'static' }));
              showToast('Засыпание завершено, лента выключена');
            } else {
              setState((prev) => ({ ...prev, mode: 'static' }));
              showToast('Рассвет завершён');
            }
          }
        });
        if (cancelled) {
          await h.remove();
          return;
        }
        frameHandle = h;
        await NativeLed.startNativeCircadian({
          kind: circadianSession.kind,
          durationMinutes: circadianSession.durationMin,
          startBrightness: circadianSession.startBrightness,
        }).catch(() => {});
      };
      void runNative();
      return () => {
        cancelled = true;
        if (frameHandle) void frameHandle.remove().catch(() => {});
        void NativeLed.stopNativeCircadian().catch(() => {});
      };
    }

    // Веб / Демо локальный цикл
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
    const id = window.setInterval(() => tick(false), 1000);
    return () => {
      bleManager.setStreamActive(false);
      window.clearInterval(id);
    };
  }, [circadianSession, state.mode, state.power, ble.isDemo, showToast]);

  // Синхронизация тем, акцента и купола: при смене персонализации обновляем сразу (даже при открытой шторке)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      applyRootThemeAndAccent(
        stateRef.current.theme,
        stateRef.current.color,
        stateRef.current.power,
        stateRef.current.oledNightMode,
        {
          themeId: state.themeId,
          accentMode: state.accentMode,
          domeIntensity: state.domeIntensity,
        },
      );
      void syncNativeStatusBar(state.theme, state.oledNightMode, state.themeId);
    }, 36);
    return () => window.clearTimeout(timer);
  }, [state.theme, state.oledNightMode, state.themeId, state.accentMode, state.domeIntensity]);

  // Синхронизация живого OKLab-акцента при изменении цвета/питания (пауза пока открыта шторка настроек -> 0 Long Tasks)
  useEffect(() => {
    if (deviceSheetOpen) return;
    const timer = window.setTimeout(() => {
      applyRootThemeAndAccent(state.theme, state.color, state.power, state.oledNightMode, {
        themeId: state.themeId,
        accentMode: state.accentMode,
        domeIntensity: state.domeIntensity,
      });
    }, 48);
    return () => window.clearTimeout(timer);
  }, [
    state.color,
    state.power,
    state.theme,
    state.oledNightMode,
    state.themeId,
    state.accentMode,
    state.domeIntensity,
    deviceSheetOpen,
  ]);

  // Сохранение в localStorage (учитывает актуальную последнюю вкладку дока без лишнего setState)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      savePersistedState({ ...state, lastDockTab: dockTabRef.current });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    const flushState = () =>
      savePersistedState({ ...stateRef.current, lastDockTab: dockTabRef.current });
    window.addEventListener('pagehide', flushState);
    return () => window.removeEventListener('pagehide', flushState);
  }, []);

  // Автоподключение при старте
  useEffect(() => {
    void bleManager.autoConnectLastDevice(stateRef.current.lastDevice);
  }, []);

  // Тихая фоновая проверка OTA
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

  // Перехват кнопки «Назад» Android
  useEffect(() => {
    return registerAndroidBackHandler(() => {
      if (updateSheetTarget) {
        setUpdateSheetTarget(null);
        return true;
      }
      if (studioSheetOpen) {
        setStudioSheetOpen(false);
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
  }, [
    deviceSheetOpen,
    timerSheetOpen,
    photoSheetOpen,
    tuningSheetOpen,
    studioSheetOpen,
    updateSheetTarget,
  ]);

  // Визуальный обратный отсчёт таймера (в фоне и Doze на Android всё равно отработает AlarmManager!)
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

      // На Web / Demo плавное затухание и выключение ведём из JS; на Android за это отвечает AlarmManager + Service
      if (!isNativeLedAvailable()) {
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
          triggerHaptic('medium', stateRef.current.hapticLevel);
          showToast('Таймер завершён, лента выключена');
        }
      } else if (remainingMs <= 0) {
        setTimerRemainingSec(null);
        setState((prev) => ({ ...prev, activeTimer: null }));
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [activeTimerEndAt, activeTimerSoftFade, showToast]);

  // Глобальные слушатели нативного ядра NativeLed (плитка шторки, ночной будильник, кнопка «Стоп» в уведомлении)
  useEffect(() => {
    if (!isNativeLedAvailable()) return;

    const handles: Array<{ remove: () => Promise<void> }> = [];
    let cancelled = false;

    const bind = async () => {
      const h1 = await NativeLed.addListener('nativePowerChanged', (ev) => {
        setState((prev) => ({
          ...prev,
          power: ev.on,
          mode: !ev.on ? 'static' : prev.mode,
          activeTimer: !ev.on && ev.source === 'sleep_timer' ? null : prev.activeTimer,
        }));
        if (!ev.on) {
          setCircadianSession(null);
          setCircadianView(null);
        }
      });

      const h2 = await NativeLed.addListener('alarmCompleted', (ev) => {
        if (ev.kind === 'sleep_timer') {
          setTimerRemainingSec(null);
          setState((prev) => ({ ...prev, power: false, activeTimer: null, mode: 'static' }));
          showToast('Ночной таймер выключил ленту');
        }
      });

      const h3 = await NativeLed.addListener('backgroundStopped', () => {
        audioEngine.stop();
        customDynamicEngine.stop();
        setCircadianSession(null);
        setCircadianView(null);
        setState((prev) => ({ ...prev, mode: 'static' }));
        if (stateRef.current.power) {
          bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
        }
        showToast('Фоновый режим остановлен');
      });

      if (cancelled) {
        await Promise.all([h1.remove(), h2.remove(), h3.remove()]);
        return;
      }
      handles.push(h1, h2, h3);
    };

    void bind().catch(() => {});

    return () => {
      cancelled = true;
      for (const h of handles) void h.remove().catch(() => {});
    };
  }, [showToast]);

  // Статус разрешений Android + синхронизация живого состояния нативной Динамики (сохранённый темп после фона/реконнекта)
  const refreshNativeSystemPermissions = useCallback(() => {
    if (!isNativeLedAvailable()) return;
    void NativeLed.getDiagnostics()
      .then((diag) => {
        setIgnoringBatteryOpt(Boolean(diag.ignoringBatteryOptimizations));
        setCanScheduleExactAlarms(Boolean(diag.canScheduleExactAlarms));
        const liveDyn = diag.liveDynamic;
        if (liveDyn?.running && typeof liveDyn.stepSeconds === 'number') {
          setState((prev) => {
            const unchanged =
              prev.mode === 'custom-dynamic' &&
              Math.abs(prev.dynamicStepSeconds - liveDyn.stepSeconds) < 0.05 &&
              prev.dynamicStyle === liveDyn.style &&
              prev.dynamicDepth === liveDyn.depth;
            if (unchanged) return prev;
            return {
              ...prev,
              power: true,
              mode: 'custom-dynamic',
              dynamicSource: 'custom',
              dynamicStepSeconds: liveDyn.stepSeconds,
              dynamicStyle: (liveDyn.style as DynamicTransitionStyle) ?? prev.dynamicStyle,
              dynamicDepth: typeof liveDyn.depth === 'number' ? liveDyn.depth : prev.dynamicDepth,
              dynamicSpectrumMode:
                liveDyn.spectrumMode === 'chip' ||
                liveDyn.spectrumMode === 'ring' ||
                liveDyn.spectrumMode === 'gamut'
                  ? liveDyn.spectrumMode
                  : prev.dynamicSpectrumMode,
              dynamicChipStyle:
                liveDyn.chipStyle === 'rainbow-step' ||
                liveDyn.chipStyle === 'soft-breath' ||
                liveDyn.chipStyle === 'smooth-rgb'
                  ? liveDyn.chipStyle
                  : prev.dynamicChipStyle,
            };
          });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isNativeLedAvailable()) return;
    refreshNativeSystemPermissions();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshNativeSystemPermissions();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    let appHandle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) refreshNativeSystemPermissions();
    })
      .then((h) => {
        appHandle = h;
      })
      .catch(() => {});

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (appHandle) void appHandle.remove().catch(() => {});
    };
  }, [refreshNativeSystemPermissions]);

  // ==================== ОБРАБОТЧИКИ ГЛАВНОГО ЭКРАНА И ФИКС КРУГА В МУЗЫКЕ ====================

  const applyMusicColorDirect = useCallback(
    (rgb: RgbColor, commitToReact: boolean) => {
      const { switchedFromRhythm, switchedFromBackdrop } = audioEngine.setBaseColorImmediate(
        rgb,
        true,
      );
      if (switchedFromRhythm || switchedFromBackdrop) {
        setState((prev) => ({
          ...prev,
          color: rgb,
          musicBaseMode: 'color',
          musicSubMode: switchedFromRhythm ? 'pulse' : prev.musicSubMode,
        }));
        if (switchedFromRhythm) {
          showToast('Цвет зафиксирован · Пульс');
        }
      } else if (commitToReact) {
        setState((prev) => ({ ...prev, color: rgb, musicBaseMode: 'color' }));
      }
    },
    [showToast],
  );

  const handleTogglePower = useCallback(() => {
    const nextPower = !stateRef.current.power;
    triggerHaptic('medium', stateRef.current.hapticLevel);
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => {
      const currentlyLight = isLightThemeId(prev.themeId);
      const nextThemeId: AppThemeId = currentlyLight
        ? lastDarkThemeRef.current
        : lastLightThemeRef.current;
      lastNonOledThemeRef.current = nextThemeId;
      return {
        ...prev,
        themeId: nextThemeId,
        theme: themeIdToBaseTheme(nextThemeId),
        oledNightMode: false,
      };
    });
  }, []);

  const handleToggleOledNight = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => {
      const nextOled = !prev.oledNightMode;
      if (nextOled) {
        if (prev.themeId !== 'oled') {
          lastNonOledThemeRef.current = prev.themeId;
        }
        showToast('Ночной OLED-пульт');
        return { ...prev, themeId: 'oled', theme: 'dark', oledNightMode: true };
      }
      const restoreId =
        lastNonOledThemeRef.current === 'oled' ? 'obsidian' : lastNonOledThemeRef.current;
      showToast(`Тема: ${THEME_PALETTES[restoreId].label}`);
      return {
        ...prev,
        themeId: restoreId,
        theme: themeIdToBaseTheme(restoreId),
        oledNightMode: false,
      };
    });
  }, [showToast]);

  const handleSelectThemeId = useCallback(
    (nextId: AppThemeId) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      if (nextId !== 'oled') {
        lastNonOledThemeRef.current = nextId;
        if (isLightThemeId(nextId)) lastLightThemeRef.current = nextId;
        else lastDarkThemeRef.current = nextId;
      }
      setState((prev) => ({
        ...prev,
        themeId: nextId,
        theme: themeIdToBaseTheme(nextId),
        oledNightMode: nextId === 'oled',
      }));
      showToast(`Тема: ${THEME_PALETTES[nextId].label}`);
    },
    [showToast],
  );

  const handleSelectAccentMode = useCallback(
    (accentMode: AppAccentMode) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      setState((prev) => ({ ...prev, accentMode }));
      const labels: Record<AppAccentMode, string> = {
        live: 'Живой (цвет ленты)',
        amber: 'Янтарь',
        ice: 'Лёд',
        jade: 'Нефрит',
        rose: 'Роза',
        mono: 'Монохром',
      };
      showToast(`Акцент: ${labels[accentMode]}`);
    },
    [showToast],
  );

  const handleSelectDomeIntensity = useCallback(
    (domeIntensity: DomeIntensity) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      setState((prev) => ({ ...prev, domeIntensity }));
      const labels: Record<DomeIntensity, string> = {
        rich: 'Насыщенный',
        subtle: 'Мягкий',
        off: 'Выключен',
      };
      showToast(`Световой купол: ${labels[domeIntensity]}`);
    },
    [showToast],
  );

  const handleSelectArcStyle = useCallback(
    (arcStyle: ArcStyle) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      setState((prev) => ({ ...prev, arcStyle }));
      const labels: Record<ArcStyle, string> = {
        classic: 'Классика',
        slim: 'Тонкая',
        bold: 'Выразительная',
      };
      showToast(`Дуга яркости: ${labels[arcStyle]}`);
    },
    [showToast],
  );

  const handleChangeCustomStripName = useCallback((customStripName: string) => {
    setState((prev) => ({ ...prev, customStripName: customStripName.slice(0, 28) }));
  }, []);

  const handleToggleShowColorCode = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => ({ ...prev, showColorCode: !prev.showColorCode }));
  }, []);

  const handleSelectStartTab = useCallback(
    (startTab: StartTabPref) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      setState((prev) => ({ ...prev, startTab }));
      const labels: Record<StartTabPref, string> = {
        last: 'Последняя вкладка',
        light: 'Цвет',
        dynamic: 'Динамика',
        music: 'Музыка',
        scenes: 'Сцены',
      };
      showToast(`Старт: ${labels[startTab]}`);
    },
    [showToast],
  );

  const handleSelectHapticLevel = useCallback(
    (hapticLevel: HapticLevel) => {
      if (hapticLevel !== 'off') {
        triggerHaptic(hapticLevel === 'crisp' ? 'medium' : 'light', hapticLevel);
      }
      setState((prev) => ({
        ...prev,
        hapticLevel,
        hapticsEnabled: hapticLevel !== 'off',
      }));
      const labels: Record<HapticLevel, string> = {
        off: 'Выключен',
        soft: 'Мягкий',
        crisp: 'Чёткий',
      };
      showToast(`Отклик: ${labels[hapticLevel]}`);
    },
    [showToast],
  );

  const buildCurrentBackdrop = useCallback((fromTab: DockTab): MusicBackdrop => {
    const s = stateRef.current;
    if (fromTab === 'dynamic' || s.mode === 'custom-dynamic') {
      if (s.dynamicStyle === 'spectrum') {
        const musicSpecMode: SpectrumSubMode =
          s.dynamicSpectrumMode === 'chip' ? 'ring' : s.dynamicSpectrumMode;
        return {
          sourceTab: 'dynamic',
          kind: 'dynamic',
          label: musicSpecMode === 'ring' ? 'Весь RGB · Круг' : 'Весь RGB · Макс.',
          color: { ...s.color },
          brightness: s.dynamicBrightness,
          dynamicColors: [...FULL_SPECTRUM_PRESET.colors],
          dynamicStyle: 'spectrum',
          dynamicSpectrumMode: musicSpecMode,
          dynamicStepSeconds: Math.max(5, Math.min(180, s.dynamicStepSeconds)),
          dynamicDepth: s.dynamicDepth,
          dynamicBrightness: s.dynamicBrightness,
        };
      }
      const all = [...BUILTIN_DYNAMIC_PRESETS, ...s.savedDynamicPresets];
      const match = all.find(
        (p) =>
          p.style === s.dynamicStyle &&
          p.colors.length === s.dynamicColors.length &&
          p.colors.every((c, i) => c === s.dynamicColors[i]),
      );
      const baseName =
        match?.name ?? DYNAMIC_STYLES.find((st) => st.id === s.dynamicStyle)?.label ?? 'Динамика';
      return {
        sourceTab: 'dynamic',
        kind: 'dynamic',
        label: `${baseName} · ${s.dynamicColors.length} цв.`,
        color: hexToRgb(s.dynamicColors[0] ?? '#FF7A1F'),
        brightness: s.dynamicBrightness,
        dynamicColors: [...s.dynamicColors],
        dynamicStyle: s.dynamicStyle,
        dynamicStepSeconds: s.dynamicStepSeconds,
        dynamicDepth: s.dynamicDepth,
        dynamicBrightness: s.dynamicBrightness,
      };
    }

    const matchedScene = findMatchingScene(s.color, s.brightness, s.mode === 'static');
    if (fromTab === 'scenes' || matchedScene) {
      const sceneLabel =
        matchedScene === 'cinema'
          ? 'Кино'
          : matchedScene === 'focus'
            ? 'Фокус'
            : matchedScene === 'sunset'
              ? 'Закат'
              : matchedScene === 'nightlight'
                ? 'Ночник'
                : describeRgbColor(s.color);
      return {
        sourceTab: 'scenes',
        kind: 'scene',
        label: sceneLabel,
        color: { ...s.color },
        brightness: s.brightness,
      };
    }

    return {
      sourceTab: 'light',
      kind: 'static',
      label: describeRgbColor(s.color),
      color: { ...s.color },
      brightness: s.brightness,
    };
  }, []);

  const handleDockChange = useCallback(
    (nextTab: DockTab) => {
      const prevTab = dockTabRef.current;
      triggerHaptic('light', stateRef.current.hapticLevel);
      setToastText(null);
      setDockTab(nextTab);

      // Запускаем переключение движка в следующем macrotask внутри startTransition (0 Long Tasks на 4× CPU)
      window.setTimeout(() => {
        if (dockTabRef.current !== nextTab) return;

        if (nextTab === 'light') {
          setCircadianSession(null);
          if (stateRef.current.mode !== 'static') {
            startTransition(() => {
              setState((prev) => ({ ...prev, mode: 'static' }));
            });
            bleManager.sendColorSmooth(stateRef.current.color, stateRef.current.brightness, true);
          }
          return;
        }

        if (nextTab === 'scenes') {
          if (stateRef.current.mode !== 'static' && stateRef.current.mode !== 'circadian') {
            startTransition(() => {
              setState((prev) => ({ ...prev, mode: 'static' }));
            });
            bleManager.sendColorSmooth(stateRef.current.color, stateRef.current.brightness, true);
          }
          return;
        }

        if (nextTab === 'dynamic') {
          setCircadianSession(null);
          if (stateRef.current.dynamicSource === 'custom') {
            startTransition(() => {
              setState((prev) => ({ ...prev, mode: 'custom-dynamic' }));
            });
          } else {
            const targetMode = lastHardwareModeRef.current;
            startTransition(() => {
              setState((prev) => ({ ...prev, mode: targetMode }));
            });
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
          if (stateRef.current.mode === 'custom-dynamic') {
            customDynamicEngine.stop();
          }
          window.setTimeout(() => {
            if (dockTabRef.current !== 'music') return;
            if (prevTab !== 'music') {
              const backdrop = buildCurrentBackdrop(prevTab);
              startTransition(() => {
                setState((prev) => ({
                  ...prev,
                  mode: 'music',
                  musicBackdrop: backdrop,
                  musicBaseMode: 'inherit',
                }));
              });
            } else {
              startTransition(() => {
                setState((prev) => ({ ...prev, mode: 'music' }));
              });
            }
          }, 56);
        }
      }, 64);
    },
    [buildCurrentBackdrop],
  );

  const handleWheelDrag = useCallback(
    (rgb: RgbColor) => {
      if (stateRef.current.mode === 'music') {
        applyMusicColorDirect(rgb, false);
        return;
      }
      bleManager.sendDragSmooth(rgb, stateRef.current.brightness);
    },
    [applyMusicColorDirect],
  );

  const applyWheelCommit = useCallback(
    (rgb: RgbColor, smooth: boolean) => {
      if (
        dockTabRef.current === 'dynamic' &&
        stateRef.current.dynamicSource === 'custom' &&
        stateRef.current.dynamicStyle !== 'spectrum'
      ) {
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

      if (stateRef.current.mode === 'music') {
        applyMusicColorDirect(rgb, true);
        return;
      }

      const wasSpectrumOrHardware =
        stateRef.current.dynamicStyle === 'spectrum' ||
        (dockTabRef.current === 'dynamic' && stateRef.current.dynamicSource === 'hardware');

      setCircadianSession(null);
      if (smooth) {
        bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
      } else {
        bleManager.sendColor(rgb, stateRef.current.brightness, true);
      }
      if (wasSpectrumOrHardware && dockTabRef.current !== 'light') {
        setDockTab('light');
      }
      setState((prev) => ({
        ...prev,
        color: rgb,
        mode: 'static',
      }));
    },
    [applyMusicColorDirect],
  );

  const handleWheelTap = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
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

  const handleQuickWarmWhite = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
      if (stateRef.current.mode === 'music') {
        applyMusicColorDirect(rgb, true);
      } else {
        setCircadianSession(null);
        bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
        setState((prev) => ({ ...prev, color: rgb, mode: 'static' }));
      }
      showToast('Тёплый белый · 2700K');
    },
    [applyMusicColorDirect, showToast],
  );

  const handleWheelPoleCross = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
  }, []);

  const handleSelectSwatch = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      if (stateRef.current.mode === 'music') {
        applyMusicColorDirect(rgb, true);
        return;
      }
      setCircadianSession(null);
      bleManager.sendColorSmooth(rgb, stateRef.current.brightness, false);
      setState((prev) => ({ ...prev, color: rgb, mode: 'static' }));
    },
    [applyMusicColorDirect],
  );

  const handleSelectScene = useCallback(
    (scene: ScenePreset) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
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

  // ==================== ОБРАБОТЧИКИ МОМЕНТОВ ====================

  const handleSaveCurrentMoment = useCallback(
    (name: string) => {
      triggerHaptic('success', stateRef.current.hapticLevel);
      const s = stateRef.current;
      const modeKind: RoomMoment['mode'] =
        s.mode === 'music' ? 'music' : s.mode === 'custom-dynamic' ? 'custom-dynamic' : 'static';
      const entry: RoomMoment = {
        id: `mom-${Date.now().toString(36)}`,
        name: name.trim().slice(0, 24) || `Момент ${s.moments.length + 1}`,
        mode: modeKind,
        color: { ...s.color },
        brightness: s.brightness,
        ...(modeKind === 'custom-dynamic'
          ? {
              dynamicColors: [...s.dynamicColors],
              dynamicStyle: s.dynamicStyle,
              dynamicStepSeconds: s.dynamicStepSeconds,
              dynamicDepth: s.dynamicDepth,
            }
          : {}),
        ...(modeKind === 'music'
          ? {
              musicSubMode: s.musicSubMode,
              musicTuning: { ...s.musicTuning },
            }
          : {}),
      };
      setState((prev) => ({
        ...prev,
        moments: [entry, ...prev.moments].slice(0, 16),
      }));
      showToast(`Момент «${entry.name}» сохранён`);
    },
    [showToast],
  );

  const handleApplyMoment = useCallback(
    (moment: RoomMoment) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
      setCircadianSession(null);
      const wasOff = !stateRef.current.power;

      if (moment.mode === 'custom-dynamic' && moment.dynamicColors?.length) {
        setDockTab('dynamic');
        setState((prev) => ({
          ...prev,
          power: true,
          mode: 'custom-dynamic',
          dynamicSource: 'custom',
          dynamicColors: [...(moment.dynamicColors ?? prev.dynamicColors)],
          dynamicStyle: moment.dynamicStyle ?? prev.dynamicStyle,
          dynamicStepSeconds: moment.dynamicStepSeconds ?? prev.dynamicStepSeconds,
          dynamicDepth: moment.dynamicDepth ?? prev.dynamicDepth,
          dynamicBrightness: moment.brightness,
          brightness: moment.brightness,
        }));
      } else if (moment.mode === 'music') {
        setDockTab('music');
        setState((prev) => ({
          ...prev,
          power: true,
          mode: 'music',
          color: { ...moment.color },
          brightness: moment.brightness,
          musicSubMode: moment.musicSubMode ?? prev.musicSubMode,
          musicTuning: moment.musicTuning ? { ...moment.musicTuning } : prev.musicTuning,
        }));
      } else {
        setState((prev) => ({
          ...prev,
          power: true,
          mode: 'static',
          color: { ...moment.color },
          brightness: moment.brightness,
        }));
        if (wasOff) {
          bleManager.sendPowerSmooth(true, moment.color, moment.brightness);
        }
        bleManager.sendColorSmooth(moment.color, moment.brightness, true);
      }

      if (wasOff && moment.mode !== 'static') {
        bleManager.sendPower(true);
      }
      showToast(`Момент: ${moment.name}`);
    },
    [showToast],
  );

  const handleDeleteMoment = useCallback(
    (id: string) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
      setState((prev) => ({
        ...prev,
        moments: prev.moments.filter((m) => m.id !== id),
      }));
      showToast('Момент удалён');
    },
    [showToast],
  );

  // ==================== ЦИРКАДНЫЕ, СВОТЧИ, ФОТО ====================

  const handleStartCircadian = useCallback(
    (kind: CircadianKind, durationMin: number) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    setCircadianSession(null);
    setCircadianView(null);
    setState((prev) => ({ ...prev, mode: 'static' }));
    showToast('Циркадная сцена остановлена');
  }, [showToast]);

  const handleToggleNightlightFade = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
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
      triggerHaptic('light', stateRef.current.hapticLevel);
      showToast('Этот цвет уже сохранён');
      return;
    }
    triggerHaptic('success', stateRef.current.hapticLevel);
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
      triggerHaptic('medium', stateRef.current.hapticLevel);
      setState((prev) => ({
        ...prev,
        customSwatches: prev.customSwatches.filter((item) => item.id !== id),
      }));
      showToast('Цвет удалён');
    },
    [showToast],
  );

  const handleApplyPhotoColor = useCallback(
    (rgb: RgbColor) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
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
      triggerHaptic('success', stateRef.current.hapticLevel);
      setCircadianSession(null);
      setSelectedDynamicIndex(0);
      setDockTab('dynamic');
      setState((prev) => ({
        ...prev,
        power: true,
        dynamicSource: 'custom',
        dynamicColors: [...hexColors],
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
    bleManager.sendDragSmooth(stateRef.current.color, val);
  }, []);

  const handleBrightnessStep = useCallback((val: number) => {
    if (stateRef.current.mode === 'music') {
      audioEngine.updateRuntimeParams({ baseBrightness: val });
      setState((prev) => ({ ...prev, brightness: val }));
      return;
    }
    if (stateRef.current.mode === 'custom-dynamic') {
      customDynamicEngine.updateParams({ baseBrightness: val });
      setState((prev) => ({ ...prev, brightness: val, dynamicBrightness: val }));
      return;
    }
    bleManager.sendBrightnessSmooth(stateRef.current.color, val);
    setState((prev) => ({ ...prev, brightness: val }));
  }, []);

  const handleBrightnessCommit = useCallback((val: number) => {
    if (stateRef.current.mode === 'custom-dynamic') {
      customDynamicEngine.updateParams({ baseBrightness: val });
      setState((prev) => ({ ...prev, brightness: val, dynamicBrightness: val }));
      return;
    }
    if (stateRef.current.mode !== 'music') {
      bleManager.sendBrightness(stateRef.current.color, val, true);
    }
    setState((prev) => ({ ...prev, brightness: val }));
  }, []);

  // ==================== ОБРАБОТЧИКИ СТУДИИ ДИНАМИКИ ====================

  const handleDynamicSourceChange = useCallback((src: 'custom' | 'hardware') => {
    triggerHaptic('light', stateRef.current.hapticLevel);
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    setSelectedDynamicIndex(index);
  }, []);

  const handleUpdateDynamicStepColor = useCallback((index: number, hex: string) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    const next = [...stateRef.current.dynamicColors];
    if (index >= 0 && index < next.length) next[index] = hex;
    customDynamicEngine.updateParams({ colors: next, immediate: true });
    setState((prev) => ({ ...prev, dynamicColors: next }));
    if (stateRef.current.mode !== 'custom-dynamic') {
      bleManager.sendColor(hexToRgb(hex), stateRef.current.brightness, true);
    }
  }, []);

  const handleAddColorStep = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    const currentHex = rgbToHex(stateRef.current.color);
    const fallbackPalette = [
      '#2CE0B8',
      '#FF5277',
      '#5570FF',
      '#FFD15C',
      '#A64DFF',
      '#FF7833',
      '#14C4E8',
      '#FF3B14',
      '#39D97A',
      '#FF9E42',
    ];
    const nextIdx = stateRef.current.dynamicColors.length;
    const nextHex = stateRef.current.dynamicColors.includes(currentHex)
      ? (fallbackPalette.find((c) => !stateRef.current.dynamicColors.includes(c)) ??
        fallbackPalette[nextIdx % fallbackPalette.length])
      : currentHex;
    setState((prev) => ({
      ...prev,
      dynamicColors: [...prev.dynamicColors, nextHex],
    }));
    setSelectedDynamicIndex(nextIdx);
  }, []);

  const handleDuplicateColorStep = useCallback((index: number) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => {
      const next = [...prev.dynamicColors];
      const target = next[index] ?? '#FF8429';
      next.splice(index + 1, 0, target);
      return { ...prev, dynamicColors: next };
    });
    setSelectedDynamicIndex(index + 1);
  }, []);

  const handleRemoveColorStep = useCallback((index: number) => {
    if (stateRef.current.dynamicColors.length <= 2) return;
    triggerHaptic('medium', stateRef.current.hapticLevel);
    setState((prev) => ({
      ...prev,
      dynamicColors: prev.dynamicColors.filter((_, i) => i !== index),
    }));
    setSelectedDynamicIndex((prevIdx) => Math.max(0, Math.min(prevIdx, index - 1)));
  }, []);

  const handleMoveColorStep = useCallback((index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= stateRef.current.dynamicColors.length) return;
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => {
      const next = [...prev.dynamicColors];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return { ...prev, dynamicColors: next };
    });
    setSelectedDynamicIndex(target);
  }, []);

  const handleReplaceDynamicColors = useCallback(
    (colors: string[]) => {
      if (colors.length < 2) return;
      triggerHaptic('light', stateRef.current.hapticLevel);
      setSelectedDynamicIndex((prev) => Math.min(prev, colors.length - 1));
      setState((prev) => ({ ...prev, dynamicColors: [...colors] }));
      showToast(`Палитра: ${colors.length} цв.`);
    },
    [showToast],
  );

  const handleDynamicStyleChange = useCallback((nextStyle: DynamicTransitionStyle) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    startTransition(() => {
      setState((prev) => {
        let nextStep = prev.dynamicStepSeconds;
        if (nextStyle === 'spectrum' && nextStep < 5) {
          nextStep = FULL_SPECTRUM_PRESET.stepSeconds;
        } else if (nextStyle !== 'spectrum' && nextStep > 30) {
          nextStep = 4.0;
        }
        return { ...prev, dynamicStyle: nextStyle, dynamicStepSeconds: nextStep };
      });
    });
  }, []);

  const handleStartFullSpectrum = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setCircadianSession(null);
    const isInMusic = dockTabRef.current === 'music';
    startTransition(() => {
      setState((prev) => {
        const cycleSec =
          prev.dynamicStyle === 'spectrum' && prev.dynamicStepSeconds >= 5
            ? prev.dynamicStepSeconds
            : FULL_SPECTRUM_PRESET.stepSeconds;
        return {
          ...prev,
          power: true,
          dynamicSource: 'custom',
          dynamicStyle: 'spectrum',
          dynamicStepSeconds: cycleSec,
          dynamicDepth:
            prev.dynamicStyle === 'spectrum'
              ? prev.dynamicDepth
              : (FULL_SPECTRUM_PRESET.depth ?? 85),
          mode: isInMusic ? 'music' : 'custom-dynamic',
          musicBaseMode: isInMusic ? 'dynamic' : prev.musicBaseMode,
        };
      });
    });
    window.setTimeout(() => {
      const subLabel =
        stateRef.current.dynamicSpectrumMode === 'chip'
          ? 'Без BT (чип)'
          : stateRef.current.dynamicSpectrumMode === 'ring'
            ? 'чистый 360° круг'
            : 'макс. цветов';
      showToast(isInMusic ? 'Музыка поверх: Весь RGB' : `Весь RGB · ${subLabel}`);
    }, 110);
  }, [showToast]);

  const handleChangeSpectrumMode = useCallback(
    (spectrumMode: SpectrumSubMode) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      const nextDepth =
        spectrumMode === 'ring' && stateRef.current.dynamicDepth === 85
          ? 100
          : stateRef.current.dynamicDepth;
      customDynamicEngine.updateParams({
        spectrumMode,
        chipStyle: stateRef.current.dynamicChipStyle,
        depth: nextDepth,
        immediate: true,
      });
      if (stateRef.current.mode === 'music') {
        audioEngine.updateRuntimeParams({
          dynamicLayer: {
            colorsHex: stateRef.current.dynamicColors,
            colorsRgb: stateRef.current.dynamicColors.map(hexToRgb),
            style: stateRef.current.dynamicStyle,
            spectrumMode: spectrumMode === 'chip' ? 'ring' : spectrumMode,
            stepSeconds: stateRef.current.dynamicStepSeconds,
            depth: nextDepth,
            brightness: stateRef.current.dynamicBrightness,
            label: currentDynamicEffectLabel,
          },
        });
      }
      startTransition(() => {
        setState((prev) => ({
          ...prev,
          dynamicSpectrumMode: spectrumMode,
          dynamicDepth: nextDepth,
        }));
      });
      showToast(
        spectrumMode === 'chip'
          ? 'Весь RGB · Без BT (чип ленты)'
          : spectrumMode === 'ring'
            ? 'Весь RGB · чистый 360° круг'
            : 'Весь RGB · макс. цветов (весь охват)',
      );
    },
    [currentDynamicEffectLabel, showToast],
  );

  const handleChangeChipStyle = useCallback(
    (chipStyle: ChipSpectrumStyle) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      customDynamicEngine.updateParams({ chipStyle, immediate: true });
      startTransition(() => {
        setState((prev) => ({ ...prev, dynamicChipStyle: chipStyle }));
      });
      const meta = CHIP_SPECTRUM_STYLES.find((c) => c.id === chipStyle);
      showToast(`Чип ленты: ${meta?.label ?? 'Плавный RGB'}`);
    },
    [showToast],
  );

  const handleExitFullSpectrum = useCallback(() => {
    if (
      stateRef.current.mode === 'custom-dynamic' &&
      stateRef.current.dynamicStyle === 'spectrum'
    ) {
      const curColor = customDynamicEngine.getSnapshot().currentColor ?? stateRef.current.color;
      setState((prev) => ({ ...prev, mode: 'static', color: curColor }));
      bleManager.sendColorSmooth(curColor, stateRef.current.brightness, false);
    }
  }, []);

  const handleDynamicTempoDrag = useCallback((sec: number) => {
    customDynamicEngine.updateParams({ stepSeconds: sec, immediate: false });
  }, []);

  const handleDynamicTempoCommit = useCallback((sec: number) => {
    customDynamicEngine.updateParams({ stepSeconds: sec, immediate: true });
    setState((prev) => ({ ...prev, dynamicStepSeconds: sec }));
  }, []);

  const handleDynamicDepthDrag = useCallback(
    (depth: number) => {
      const rounded = Math.round(depth);
      customDynamicEngine.updateParams({ depth: rounded, immediate: false });
      if (stateRef.current.mode === 'music') {
        audioEngine.updateRuntimeParams({
          dynamicLayer: {
            colorsHex: stateRef.current.dynamicColors,
            colorsRgb: stateRef.current.dynamicColors.map(hexToRgb),
            style: stateRef.current.dynamicStyle,
            spectrumMode: stateRef.current.dynamicSpectrumMode,
            stepSeconds: stateRef.current.dynamicStepSeconds,
            depth: rounded,
            brightness: stateRef.current.dynamicBrightness,
            label: currentDynamicEffectLabel,
          },
        });
      }
    },
    [currentDynamicEffectLabel],
  );

  const handleDynamicDepthCommit = useCallback((depth: number) => {
    const rounded = Math.round(depth);
    customDynamicEngine.updateParams({ depth: rounded, immediate: true });
    setState((prev) => ({ ...prev, dynamicDepth: rounded }));
  }, []);

  const handleDynamicBrightnessDrag = useCallback((br: number) => {
    customDynamicEngine.updateParams({ baseBrightness: br, immediate: false });
  }, []);

  const handleDynamicBrightnessCommit = useCallback((br: number) => {
    const rounded = Math.round(br);
    customDynamicEngine.updateParams({ baseBrightness: rounded, immediate: true });
    setState((prev) => ({ ...prev, dynamicBrightness: rounded, brightness: rounded }));
  }, []);

  const handleApplyDynamicPreset = useCallback(
    (preset: CustomDynamicPreset) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      const nextDepth = preset.depth ?? 72;
      const nextBr = preset.brightness ?? stateRef.current.brightness;
      const isInMusic = dockTabRef.current === 'music';
      startTransition(() => {
        setSelectedDynamicIndex(0);
        setState((prev) => ({
          ...prev,
          dynamicSource: 'custom',
          dynamicColors: [...preset.colors],
          dynamicStyle: preset.style,
          dynamicSpectrumMode: preset.spectrumMode ?? prev.dynamicSpectrumMode,
          dynamicStepSeconds: preset.stepSeconds,
          dynamicDepth: nextDepth,
          dynamicBrightness: nextBr,
          brightness: isInMusic ? prev.brightness : nextBr,
          mode: isInMusic ? 'music' : 'custom-dynamic',
          musicBaseMode: isInMusic ? 'dynamic' : prev.musicBaseMode,
        }));
      });
      window.setTimeout(() => {
        showToast(isInMusic ? `Музыка поверх: ${preset.name}` : `Эффект: ${preset.name}`);
      }, 115);
    },
    [showToast],
  );

  const handleSaveNamedDynamicPreset = useCallback(
    (name: string) => {
      triggerHaptic('success', stateRef.current.hapticLevel);
      const s = stateRef.current;
      const entry: CustomDynamicPreset = {
        id: `user-${Date.now().toString(36)}`,
        name: name.trim().slice(0, 28) || `Эффект ${s.savedDynamicPresets.length + 1}`,
        colors: [...s.dynamicColors],
        style: s.dynamicStyle,
        ...(s.dynamicStyle === 'spectrum' ? { spectrumMode: s.dynamicSpectrumMode } : {}),
        stepSeconds: s.dynamicStepSeconds,
        depth: s.dynamicDepth,
        brightness: s.dynamicBrightness,
      };
      setState((prev) => ({
        ...prev,
        savedDynamicPresets: [...prev.savedDynamicPresets, entry].slice(-24),
      }));
      showToast(`Сохранён эффект «${entry.name}»`);
    },
    [showToast],
  );

  const handleDeleteSavedDynamicPreset = useCallback(
    (id: string) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
      setState((prev) => ({
        ...prev,
        savedDynamicPresets: prev.savedDynamicPresets.filter((p) => p.id !== id),
      }));
      showToast('Эффект удалён');
    },
    [showToast],
  );

  const handleHardwareDynamicModeChange = useCallback((nextMode: StripMode) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => ({ ...prev, musicSource: source }));
  }, []);

  const handleMusicSubMode = useCallback((subMode: MusicSubMode) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => ({ ...prev, musicSubMode: subMode }));
  }, []);

  const handleMusicPalette = useCallback((palette: MusicPaletteId) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => ({ ...prev, musicPalette: palette }));
  }, []);

  const handleMusicBaseModeChange = useCallback(
    (baseMode: MusicBaseMode) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      audioEngine.setBaseMode(baseMode);
      setState((prev) => ({ ...prev, musicBaseMode: baseMode }));
      if (baseMode === 'inherit' && stateRef.current.musicBackdrop) {
        showToast(`База: ${stateRef.current.musicBackdrop.label}`);
      } else if (baseMode === 'dynamic') {
        showToast(`Музыка поверх эффекта (${stateRef.current.dynamicColors.length} цв.)`);
      } else if (baseMode === 'color') {
        showToast('База: свой цвет');
      }
    },
    [showToast],
  );

  const handleRestoreMusicBackdrop = useCallback(() => {
    handleMusicBaseModeChange('inherit');
  }, [handleMusicBaseModeChange]);

  const handleOpenStudioFromMusic = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setTuningSheetOpen(false);
    audioEngine.setBaseMode('dynamic');
    setState((prev) => ({ ...prev, musicBaseMode: 'dynamic' }));
    setStudioSheetMounted(true);
    window.requestAnimationFrame(() => setStudioSheetOpen(true));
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    audioEngine.setTuning(patch);
    setState((prev) => ({
      ...prev,
      musicTuning: { ...prev.musicTuning, ...patch },
    }));
  }, []);

  const handleApplyTuningPreset = useCallback(
    (tuning: MusicTuningConfig, label: string) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      audioEngine.setTuning(tuning);
      setState((prev) => ({ ...prev, musicTuning: { ...tuning } }));
      showToast(`Профиль: ${label}`);
    },
    [showToast],
  );

  const handleRetryAudioSource = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    const preferDemo =
      !isNativeAndroid() && stateRef.current.musicSource === 'device' && ble.isDemo;
    void audioEngine.start(stateRef.current.musicSource, preferDemo);
  }, [ble.isDemo]);

  const handleStartPlaybackCapture = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    void audioEngine.startAndroidPlaybackCapture();
  }, []);

  const handleStartDemoBeat = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    void audioEngine.start(stateRef.current.musicSource, true);
  }, []);

  // ==================== ОБРАБОТЧИКИ ТАЙМЕРА И РАСПИСАНИЙ ====================

  const handleApplyTimer = useCallback(
    (next: PersistedTimerState) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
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
      triggerHaptic('light', stateRef.current.hapticLevel);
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
    triggerHaptic('light', stateRef.current.hapticLevel);
    fadeStartBrightnessRef.current = null;
    setState((prev) => ({ ...prev, activeTimer: null }));
    showToast('Таймер отключён');
  }, [showToast]);

  const handleChangeDefaultSoftFade = useCallback((enabled: boolean) => {
    setState((prev) => ({ ...prev, timerSoftFadeDefault: enabled }));
  }, []);

  const handleAddSchedule = useCallback(
    (schedule: LedSchedule) => {
      triggerHaptic('success', stateRef.current.hapticLevel);
      setState((prev) => ({
        ...prev,
        schedules: [...prev.schedules, schedule].slice(0, MAX_SCHEDULES),
      }));
      showToast(`Расписание на ${formatScheduleClock(schedule.hour, schedule.minute)} добавлено`);
    },
    [showToast],
  );

  const handleToggleSchedule = useCallback((id: string) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => ({
      ...prev,
      schedules: prev.schedules.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
    }));
  }, []);

  const handleDeleteSchedule = useCallback(
    (id: string) => {
      triggerHaptic('medium', stateRef.current.hapticLevel);
      setState((prev) => ({
        ...prev,
        schedules: prev.schedules.filter((s) => s.id !== id),
      }));
      showToast('Расписание удалено');
    },
    [showToast],
  );

  // ==================== ОБРАБОТЧИКИ ШТОРКИ УСТРОЙСТВА ====================

  const handleChangeChannelOrder = useCallback((order: ChannelOrder) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    bleManager.setConfig({ channelOrder: order });
    setState((prev) => ({ ...prev, channelOrder: order }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
  }, []);

  const handleChangeProtocol = useCallback((protocolOverride: ProtocolSelection) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    bleManager.setConfig({ protocolOverride });
    setState((prev) => ({ ...prev, protocolOverride }));
  }, []);

  const handleChangeCalibrationProfile = useCallback((profile: LedCalibrationProfile) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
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

  const handleChangeStaticDimming = useCallback(
    (staticDimming: StaticDimmingMode) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      const nextCal = { ...stateRef.current.calibration, staticDimming };
      bleManager.setConfig({ calibration: nextCal });
      setState((prev) => ({ ...prev, calibration: nextCal }));
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true, true);
      showToast(
        staticDimming === 'hardware'
          ? 'Яркость: регистр BR (с предкомпенсацией)'
          : 'Яркость: точный ШИМ (20 м)',
      );
    },
    [showToast],
  );

  const handleChangeTurnOnFloors = useCallback((floorG: number, floorB: number) => {
    const nextG = Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(floorG)));
    const nextB = Math.max(MIN_TURN_ON_FLOOR, Math.min(MAX_TURN_ON_FLOOR, Math.round(floorB)));
    const nextCal = {
      ...stateRef.current.calibration,
      turnOnFloorG: nextG,
      turnOnFloorB: nextB,
    };
    bleManager.setConfig({ calibration: nextCal });
    setState((prev) => ({ ...prev, calibration: nextCal }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true, true);
  }, []);

  const handleResetCalibration = useCallback(() => {
    triggerHaptic('medium', stateRef.current.hapticLevel);
    const resetCal = {
      profile: DEFAULT_CALIBRATION_CONFIG.profile,
      balance: { ...DEFAULT_CALIBRATION_CONFIG.balance },
      staticDimming: DEFAULT_CALIBRATION_CONFIG.staticDimming,
      turnOnFloorG: DEFAULT_CALIBRATION_CONFIG.turnOnFloorG,
      turnOnFloorB: DEFAULT_CALIBRATION_CONFIG.turnOnFloorB,
    };
    bleManager.setConfig({ calibration: resetCal, channelOrder: 'RGB' });
    setState((prev) => ({ ...prev, calibration: resetCal, channelOrder: 'RGB' }));
    bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true, true);
    showToast('Калибровка сброшена (Ореол 20м · G8/B9)');
  }, [showToast]);

  const handleTestCalibrationPreset = useCallback(
    (color: RgbColor, brightness: number, label: string) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      const wasOff = !stateRef.current.power;
      if (wasOff) {
        bleManager.sendPower(true);
      }
      // BLE-команда уходит мгновенно; React state и Toast разнесены по кадрам (0 Long Tasks под 4× CPU)
      bleManager.sendColor(color, brightness, true, true);
      window.setTimeout(() => {
        setCircadianSession(null);
        setState((prev) => ({
          ...prev,
          power: true,
          mode: 'static',
          color,
          brightness,
        }));
      }, 42);
      window.setTimeout(() => {
        showToast(`Тест: ${label}`);
      }, 95);
    },
    [showToast],
  );

  const handleChangeTransitionSpeed = useCallback((transitionSpeed: TransitionSpeedMode) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    bleManager.setConfig({ transitionSpeed });
    setState((prev) => ({ ...prev, transitionSpeed }));
  }, []);

  const handleChangeStreamSmoothness = useCallback(
    (streamSmoothness: StreamSmoothnessMode) => {
      triggerHaptic('light', stateRef.current.hapticLevel);
      bleManager.setConfig({ streamSmoothness });
      setState((prev) => ({ ...prev, streamSmoothness }));
      const label =
        streamSmoothness === 'standard'
          ? '20 Гц (Стандарт)'
          : streamSmoothness === 'adaptive'
            ? 'Макс (адаптивно)'
            : '30 Гц (Ультра)';
      showToast(`Плавность потока: ${label}`);
    },
    [showToast],
  );

  const handleConnectDevice = useCallback(async (device: BleDeviceInfo) => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    const ok = await bleManager.connect(device);
    if (ok) {
      triggerHaptic('success', stateRef.current.hapticLevel);
      bleManager.sendColor(stateRef.current.color, stateRef.current.brightness, true);
    }
  }, []);

  const handleConnectWebBluetooth = useCallback(async () => {
    const ok = await bleManager.connectWebBluetooth();
    if (ok) {
      triggerHaptic('success', stateRef.current.hapticLevel);
    }
  }, []);

  const handleEnableDemo = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    bleManager.enableDemoMode();
  }, []);

  const handleDisconnect = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    void bleManager.disconnect();
  }, []);

  const handleToggleBackgroundMode = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    setState((prev) => {
      const next = !prev.backgroundModeEnabled;
      showToast(next ? 'Работа в фоне включена' : 'Работа в фоне отключена');
      return { ...prev, backgroundModeEnabled: next };
    });
  }, [showToast]);

  const handleRequestIgnoreBatteryOpt = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    if (!isNativeLedAvailable()) {
      showToast('Доступно в Android-приложении');
      return;
    }
    void NativeLed.requestIgnoreBatteryOptimizations()
      .then((res) => {
        setIgnoringBatteryOpt(Boolean(res.ignoring));
        if (res.ignoring) showToast('Ограничения батареи уже сняты');
      })
      .catch(() => {
        showToast('Откройте настройки батареи Android вручную');
      });
  }, [showToast]);

  const handleRequestExactAlarms = useCallback(() => {
    triggerHaptic('light', stateRef.current.hapticLevel);
    if (!isNativeLedAvailable()) {
      showToast('Доступно в Android-приложении');
      return;
    }
    void NativeLed.openExactAlarmSettings()
      .then((res) => {
        if (res.granted) {
          setCanScheduleExactAlarms(true);
          showToast('Точные таймеры уже разрешены');
        }
      })
      .catch(() => {
        showToast('Откройте настройки будильников Android');
      });
  }, [showToast]);

  const handleUpdateFound = useCallback((info: AppUpdateInfo, currentVer: string) => {
    setRunningVersion(currentVer);
    setAvailableUpdate(info);
    setDeviceSheetOpen(false);
    setUpdateSheetTarget(info);
  }, []);

  const cancelSheetUnmount = useCallback((key: string) => {
    const id = sheetUnmountTimersRef.current[key];
    if (id !== undefined) {
      window.clearTimeout(id);
      delete sheetUnmountTimersRef.current[key];
    }
  }, []);

  const scheduleSheetUnmount = useCallback(
    (key: string, unmount: () => void) => {
      cancelSheetUnmount(key);
      sheetUnmountTimersRef.current[key] = window.setTimeout(() => {
        delete sheetUnmountTimersRef.current[key];
        unmount();
      }, 560);
    },
    [cancelSheetUnmount],
  );

  const handleOpenDeviceSheet = useCallback(() => {
    cancelSheetUnmount('device');
    setDeviceSheetMounted(true);
    window.setTimeout(() => setDeviceSheetOpen(true), 32);
    refreshNativeSystemPermissions();
  }, [cancelSheetUnmount, refreshNativeSystemPermissions]);
  const handleCloseDeviceSheet = useCallback(() => {
    startTransition(() => setDeviceSheetOpen(false));
    scheduleSheetUnmount('device', () => startTransition(() => setDeviceSheetMounted(false)));
  }, [scheduleSheetUnmount]);

  const handleOpenTimerSheet = useCallback(() => {
    cancelSheetUnmount('timer');
    setTimerSheetMounted(true);
    window.requestAnimationFrame(() => setTimerSheetOpen(true));
    refreshNativeSystemPermissions();
  }, [cancelSheetUnmount, refreshNativeSystemPermissions]);
  const handleCloseTimerSheet = useCallback(() => {
    setTimerSheetOpen(false);
    scheduleSheetUnmount('timer', () => setTimerSheetMounted(false));
  }, [scheduleSheetUnmount]);

  const handleOpenPhotoSheet = useCallback(() => {
    cancelSheetUnmount('photo');
    setPhotoSheetMounted(true);
    window.requestAnimationFrame(() => setPhotoSheetOpen(true));
  }, [cancelSheetUnmount]);
  const handleClosePhotoSheet = useCallback(() => {
    setPhotoSheetOpen(false);
    scheduleSheetUnmount('photo', () => setPhotoSheetMounted(false));
  }, [scheduleSheetUnmount]);

  const handleOpenTuningSheet = useCallback(() => {
    cancelSheetUnmount('tuning');
    setTuningSheetMounted(true);
    window.requestAnimationFrame(() => setTuningSheetOpen(true));
  }, [cancelSheetUnmount]);
  const handleCloseTuningSheet = useCallback(() => {
    setTuningSheetOpen(false);
    scheduleSheetUnmount('tuning', () => setTuningSheetMounted(false));
  }, [scheduleSheetUnmount]);

  const handleOpenStudioSheet = useCallback(() => {
    cancelSheetUnmount('studio');
    setStudioSheetMounted(true);
    window.requestAnimationFrame(() => setStudioSheetOpen(true));
  }, [cancelSheetUnmount]);
  const handleCloseStudioSheet = useCallback(() => {
    setStudioSheetOpen(false);
    scheduleSheetUnmount('studio', () => setStudioSheetMounted(false));
  }, [scheduleSheetUnmount]);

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

  const nextScheduleBadge = useMemo(() => {
    const next = findNextActiveSchedule(state.schedules);
    if (!next) return null;
    return formatScheduleClock(next.schedule.hour, next.schedule.minute);
  }, [state.schedules]);

  const isEditingCustomDynamic = dockTab === 'dynamic' && state.dynamicSource === 'custom';
  const wheelDisplayColor = useMemo(() => {
    if (isEditingCustomDynamic) {
      const hex = state.dynamicColors[selectedDynamicIndex] ?? state.dynamicColors[0];
      return hexToRgb(hex);
    }
    return state.color;
  }, [isEditingCustomDynamic, state.dynamicColors, selectedDynamicIndex, state.color]);

  const isFullSpectrumRunning =
    state.power && state.mode === 'custom-dynamic' && state.dynamicStyle === 'spectrum';

  const wheelOverrideTitle = useMemo(() => {
    if (circadianView) {
      return circadianView.kind === 'sleep' ? 'Засыпание' : 'Рассвет';
    }
    if (isFullSpectrumRunning) {
      return describeRgbColor(dynamicSnap.currentColor);
    }
    if (isEditingCustomDynamic) {
      return describeRgbColor(wheelDisplayColor);
    }
    return null;
  }, [
    circadianView,
    isFullSpectrumRunning,
    dynamicSnap.currentColor,
    isEditingCustomDynamic,
    wheelDisplayColor,
  ]);

  const wheelOverrideHint =
    isEditingCustomDynamic && state.dynamicStyle !== 'spectrum'
      ? `${selectedDynamicIndex + 1}/${state.dynamicColors.length}`
      : null;

  const activeStageColor = isFullSpectrumRunning ? dynamicSnap.currentColor : wheelDisplayColor;

  const activeStageModeLabel = useMemo(() => {
    if (!state.power) return null;
    if (circadianView) return circadianView.kind === 'sleep' ? 'Засыпание' : 'Рассвет';
    if (isFullSpectrumRunning) {
      return state.dynamicSpectrumMode === 'chip'
        ? 'Весь RGB · Без BT'
        : state.dynamicSpectrumMode === 'ring'
          ? 'Весь RGB · Круг'
          : 'Весь RGB';
    }
    if (state.mode === 'custom-dynamic') return currentDynamicEffectLabel;
    if (state.mode === 'music') {
      const subLabel =
        state.musicSubMode === 'rhythm'
          ? 'Шаг'
          : state.musicSubMode === 'boost'
            ? 'Разгон'
            : state.musicSubMode === 'flow'
              ? 'Поток'
              : 'Пульс';
      return `Музыка · ${subLabel}`;
    }
    return null;
  }, [
    state.power,
    circadianView,
    isFullSpectrumRunning,
    state.dynamicSpectrumMode,
    state.mode,
    currentDynamicEffectLabel,
    state.musicSubMode,
  ]);

  return (
    <div className="flex h-dvh w-full justify-center overflow-hidden bg-canvas text-ink sm:h-auto sm:min-h-dvh sm:items-center sm:py-5">
      <div className="relative flex h-full w-full max-w-[420px] flex-col overflow-hidden bg-canvas sm:h-[844px] sm:max-h-[92dvh] sm:rounded-[28px] sm:border sm:border-line">
        {/* Изолированный верхний GPU-слой живого светового купола (0 blur, 0 полноэкранного перерисовывания) */}
        <div aria-hidden="true" className="oreol-dome-layer" />

        {/* Железный App Shell v1.8.5: TopBar сверху + прокручиваемая середина + приваренный ModeRail снизу */}
        <div className="relative z-10 flex h-full min-h-0 w-full flex-col overflow-hidden">
          <TopBar
            ble={ble}
            theme={state.theme}
            oledNightMode={state.oledNightMode}
            customStripName={state.customStripName}
            timerRemainingSec={timerRemainingSec}
            timerMode={state.activeTimer?.mode ?? null}
            timerClockLabel={state.activeTimer?.targetClockLabel ?? null}
            nextScheduleBadge={nextScheduleBadge}
            musicBackgroundBadge={audio.running && dockTab !== 'music'}
            updateVersion={availableUpdate?.version ?? null}
            onOpenDeviceSheet={handleOpenDeviceSheet}
            onOpenUpdateSheet={handleOpenUpdateSheet}
            onOpenTimerSheet={handleOpenTimerSheet}
            onToggleOledNight={handleToggleOledNight}
            onToggleTheme={handleToggleTheme}
          />

          {/* Средняя область: на 390×844 сидит без скролла; на компактных экранах скроллится только она */}
          <div
            data-testid="app-middle-scroll"
            className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
          >
            {/* 2. Скульптурная сцена: заголовок оттенка + 264° дуга яркости + симметричный диск + питание в проёме */}
            <LightStage
              compact={dockTab !== 'light'}
              color={activeStageColor}
              brightness={state.brightness}
              power={state.power}
              mode={state.mode}
              arcStyle={state.arcStyle}
              showColorCode={state.showColorCode}
              fullSpectrumActive={isFullSpectrumRunning}
              activeModeLabel={activeStageModeLabel}
              overrideTitle={wheelOverrideTitle}
              overrideHint={wheelOverrideHint}
              onDragColor={handleWheelDrag}
              onTapColor={handleWheelTap}
              onCommitColor={handleWheelCommit}
              onQuickWarmWhite={handleQuickWarmWhite}
              onStartFullSpectrum={handleStartFullSpectrum}
              onExitFullSpectrum={handleExitFullSpectrum}
              onPoleCross={handleWheelPoleCross}
              onDragBrightness={handleBrightnessDrag}
              onCommitBrightness={handleBrightnessCommit}
              onStepBrightness={handleBrightnessStep}
              onTogglePower={handleTogglePower}
            />

            {/* 3. Контекстная зона текущей вкладки (hidden на неактивных вкладках = 0 style recalc) */}
            <main
              className="flex flex-1 flex-col justify-center px-5 py-1"
              style={{ contain: 'layout style' }}
            >
              <div className={panelTab === 'light' ? 'panel-enter' : 'hidden'}>
                <ColorSwatches
                  currentColor={state.color}
                  customSwatches={state.customSwatches}
                  dimmed={!state.power}
                  onSelectColor={handleSelectSwatch}
                  onAddCurrent={handleAddCurrentSwatch}
                  onRemoveCustom={handleRemoveCustomSwatch}
                  onOpenPhotoPalette={handleOpenPhotoSheet}
                  onQuickWarmWhite={handleQuickWarmWhite}
                />
              </div>

              <div
                className={panelTab === 'dynamic' ? 'panel-enter' : 'hidden'}
                style={{ contain: 'layout style' }}
              >
                <DynamicPanel
                  source={state.dynamicSource}
                  mode={state.mode}
                  speed={state.speed}
                  dimmed={!state.power}
                  active={panelTab === 'dynamic' && !studioSheetOpen}
                  colors={state.dynamicColors}
                  selectedIndex={selectedDynamicIndex}
                  runningIndex={dynamicSnap.activeIndex}
                  style={state.dynamicStyle}
                  spectrumMode={state.dynamicSpectrumMode}
                  chipStyle={state.dynamicChipStyle}
                  stepSeconds={state.dynamicStepSeconds}
                  depth={state.dynamicDepth}
                  brightness={state.dynamicBrightness}
                  savedPresets={state.savedDynamicPresets}
                  onChangeSource={handleDynamicSourceChange}
                  onSelectColorStep={handleSelectColorStep}
                  onAddColorStep={handleAddColorStep}
                  onChangeStyle={handleDynamicStyleChange}
                  onChangeSpectrumMode={handleChangeSpectrumMode}
                  onChangeChipStyle={handleChangeChipStyle}
                  onDragStepSeconds={handleDynamicTempoDrag}
                  onCommitStepSeconds={handleDynamicTempoCommit}
                  onDragDepth={handleDynamicDepthDrag}
                  onCommitDepth={handleDynamicDepthCommit}
                  onApplyPreset={handleApplyDynamicPreset}
                  onDeleteSavedPreset={handleDeleteSavedDynamicPreset}
                  onOpenStudio={handleOpenStudioSheet}
                  onChangeHardwareMode={handleHardwareDynamicModeChange}
                  onDragSpeed={handleSpeedDrag}
                  onCommitSpeed={handleSpeedCommit}
                />
              </div>

              <div className={panelTab === 'music' ? 'panel-enter' : 'hidden'}>
                <MusicPanel
                  audio={audio}
                  selectedSource={state.musicSource}
                  baseMode={state.musicBaseMode}
                  backdrop={state.musicBackdrop}
                  dynamicColorsCount={state.dynamicColors.length}
                  theme={state.oledNightMode ? 'dark' : state.theme}
                  color={state.color}
                  power={state.power}
                  dimmed={!state.power}
                  active={panelTab === 'music'}
                  onChangeSource={handleMusicSourceChange}
                  onChangeSubMode={handleMusicSubMode}
                  onRestoreBackdrop={handleRestoreMusicBackdrop}
                  onOpenMusicStudio={handleOpenStudioFromMusic}
                  onDragSensitivity={handleSensitivityDrag}
                  onCommitSensitivity={handleSensitivityCommit}
                  onRetrySource={handleRetryAudioSource}
                  onStartPlaybackCapture={handleStartPlaybackCapture}
                  onStartDemoBeat={handleStartDemoBeat}
                  onOpenTuningSheet={handleOpenTuningSheet}
                />
              </div>

              <div className={panelTab === 'scenes' ? 'panel-enter' : 'hidden'}>
                <ScenesPanel
                  activeSceneId={activeSceneId}
                  nightlightFadeActive={Boolean(state.activeTimer?.softFade)}
                  circadian={circadianView}
                  moments={state.moments}
                  onSelectScene={handleSelectScene}
                  onToggleNightlightFade={handleToggleNightlightFade}
                  onStartCircadian={handleStartCircadian}
                  onStopCircadian={handleStopCircadian}
                  onSaveCurrentMoment={handleSaveCurrentMoment}
                  onApplyMoment={handleApplyMoment}
                  onDeleteMoment={handleDeleteMoment}
                />
              </div>
            </main>
          </div>

          {/* 4. Намертво закреплённый нижний док (всегда видим на 100% на любых высотах 660–920px) */}
          <ModeRail activeTab={dockTab} onChangeTab={handleDockChange} />
        </div>

        {/* Тихий статус-тост с пружинным появлением */}
        {toastText ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="status-toast"
            className="toast-spring pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom,0px)+80px)] left-1/2 z-30 whitespace-nowrap rounded-full bg-ink px-4 py-1.5 text-[13px] font-medium text-canvas"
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
            themeId={state.themeId}
            accentMode={state.accentMode}
            domeIntensity={state.domeIntensity}
            arcStyle={state.arcStyle}
            customStripName={state.customStripName}
            showColorCode={state.showColorCode}
            startTab={state.startTab}
            hapticLevel={state.hapticLevel}
            currentColor={state.color}
            brightness={state.brightness}
            channelOrder={state.channelOrder}
            protocolOverride={state.protocolOverride}
            calibration={state.calibration}
            transitionSpeed={state.transitionSpeed}
            streamSmoothness={state.streamSmoothness}
            backgroundModeEnabled={state.backgroundModeEnabled}
            ignoringBatteryOpt={ignoringBatteryOpt}
            canScheduleExactAlarms={canScheduleExactAlarms}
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
            onChangeTurnOnFloors={handleChangeTurnOnFloors}
            onResetCalibration={handleResetCalibration}
            onTestCalibrationPreset={handleTestCalibrationPreset}
            onChangeStaticDimming={handleChangeStaticDimming}
            onChangeTransitionSpeed={handleChangeTransitionSpeed}
            onChangeStreamSmoothness={handleChangeStreamSmoothness}
            onSelectThemeId={handleSelectThemeId}
            onSelectAccentMode={handleSelectAccentMode}
            onSelectDomeIntensity={handleSelectDomeIntensity}
            onSelectArcStyle={handleSelectArcStyle}
            onChangeCustomStripName={handleChangeCustomStripName}
            onToggleShowColorCode={handleToggleShowColorCode}
            onSelectStartTab={handleSelectStartTab}
            onSelectHapticLevel={handleSelectHapticLevel}
            onToggleBackgroundMode={handleToggleBackgroundMode}
            onRequestIgnoreBatteryOpt={handleRequestIgnoreBatteryOpt}
            onRequestExactAlarms={handleRequestExactAlarms}
          />
        ) : null}

        {studioSheetMounted ? (
          <DynamicStudioSheet
            open={studioSheetOpen}
            onClose={handleCloseStudioSheet}
            title={dockTab === 'music' ? 'Эффект для музыки' : 'Студия динамики'}
            colors={state.dynamicColors}
            selectedIndex={selectedDynamicIndex}
            style={state.dynamicStyle}
            spectrumMode={state.dynamicSpectrumMode}
            chipStyle={state.dynamicChipStyle}
            stepSeconds={state.dynamicStepSeconds}
            depth={state.dynamicDepth}
            brightness={state.dynamicBrightness}
            savedPresets={state.savedDynamicPresets}
            customSwatchHexes={state.customSwatches.map((s) => s.hex)}
            onSelectColorStep={handleSelectColorStep}
            onUpdateStepColor={handleUpdateDynamicStepColor}
            onAddColorStep={handleAddColorStep}
            onDuplicateColorStep={handleDuplicateColorStep}
            onRemoveColorStep={handleRemoveColorStep}
            onMoveColorStep={handleMoveColorStep}
            onReplaceAllColors={handleReplaceDynamicColors}
            onChangeStyle={handleDynamicStyleChange}
            onChangeSpectrumMode={handleChangeSpectrumMode}
            onChangeChipStyle={handleChangeChipStyle}
            onDragStepSeconds={handleDynamicTempoDrag}
            onCommitStepSeconds={handleDynamicTempoCommit}
            onDragDepth={handleDynamicDepthDrag}
            onCommitDepth={handleDynamicDepthCommit}
            onDragBrightness={handleDynamicBrightnessDrag}
            onCommitBrightness={handleDynamicBrightnessCommit}
            onApplyPreset={handleApplyDynamicPreset}
            onSaveNamedPreset={handleSaveNamedDynamicPreset}
            onDeleteSavedPreset={handleDeleteSavedDynamicPreset}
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
            baseMode={state.musicBaseMode}
            backdrop={state.musicBackdrop}
            palette={state.musicPalette}
            savedDynamicPresets={state.savedDynamicPresets}
            activeDynamicColors={state.dynamicColors}
            onChangeBaseMode={handleMusicBaseModeChange}
            onChangePalette={handleMusicPalette}
            onSelectDynamicForMusic={handleApplyDynamicPreset}
            onOpenStudioFromMusic={handleOpenStudioFromMusic}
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
            schedules={state.schedules}
            canScheduleExactAlarms={canScheduleExactAlarms}
            onApplyTimer={handleApplyTimer}
            onExtendTimer={handleExtendTimer}
            onCancelTimer={handleCancelTimer}
            onChangeDefaultSoftFade={handleChangeDefaultSoftFade}
            onAddSchedule={handleAddSchedule}
            onToggleSchedule={handleToggleSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onRequestExactAlarms={handleRequestExactAlarms}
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
