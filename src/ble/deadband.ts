import type { RgbColor } from './types';

/**
 * Deadband-фильтр защиты дешёвого BLE-контроллера в музыкальном режиме:
 * отбрасывает микроколебания (< 3.5% яркости или < 5 единиц RGB),
 * чтобы не забивать GATT-очередь и не накапливать задержку на динамичных треках.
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
    const rounded = Math.max(1, Math.min(100, Math.round(nextBrightness)));
    if (this.lastBrightness === null) {
      this.lastBrightness = rounded;
      return true;
    }
    const diff = Math.abs(rounded - this.lastBrightness);
    const isEdgeJump = (rounded === 1 || rounded === 100) && rounded !== this.lastBrightness;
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
