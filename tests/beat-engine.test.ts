import assert from 'node:assert/strict';
import { BeatDetector } from '../src/audio/beatDetector';
import { DEMO_BPM, sampleDemoBeatEnergies } from '../src/audio/demoBeatSynth';
import { parseSystemAudioFrame } from '../src/audio/systemAudio';
import { BleDeadbandFilter } from '../src/ble/deadband';
import {
  cleanVersion,
  isNewerVersion,
  normalizeSha256,
  parsePagesManifest,
} from '../src/storage/updater';
import {
  computeClockTargetEndAt,
  computeDurationEndAt,
  computeSoftFadeBrightness,
  formatCountdownClock,
  formatDurationSummary,
  formatTimerHeaderBadge,
  SOFT_FADE_WINDOW_MS,
} from '../src/utils/timerMath';

// 1. Детектор бита игнорирует ровный постоянный шум (даже громкий)
{
  const det = new BeatDetector({ sampleRate: 48000, fftSize: 512, cooldownMs: 145 });
  det.setSensitivity(70);
  let falseBeats = 0;
  for (let t = 0; t <= 3000; t += 16) {
    const out = det.processEnergies(0.45, 0.45, t);
    if (t > 600 && out.isBeat) falseBeats += 1;
  }
  assert.equal(falseBeats, 0, `Flat noise caused ${falseBeats} false beats`);
}

// 2. Детектор бита чётко срабатывает на пике баса, соблюдает cooldown 145 мс и плавно затухает
{
  const det = new BeatDetector({ sampleRate: 48000, fftSize: 512, cooldownMs: 145 });
  det.setSensitivity(65);
  for (let t = 0; t < 600; t += 16) {
    det.processEnergies(0.14, 0.16, t);
  }
  const hit1 = det.processEnergies(0.88, 0.72, 616);
  assert.equal(hit1.isBeat, true, 'Expected beat on kick transient');
  assert.ok(hit1.envelope >= 0.75, 'Envelope should punch high on beat');

  const duringCooldown = det.processEnergies(0.92, 0.75, 656);
  assert.equal(duringCooldown.isBeat, false, 'Cooldown must block double trigger');

  const decay1 = det.processEnergies(0.14, 0.14, 720);
  const decay2 = det.processEnergies(0.14, 0.14, 860);
  assert.ok(
    decay1.envelope > decay2.envelope && decay2.envelope > 0,
    `Envelope must decay smoothly (${decay1.envelope} -> ${decay2.envelope})`,
  );

  const hit2 = det.processEnergies(0.9, 0.75, 876);
  assert.equal(hit2.isBeat, true, 'Beat after cooldown must trigger');
}

// 3. Тестовый генератор 124 BPM даёт стабильный ритм (~8 ударов за 4 секунды)
{
  const det = new BeatDetector({ sampleRate: 48000, fftSize: 512, cooldownMs: 145 });
  det.setSensitivity(62);
  let beats = 0;
  for (let t = 0; t < 4000; t += 16) {
    const sample = sampleDemoBeatEnergies(t);
    const out = det.processEnergies(sample.bassEnergy, sample.broadband, t);
    if (out.isBeat) beats += 1;
  }
  assert.equal(DEMO_BPM, 124);
  assert.ok(beats >= 6 && beats <= 10, `Expected ~8 beats in 4s at 124 BPM, got ${beats}`);
}

// 4. Парсинг FFT/PCM фреймов от нативного SystemAudioPlugin
{
  const visFrame = parseSystemAudioFrame({
    bassEnergy: 0.78,
    broadband: 0.54,
    tier: 'visualizer',
    silent: false,
    timestamp: 1700000000000,
  });
  assert.ok(visFrame !== null);
  assert.equal(visFrame.tier, 'visualizer');
  assert.equal(visFrame.bassEnergy, 0.78);
  assert.equal(visFrame.broadband, 0.54);
  assert.equal(visFrame.silent, false);

  // Ограничение выбросов и разбор playbackCapture + silent
  const clamped = parseSystemAudioFrame({
    bassEnergy: 1.9,
    broadband: -0.4,
    tier: 'playbackCapture',
    silent: true,
    timestamp: 1700000001000,
  });
  assert.ok(clamped !== null);
  assert.equal(clamped.tier, 'playbackCapture');
  assert.equal(clamped.bassEnergy, 1);
  assert.equal(clamped.broadband, 0);
  assert.equal(clamped.silent, true);

  // Невалидные пакеты безопасно отбрасываются
  assert.equal(parseSystemAudioFrame(null), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: Number.NaN, broadband: 0.2 }), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: '0.5', broadband: 0.2 }), null);
}

