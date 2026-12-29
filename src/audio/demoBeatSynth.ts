/**
 * Генератор реалистичного тестового бита 124 BPM для Demo-режима (браузер ПК и Playwright-аудит).
 * Выдаёт суб-басовую бочку (40–160 Гц) + мягкий грув между ударами без требования микрофона.
 */
export const DEMO_BPM = 124;
const BEAT_PERIOD_MS = 60000 / DEMO_BPM; // ~483.87 мс

export function sampleDemoBeatEnergies(elapsedMs: number): {
  bassEnergy: number;
  broadband: number;
} {
  const phaseMs = ((elapsedMs % BEAT_PERIOD_MS) + BEAT_PERIOD_MS) % BEAT_PERIOD_MS;
  const phase = phaseMs / BEAT_PERIOD_MS;
  const barIndex = Math.floor(elapsedMs / BEAT_PERIOD_MS) % 4;

  // Удар бочки в начале такта: резкая атака (~18 мс) и быстрый спад (~95 мс)
  const accent = barIndex === 0 ? 1.0 : barIndex === 2 ? 0.94 : 0.88;
  let kick = 0;
  if (phaseMs < 18) {
    kick = (phaseMs / 18) * 0.86 * accent;
  } else if (phaseMs < 165) {
    kick = 0.86 * accent * Math.exp(-(phaseMs - 18) / 42);
  }

  // Спокойная подложка баса и ритм-секции (чтобы фон не был нулевым)
  const subPad = 0.16 + 0.05 * Math.sin(phase * Math.PI * 2);
  const offbeatHiHat =
    phase > 0.46 && phase < 0.62 ? 0.14 * Math.sin(((phase - 0.46) / 0.16) * Math.PI) : 0;

  const bassEnergy = Math.min(0.98, subPad + kick);
  const broadband = Math.min(0.95, 0.22 + kick * 0.62 + offbeatHiHat);

  return { bassEnergy, broadband };
}
