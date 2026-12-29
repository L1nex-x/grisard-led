import assert from 'node:assert/strict';
import { AudioEngine } from '../src/audio/AudioEngine';
import { BeatDetector } from '../src/audio/beatDetector';
import { DEMO_BPM, sampleDemoBeatEnergies } from '../src/audio/demoBeatSynth';
import { combineAudioFrameEnergies, parseSystemAudioFrame } from '../src/audio/systemAudio';
import { bleManager, getReconnectDelayMs } from '../src/ble/BleManager';
import { sampleCircadianFrame } from '../src/ble/circadianEngine';
import { BleDeadbandFilter } from '../src/ble/deadband';
import { CustomDynamicEngine, sampleCustomDynamicFrame } from '../src/ble/dynamicEngine';
import {
  APP_VERSION,
  canInstallOtaUpdate,
  cleanVersion,
  isNewerVersion,
  NATIVE_SCHEMA_VERSION,
  normalizeSha256,
  parsePagesManifest,
} from '../src/storage/updater';
import { describeKelvin, kelvinToRgb, rgbToKelvinApprox } from '../src/utils/colorMath';
import { extractDominantLightColors } from '../src/utils/photoPalette';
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

// 4. Парсинг FFT/PCM фреймов (включая voiceEnergy 160–2500 Гц и nativeMicrophone) от SystemAudioPlugin
{
  const visFrame = parseSystemAudioFrame({
    bassEnergy: 0.78,
    voiceEnergy: 0.42,
    broadband: 0.54,
    tier: 'visualizer',
    silent: false,
    timestamp: 1700000000000,
  });
  assert.ok(visFrame !== null);
  assert.equal(visFrame.tier, 'visualizer');
  assert.equal(visFrame.bassEnergy, 0.78);
  assert.equal(visFrame.voiceEnergy, 0.42);
  assert.equal(visFrame.broadband, 0.54);
  assert.equal(visFrame.silent, false);
  const visCombined = combineAudioFrameEnergies(visFrame);
  assert.equal(visCombined.driveEnergy, 0.78, 'Visualizer keeps pure sub-bass drive');

  const micFrame = parseSystemAudioFrame({
    bassEnergy: 0.09,
    voiceEnergy: 0.86,
    broadband: 0.52,
    tier: 'nativeMicrophone',
    silent: false,
    timestamp: 1700000000500,
  });
  assert.ok(micFrame !== null);
  assert.equal(micFrame.tier, 'nativeMicrophone');
  const micCombined = combineAudioFrameEnergies(micFrame);
  assert.ok(
    micCombined.driveEnergy >= 0.78,
    `Native mic must respond strongly to voice band 160–2500 Hz (got ${micCombined.driveEnergy})`,
  );

  // Голосовой импульс на нативном микрофоне (при тихом басе) обязан уверенно триггерить BeatDetector
  const voiceDet = new BeatDetector({ sampleRate: 44100, fftSize: 512, cooldownMs: 145 });
  voiceDet.setSensitivity(65);
  for (let t = 0; t < 500; t += 34) {
    const bg = combineAudioFrameEnergies({
      bassEnergy: 0.06,
      voiceEnergy: 0.08,
      broadband: 0.08,
      tier: 'nativeMicrophone',
      silent: false,
      timestamp: t,
    });
    voiceDet.processEnergies(bg.driveEnergy, bg.broadband, t);
  }
  const speechPeak = combineAudioFrameEnergies(micFrame);
  const voiceHit = voiceDet.processEnergies(speechPeak.driveEnergy, speechPeak.broadband, 534);
  assert.equal(
    voiceHit.isBeat,
    true,
    'Voice transient 160–2500 Hz must trigger beat on native mic',
  );

  const clamped = parseSystemAudioFrame({
    bassEnergy: 1.9,
    voiceEnergy: -0.2,
    broadband: -0.4,
    tier: 'playbackCapture',
    silent: true,
    timestamp: 1700000001000,
  });
  assert.ok(clamped !== null);
  assert.equal(clamped.tier, 'playbackCapture');
  assert.equal(clamped.bassEnergy, 1);
  assert.equal(clamped.voiceEnergy, 0);
  assert.equal(clamped.broadband, 0);
  assert.equal(clamped.silent, true);

  assert.equal(parseSystemAudioFrame(null), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: Number.NaN, broadband: 0.2 }), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: '0.5', broadband: 0.2 }), null);
}

