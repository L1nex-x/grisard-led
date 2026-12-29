import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { AppTheme } from '../storage/storage';

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function syncNativeStatusBar(theme: AppTheme, oledNightMode = false): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const hex = oledNightMode ? '#000000' : theme === 'light' ? '#efede7' : '#0a0b0d';
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setBackgroundColor({ color: hex });
    await StatusBar.setStyle({
      style: theme === 'dark' || oledNightMode ? Style.Dark : Style.Light,
    });
  } catch {
    // Безопасный fallback
  }
}

export function triggerHaptic(kind: 'light' | 'medium' | 'success', enabled: boolean): void {
  if (!enabled) return;

  if (Capacitor.isNativePlatform()) {
    try {
      if (kind === 'light') {
        void Haptics.impact({ style: ImpactStyle.Light });
      } else if (kind === 'medium') {
        void Haptics.impact({ style: ImpactStyle.Medium });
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
      const pattern = kind === 'light' ? 14 : kind === 'medium' ? 28 : [18, 35, 24];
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
