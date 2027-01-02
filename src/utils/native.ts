import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { AppTheme, AppThemeId, HapticLevel } from '../storage/storage';
import { THEME_PALETTES } from './colorMath';

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function syncNativeStatusBar(
  theme: AppTheme,
  oledNightMode = false,
  themeId?: AppThemeId,
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const resolvedId: AppThemeId =
    themeId ?? (oledNightMode ? 'oled' : theme === 'light' ? 'ceramic' : 'obsidian');
  const pal = THEME_PALETTES[resolvedId] ?? THEME_PALETTES.obsidian;
  const isLight = pal.isLight;
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setBackgroundColor({ color: pal.statusBar });
    await StatusBar.setStyle({
      style: isLight ? Style.Light : Style.Dark,
    });
  } catch {
    // Безопасный fallback
  }
}

export function triggerHaptic(
  kind: 'light' | 'medium' | 'success',
  enabledOrLevel: boolean | HapticLevel,
): void {
  const level: HapticLevel =
    typeof enabledOrLevel === 'boolean' ? (enabledOrLevel ? 'soft' : 'off') : enabledOrLevel;
  if (level === 'off') return;

  const isCrisp = level === 'crisp';

  if (Capacitor.isNativePlatform()) {
    try {
      if (kind === 'light') {
        void Haptics.impact({ style: isCrisp ? ImpactStyle.Medium : ImpactStyle.Light });
      } else if (kind === 'medium') {
        void Haptics.impact({ style: isCrisp ? ImpactStyle.Heavy : ImpactStyle.Medium });
      } else {
        void Haptics.notification({ type: NotificationType.Success });
      }
      return;
    } catch {
      // fallback ниже
    }
  }

  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      const pattern = isCrisp
        ? kind === 'light'
          ? 22
          : kind === 'medium'
            ? 38
            : [22, 30, 32]
        : kind === 'light'
          ? 12
          : kind === 'medium'
            ? 24
            : [16, 35, 22];
      navigator.vibrate(pattern);
    } catch {
      // Игнорируем ограничения браузера
    }
  }
}

export function registerAndroidBackHandler(onBack: () => boolean): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};

  let removed = false;
  let handleRef: { remove: () => Promise<void> } | null = null;

  void CapApp.addListener('backButton', () => {
    const handled = onBack();
    if (!handled) {
      void CapApp.minimizeApp();
    }
  }).then((handle) => {
    if (removed) {
      void handle.remove();
    } else {
      handleRef = handle;
    }
  });

  return () => {
    removed = true;
    if (handleRef) {
      void handleRef.remove();
    }
  };
}