// 5. Температурная шкала «Белый» (2200K–6500K) для нового 2D Light Pad
{
  const candle = kelvinToRgb(2200, 1);
  const daylight = kelvinToRgb(6500, 1);
  assert.ok(candle.r > candle.b + 100, `2200K must be warm amber, got ${JSON.stringify(candle)}`);
  assert.ok(
    daylight.b >= 245 && daylight.r >= 240,
    `6500K must be crisp daylight, got ${JSON.stringify(daylight)}`,
  );
  assert.ok(rgbToKelvinApprox(candle) < 3000);
  assert.ok(rgbToKelvinApprox(daylight) > 5500);
  assert.equal(describeKelvin(2700), 'Тёплый 2700K');
  assert.equal(describeKelvin(6500), 'Дневной 6500K');
}

// 6. BLE Deadband-фильтр отсекает микроколебания и пропускает значимые изменения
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

// 7. Произвольный таймер («Через время», «В точное время» с переходом через полночь, плавное затухание)
{
  const baseMs = Date.UTC(2026, 4, 10, 20, 0, 0);
  assert.equal(computeDurationEndAt(baseMs, 0, 0), null, '0h 0m must be rejected');
  assert.equal(computeDurationEndAt(baseMs, 1, 25), baseMs + 85 * 60 * 1000);
  assert.equal(formatDurationSummary(1, 25), '1 ч 25 м');
  assert.equal(formatDurationSummary(0, 45), '45 м');
  assert.equal(formatDurationSummary(2, 0), '2 ч');

  const lateEvening = new Date(2026, 4, 10, 22, 30, 0);
  const sameDay = computeClockTargetEndAt(lateEvening, 23, 45);
  assert.equal(sameDay.isTomorrow, false);
  assert.equal(sameDay.clockLabel, '23:45');

  const afterMidnight = computeClockTargetEndAt(lateEvening, 1, 30);
  assert.equal(afterMidnight.isTomorrow, true);
  assert.equal(afterMidnight.clockLabel, '01:30');

  assert.equal(computeSoftFadeBrightness(SOFT_FADE_WINDOW_MS + 30_000, 80), 80);
  assert.equal(computeSoftFadeBrightness(SOFT_FADE_WINDOW_MS / 2, 80), 40);
  assert.equal(computeSoftFadeBrightness(0, 80), 1);

  assert.equal(formatCountdownClock(5100), '01:25:00');
  assert.equal(formatTimerHeaderBadge(3600, 'clock', '01:30'), 'до 01:30');
}

