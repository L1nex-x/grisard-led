import type { RgbColor } from '../ble/types';

export type SceneId = 'cinema' | 'focus' | 'sunset' | 'nightlight';

export interface ScenePreset {
  id: SceneId;
  label: string;
  description: string;
  color: RgbColor;
  hex: string;
  brightness: number;
  supportsFade15m?: boolean;
}

export const SCENE_PRESETS: readonly ScenePreset[] = [
  {
    id: 'cinema',
    label: 'Кино',
    description: 'Тёплый приглушённый, 22%',
    color: { r: 255, g: 180, b: 107 },
    hex: '#FFB46B',
    brightness: 22,
  },
  {
    id: 'focus',
    label: 'Фокус',
    description: 'Ровный дневной, 75%',
    color: { r: 242, g: 246, b: 255 },
    hex: '#F2F6FF',
    brightness: 75,
  },
  {
    id: 'sunset',
    label: 'Закат',
    description: 'Глубокий янтарный, 45%',
    color: { r: 255, g: 120, b: 40 },
    hex: '#FF7828',
    brightness: 45,
  },
  {
    id: 'nightlight',
    label: 'Ночник',
    description: 'Мягкий тёплый, 10%',
    color: { r: 255, g: 170, b: 85 },
    hex: '#FFAA55',
    brightness: 10,
    supportsFade15m: true,
  },
] as const;

export function findMatchingScene(
  color: RgbColor,
  brightness: number,
  isStatic: boolean,
): SceneId | null {
  if (!isStatic) return null;
  for (const scene of SCENE_PRESETS) {
    if (
      scene.color.r === color.r &&
      scene.color.g === color.g &&
      scene.color.b === color.b &&
      Math.abs(scene.brightness - brightness) <= 1
    ) {
      return scene.id;
    }
  }
  return null;
}
