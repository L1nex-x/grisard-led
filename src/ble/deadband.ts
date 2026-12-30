import type { RgbColor } from './types';

/**
 * Классический deadband-фильтр (сохранён для обратной совместимости и тестов).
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

/**
 * Байтово-точный deadband для атомарных RGB-пакетов v1.7.0:
 * — В плавных переливах и переходах (`threshold = 1`): пропускает пакет ТОЛЬКО если итоговые байты
 *   `R, G, B` абсолютно идентичны предыдущему кадру -> 0 искусственных ступенек!
 * — В Музыке: во время бархатного спада после бита `threshold = 1`, в спокойном шуме `threshold = 2`,
 *   при этом полный `0,0,0` (тёмная пауза) и пиковые значения всегда проходят без задержки.
 */
export class AtomicRgbDeadband {
  private lastBytes: RgbColor | null = null;

  shouldSend(nextBytes: RgbColor, threshold = 1, force = false): boolean {
    if (force || this.lastBytes === null) {
      this.lastBytes = { ...nextBytes };
      return true;
    }

    const dr = Math.abs(nextBytes.r - this.lastBytes.r);
    const dg = Math.abs(nextBytes.g - this.lastBytes.g);
    const db = Math.abs(nextBytes.b - this.lastBytes.b);
    const maxDelta = Math.max(dr, dg, db);

    if (maxDelta === 0) return false;

    const isZeroEdge =
      nextBytes.r === 0 &&
      nextBytes.g === 0 &&
      nextBytes.b === 0 &&
      (this.lastBytes.r !== 0 || this.lastBytes.g !== 0 || this.lastBytes.b !== 0);

    if (maxDelta >= Math.max(1, threshold) || isZeroEdge) {
      this.lastBytes = { ...nextBytes };
      return true;
    }
    return false;
  }

  reset(): void {
    this.lastBytes = null;
  }
}