// 8. OTA-логика v1.4.0:
//    — для старого APK v1.1.0/v1.3.0 (nativeSchema = '1.1.0') апдейт 1.4.0 (minNativeVersion = '1.4.0')
//      ОБЯЗАН предложить скачивание нового APK;
//    — для будущих UI-релизов поверх APK v1.4.0 (1.4.0 -> 1.4.1) снова работает бесшовный OTA!
{
  assert.equal(APP_VERSION, '1.4.0');
  assert.equal(NATIVE_SCHEMA_VERSION, '1.4.0');
  assert.equal(cleanVersion('v1.4.0-rc1'), '1.4.0');
  assert.equal(isNewerVersion('1.4.0', '1.3.0'), true);
  assert.equal(isNewerVersion('1.4.0', '1.4.0'), false);

  const validSha = 'b'.repeat(64);
  assert.equal(normalizeSha256(`sha256:${validSha.toUpperCase()}`), validSha);
  assert.equal(normalizeSha256('short'), null);

  // Сценарий пользователя на телефоне с APK v1.1.0 / OTA v1.3.0 при выходе v1.4.0:
  const nativeUpgrade140 = parsePagesManifest(
    {
      version: '1.4.0',
      url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
      sha256: validSha,
      minNativeVersion: '1.4.0',
    },
    '1.1.0',
  );
  assert.ok(nativeUpgrade140 !== null);
  assert.equal(nativeUpgrade140.version, '1.4.0');
  assert.equal(
    nativeUpgrade140.requiresApkUpdate,
    true,
    '1.3.0 (native 1.1.0) -> 1.4.0 MUST require APK install',
  );
  assert.equal(
    canInstallOtaUpdate(nativeUpgrade140, true),
    false,
    'OTA button must be hidden when minNativeVersion > currentNativeSchema',
  );

  // Будущее веб-обновление 1.4.1 поверх установленного APK v1.4.0 — снова бесшовный OTA!
  const futureOta141 = parsePagesManifest(
    {
      version: '1.4.1',
      bundleUrl: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
      sha256: validSha,
      minNativeVersion: '1.4.0',
    },
    '1.4.0',
  );
  assert.ok(futureOta141 !== null);
  assert.equal(futureOta141.requiresApkUpdate, false);
  assert.equal(canInstallOtaUpdate(futureOta141, true), true);
  assert.equal(
    canInstallOtaUpdate(futureOta141, false),
    false,
    'Browser preview cannot run native OTA',
  );
}

// 9. Кастомная Динамика, Циркадные сцены, экспоненциальный backoff автопереподключения и Фото-палитра
{
  const chain = [
    { r: 255, g: 80, b: 20 },
    { r: 30, g: 120, b: 255 },
  ];
  const f0 = sampleCustomDynamicFrame(chain, 'crossfade', 4, 0, 80);
  const fMid = sampleCustomDynamicFrame(chain, 'crossfade', 4, 2000, 80);
  const fNext = sampleCustomDynamicFrame(chain, 'crossfade', 4, 4100, 80);
  assert.equal(f0.activeIndex, 0);
  assert.ok(fMid.color.r > 80 && fMid.color.b > 80, 'Crossfade midpoint blends colors');
  assert.equal(fNext.activeIndex, 1);

  const breatheLow = sampleCustomDynamicFrame(chain, 'breathe', 4, 50, 100);
  const breathePeak = sampleCustomDynamicFrame(chain, 'breathe', 4, 2000, 100);
  assert.ok(breathePeak.brightness > breatheLow.brightness + 50, 'Breathe peaks at mid-step');

  const sleepStart = sampleCircadianFrame('sleep', 0, 80);
  const sleepEnd = sampleCircadianFrame('sleep', 1, 80);
  assert.equal(sleepStart.brightness, 80);
  assert.equal(sleepStart.done, false);
  assert.equal(sleepEnd.brightness, 1);
  assert.equal(sleepEnd.done, true);

  const sunriseStart = sampleCircadianFrame('sunrise', 0, 85);
  const sunriseEnd = sampleCircadianFrame('sunrise', 1, 85);
  assert.equal(sunriseStart.brightness, 1);
  assert.ok(sunriseEnd.brightness >= 80 && sunriseEnd.done);

  assert.equal(getReconnectDelayMs(0), 1000);
  assert.equal(getReconnectDelayMs(1), 2000);
  assert.equal(getReconnectDelayMs(2), 4000);
  assert.equal(getReconnectDelayMs(3), 8000);
  assert.equal(getReconnectDelayMs(5), 8000);

  // Экстрактор палитры из RGBA-буфера находит доминирующие световые оттенки и отсекает чёрный
  const rgba = new Uint8ClampedArray(4 * 120);
  for (let i = 0; i < 40; i += 1) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 100;
    rgba[i * 4 + 2] = 30;
    rgba[i * 4 + 3] = 255;
  }
  for (let i = 40; i < 80; i += 1) {
    rgba[i * 4] = 20;
    rgba[i * 4 + 1] = 220;
    rgba[i * 4 + 2] = 180;
    rgba[i * 4 + 3] = 255;
  }
  for (let i = 80; i < 120; i += 1) {
    rgba[i * 4] = 5;
    rgba[i * 4 + 1] = 5;
    rgba[i * 4 + 2] = 5;
    rgba[i * 4 + 3] = 255;
  }
  const palette = extractDominantLightColors(rgba, 5);
  assert.ok(palette.length >= 2, 'Photo palette should extract >= 2 distinct colors');
  assert.ok(
    palette.every((p) => Math.max(p.rgb.r, p.rgb.g, p.rgb.b) >= 240),
    'All extracted LED colors must be lifted to bright light (V=100%)',
  );
}