// 5. BLE Deadband-фильтр отсекает микроколебания и пропускает значимые изменения
{
  const db = new BleDeadbandFilter(3.5, 5);
  assert.equal(db.shouldSendBrightness(50), true);
  assert.equal(db.shouldSendBrightness(51), false);
  assert.equal(db.shouldSendBrightness(52), false);
  assert.equal(db.shouldSendBrightness(53), false);
  assert.equal(db.shouldSendBrightness(54), true);
  assert.equal(db.shouldSendBrightness(53), false);
  assert.equal(db.shouldSendBrightness(100), true);

  assert.equal(db.shouldSendColor({ r: 100, g: 120, b: 140 }), true);
  assert.equal(db.shouldSendColor({ r: 102, g: 118, b: 143 }), false);
  assert.equal(db.shouldSendColor({ r: 108, g: 120, b: 140 }), true);

  db.reset();
  assert.equal(db.shouldSendBrightness(54), true);
}

// 6. Произвольный таймер («Через время», «В точное время» с переходом через полночь, плавное затухание)
{
  const baseMs = Date.UTC(2026, 4, 10, 20, 0, 0);
  assert.equal(computeDurationEndAt(baseMs, 0, 0), null, '0h 0m must be rejected');
  assert.equal(computeDurationEndAt(baseMs, 1, 25), baseMs + 85 * 60 * 1000);
  assert.equal(formatDurationSummary(1, 25), '1 ч 25 м');
  assert.equal(formatDurationSummary(0, 45), '45 м');
  assert.equal(formatDurationSummary(2, 0), '2 ч');

  // Точное время сегодня (22:30 -> 23:45 = сегодня)
  const lateEvening = new Date(2026, 4, 10, 22, 30, 0);
  const sameDay = computeClockTargetEndAt(lateEvening, 23, 45);
  assert.equal(sameDay.isTomorrow, false);
  assert.equal(sameDay.clockLabel, '23:45');
  assert.equal(Math.round((sameDay.endAtMs - lateEvening.getTime()) / 60000), 75);

  // Точное время после полуночи (22:30 -> 01:30 = завтра!)
  const afterMidnight = computeClockTargetEndAt(lateEvening, 1, 30);
  assert.equal(afterMidnight.isTomorrow, true);
  assert.equal(afterMidnight.clockLabel, '01:30');
  assert.equal(Math.round((afterMidnight.endAtMs - lateEvening.getTime()) / 60000), 180);

  // Плавное затухание за последние 2 минуты (120 000 мс)
  assert.equal(computeSoftFadeBrightness(SOFT_FADE_WINDOW_MS + 30_000, 80), 80);
  assert.equal(computeSoftFadeBrightness(SOFT_FADE_WINDOW_MS, 80), 80);
  assert.equal(computeSoftFadeBrightness(SOFT_FADE_WINDOW_MS / 2, 80), 40);
  assert.equal(computeSoftFadeBrightness(1000, 80), 1);
  assert.equal(computeSoftFadeBrightness(0, 80), 1);

  // Форматирование бейджа шапки
  assert.equal(formatCountdownClock(5100), '01:25:00');
  assert.equal(formatCountdownClock(95), '01:35');
  assert.equal(formatTimerHeaderBadge(3600, 'clock', '01:30'), 'до 01:30');
  assert.equal(formatTimerHeaderBadge(90, 'clock', '01:30'), '01:30');
}

// 7. Сравнение версий и разбор OTA-манифеста (updater.ts v1.1.0)
{
  assert.equal(cleanVersion('v1.2.3-beta'), '1.2.3');
  assert.equal(isNewerVersion('1.1.0', '1.0.0'), true);
  assert.equal(isNewerVersion('1.2.0', '1.1.9'), true);
  assert.equal(isNewerVersion('2.0.0', '1.9.9'), true);
  assert.equal(isNewerVersion('1.1.0', '1.1.0'), false);
  assert.equal(isNewerVersion('1.0.0', '1.1.0'), false);

  const validSha = 'a'.repeat(64);
  assert.equal(normalizeSha256(`sha256:${validSha.toUpperCase()}`), validSha);
  assert.equal(normalizeSha256('short'), null);

  const parsed = parsePagesManifest({
    version: '1.1.1',
    url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
    sha256: validSha,
    minNativeVersion: '1.1.0',
  });
  assert.ok(parsed !== null);
  assert.equal(parsed.version, '1.1.1');
  assert.equal(parsed.requiresApkUpdate, false);

  const nativeBump = parsePagesManifest({
    version: '2.0.0',
    url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
    sha256: validSha,
    minNativeVersion: '2.0.0',
  });
  assert.equal(nativeBump?.requiresApkUpdate, true);
}

console.log('✓ Beat DSP, SystemAudio parser, Custom Timer, BLE deadband & OTA tests passed');
