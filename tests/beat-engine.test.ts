import assert from 'node:assert/strict';
import { BeatDetector } from '../src/audio/beatDetector';
import { DEMO_BPM, sampleDemoBeatEnergies } from '../src/audio/demoBeatSynth';
import { BleDeadbandFilter } from '../src/ble/deadband';
import {
  cleanVersion,
  isNewerVersion,
  normalizeSha256,
  parsePagesManifest,
} from '../src/storage/updater';

// 1. Детектор бита игнорирует ровный постоянный шум (даже громкий)
{
  const det = new BeatDetector({ sampleRate: 48000, fftSize: 512, cooldownMs: 145 });
  det.setSensitivity(70);
  let falseBeats = 0;
  for (let t = 0; t <= 3000; t += 16) {
    // После короткой фазы прогрева ровный фон 0.45 не должен вызывать ударов
    const out = det.processEnergies(0.45, 0.45, t);
    if (t > 600 && out.isBeat) falseBeats += 1;
  }
  assert.equal(falseBeats, 0, `Flat noise caused ${falseBeats} false beats`);
}

// 2. Детектор бита чётко срабатывает на пике баса, соблюдает cooldown 145 мс и плавно затухает
{
  const det = new BeatDetector({ sampleRate: 48000, fftSize: 512, cooldownMs: 145 });
  det.setSensitivity(65);
  // Прогрев фона тишиной/подложкой
  for (let t = 0; t < 600; t += 16) {
    det.processEnergies(0.14, 0.16, t);
  }
  // Резкий пик бочки на 616 мс
  const hit1 = det.processEnergies(0.88, 0.72, 616);
  assert.equal(hit1.isBeat, true, 'Expected beat on kick transient');
  assert.ok(hit1.envelope >= 0.75, 'Envelope should punch high on beat');

  // Повторный высокий сэмпл через 40 мс (внутри cooldown 145 мс) НЕ должен давать двойную вспышку
  const duringCooldown = det.processEnergies(0.92, 0.75, 656);
  assert.equal(duringCooldown.isBeat, false, 'Cooldown must block double trigger');

  // Плавный спад огибающей на тихом участке
  const decay1 = det.processEnergies(0.14, 0.14, 720);
  const decay2 = det.processEnergies(0.14, 0.14, 860);
  assert.ok(
    decay1.envelope > decay2.envelope && decay2.envelope > 0,
    `Envelope must decay smoothly (${decay1.envelope} -> ${decay2.envelope})`,
  );

  // Новый удар после окончания cooldown (616 + 260 = 876 мс) снова срабатывает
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

// 4. BLE Deadband-фильтр отсекает микроколебания и пропускает значимые изменения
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

// 5. Сравнение версий и разбор OTA-манифеста (updater.ts)
{
  assert.equal(cleanVersion('v1.2.3-beta'), '1.2.3');
  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true);
  assert.equal(isNewerVersion('1.2.0', '1.1.9'), true);
  assert.equal(isNewerVersion('2.0.0', '1.9.9'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(isNewerVersion('0.9.9', '1.0.0'), false);

  const validSha = 'a'.repeat(64);
  assert.equal(normalizeSha256(`sha256:${validSha.toUpperCase()}`), validSha);
  assert.equal(normalizeSha256('short'), null);

  const parsed = parsePagesManifest({
    version: '1.1.0',
    url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
    sha256: validSha,
    minNativeVersion: '1.0.0',
  });
  assert.ok(parsed !== null);
  assert.equal(parsed.version, '1.1.0');
  assert.equal(parsed.requiresApkUpdate, false);

  const nativeBump = parsePagesManifest({
    version: '2.0.0',
    url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
    sha256: validSha,
    minNativeVersion: '2.0.0',
  });
  assert.equal(nativeBump?.requiresApkUpdate, true);
}

console.log('✓ Beat DSP, BLE deadband & OTA updater tests passed');
