/**
 * Генератор реалистичного тестового 4-полосного бита 124 BPM для Demo-режима (ПК и Playwright-аудит).
 * Выдаёт суб-басовую бочку (35–140 Гц), вокальную/синт-середину (180–2600 Гц) и верха/хэты (2600–8000 Гц),
 * чтобы переключение фокуса частот (Бит / Баланс / Голос / Спектр) ощущалось даже без реального аудио.
 */
export const DEMO_BPM = 124;
const BEAT_PERIOD_MS = 60000 / DEMO_BPM; // ~483.87 мс

export function sampleDemoBeatEnergies(elapsedMs: number): {
  bassEnergy: number;
  voiceEnergy: number;
  highEnergy: number;
  broadband: number;
} {
  const phaseMs = ((elapsedMs % BEAT_PERIOD_MS) + BEAT_PERIOD_MS) % BEAT_PERIOD_MS;
  const phase = phaseMs / BEAT_PERIOD_MS;
  const barIndex = Math.floor(elapsedMs / BEAT_PERIOD_MS) % 4;

  // Удар бочки в начале такта: резкая атака (~18 мс) и быстрый спад
  const accent = barIndex === 0 ? 1.0 : barIndex === 2 ? 0.94 : 0.88;
  let kick = 0;
  if (phaseMs < 18) {
    kick = (phaseMs / 18) * 0.86 * accent;
  } else if (phaseMs < 165) {
    kick = 0.86 * accent * Math.exp(-(phaseMs - 18) / 42);
  }

  // Вокальная / снейр-фраза на 2-й и 4-й долях + мягкая мелодия
  let vocalPhrase = 0.12 + 0.08 * Math.sin(phase * Math.PI * 2 + barIndex);
  if ((barIndex === 1 || barIndex === 3) && phaseMs < 110) {
    vocalPhrase += 0.56 * Math.exp(-phaseMs / 46);
  }

  // Офбит хай-хэт (2600–8000 Гц) посередине между бочками
  let hiHat = 0.08;
  if (phase > 0.45 && phase < 0.64) {
    hiHat += 0.64 * Math.sin(((phase - 0.45) / 0.19) * Math.PI);
  }

  const subPad = 0.15 + 0.05 * Math.sin(phase * Math.PI * 2);
  const bassEnergy = Math.min(0.98, subPad + kick);
  const voiceEnergy = Math.min(0.96, Math.max(0.05, vocalPhrase));
  const highEnergy = Math.min(0.96, hiHat);
  const broadband = Math.min(0.95, 0.2 + kick * 0.58 + vocalPhrase * 0.22 + hiHat * 0.18);

  return { bassEnergy, voiceEnergy, highEnergy, broadband };
}