// 10. Фоновая работа AudioEngine и CustomDynamicEngine при document.hidden === true БЕЗ rAF
{
  const prevDoc = (globalThis as { document?: unknown }).document;
  try {
    (globalThis as { document?: unknown }).document = {
      hidden: true,
      visibilityState: 'hidden',
      addEventListener: () => {},
    };

    bleManager.enableDemoMode();

    // 10a. AudioEngine: ingestNativeFrame в фоне шлёт BLE-пакеты напрямую без rAF и не рисует Canvas
    const engine = new AudioEngine();
    let canvasCallbacksInHidden = 0;
    const unsub = engine.subscribeFrame(() => {
      canvasCallbacksInHidden += 1;
    });

    await engine.start('device', true);
    // Останавливаем демо-интервал, чтобы тестировать чистый нативный путь ingestNativeFrame
    const beforePackets = engine.getSnapshot().packetsSent;
    for (let t = 0; t < 450; t += 34) {
      engine.ingestNativeFrame(
        {
          bassEnergy: 0.08,
          voiceEnergy: 0.08,
          broadband: 0.09,
          tier: 'nativeMicrophone',
          silent: false,
          timestamp: t,
        },
        t,
      );
    }
    const peakFrame = engine.ingestNativeFrame(
      {
        bassEnergy: 0.12,
        voiceEnergy: 0.9,
        broadband: 0.72,
        tier: 'nativeMicrophone',
        silent: false,
        timestamp: 500,
      },
      500,
    );
    assert.ok(
      peakFrame !== null && peakFrame.isBeat === true,
      'Background native mic frame must detect voice beat',
    );
    assert.ok(
      engine.getSnapshot().packetsSent > beforePackets,
      'AudioEngine must send BLE packets while document.hidden === true without rAF',
    );
    assert.equal(
      canvasCallbacksInHidden,
      0,
      'AudioEngine must skip Canvas frame callbacks while document.hidden === true',
    );
    unsub();
    engine.stop();

    // 10b. CustomDynamicEngine: tickNow в фоне шлёт BLE-пакеты без rAF и мгновенно замолкает после stop()
    const dyn = new CustomDynamicEngine();
    dyn.updateParams({
      colors: ['#FF4400', '#0088FF'],
      style: 'crossfade',
      stepSeconds: 2,
      baseBrightness: 80,
    });
    dyn.start();
    const t0 = Date.now() + 200;
    const ticked1 = dyn.tickNow(t0);
    const ticked2 = dyn.tickNow(t0 + 400);
    assert.equal(ticked1, true);
    assert.equal(ticked2, true);
    dyn.stop();
    assert.equal(dyn.tickNow(t0 + 800), false, 'Stopped dynamic engine must ignore ticks');
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  }
}

console.log(
  '✓ Beat DSP, Voice 160–2500Hz, Background (hidden/no-rAF) Audio & Dynamic, Kelvin, Custom Timer, BLE deadband, Circadian, Photo Palette & OTA v1.4.0 tests passed',
);
