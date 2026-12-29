import type { RgbColor } from './types';

/**
 * Deadband-фильтр защиты дешёвого BLE-контроллера в музыкальном и динамическом режимах:
 * отбрасывает микроколебания (< 3.5% яркости или < 5 единиц RGB),
 * но всегда пропускает граничные переходы (0% полного затемнения в паузах, 1% и 100%).
 */
export class BleDeadbandFilter {
  private lastBrightness: number | null = null;
  private lastColor: RgbColor | null = null;
  private readonly brightnessThreshold: number;
  private readonly colorThreshold: number;

  constructor(brightnessThreshold = 3.5, colorThreshold = 5) {
    this.brightnessThreshold = brightnessThreshold;
    this.colorThreshold = colorThreshold;
  }

  shouldSendBrightness(nextBrightness: number): boolean {
    const rounded = Math.max(0, Math.min(100, Math.round(nextBrightness)));
    if (this.lastBrightness === null) {
      this.lastBrightness = rounded;
      return true;
    }
    const diff = Math.abs(rounded - this.lastBrightness);
    const isEdgeJump =
      (rounded === 0 || rounded === 1 || rounded === 100) && rounded !== this.lastBrightness;
    if (diff >= this.brightnessThreshold || isEdgeJump) {
      this.lastBrightness = rounded;
      return true;
    }
    return false;
  }

  shouldSendColor(nextColor: RgbColor): boolean {
    if (this.lastColor === null) {
      this.lastColor = { ...nextColor };
      return true;
    }
    const dr = Math.abs(nextColor.r - this.lastColor.r);
    const dg = Math.abs(nextColor.g - this.lastColor.g);
    const db = Math.abs(nextColor.b - this.lastColor.b);
    if (Math.max(dr, dg, db) >= this.colorThreshold) {
      this.lastColor = { ...nextColor };
      return true;
    }
    return false;
  }

  reset(): void {
    this.lastBrightness = null;
    this.lastColor = null;
  }
}
