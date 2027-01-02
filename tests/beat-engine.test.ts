import assert from 'node:assert/strict';
import { AudioEngine } from '../src/audio/AudioEngine';
import { BeatDetector, punchToDecayMs } from '../src/audio/beatDetector';
import { DEMO_BPM, sampleDemoBeatEnergies } from '../src/audio/demoBeatSynth';
import {
  combineAudioFrameEnergies,
  combineBandsForFocus,
  parseSystemAudioFrame,
} from '../src/audio/systemAudio';
import { bleManager, getReconnectDelayMs } from '../src/ble/BleManager';
import { sampleCircadianFrame } from '../src/ble/circadianEngine';
import { BleDeadbandFilter } from '../src/ble/deadband';
import {
  appendHarmonicSteps,
  BUILTIN_DYNAMIC_PRESETS,
  CustomDynamicEngine,
  DYNAMIC_STYLES,
  generateHarmonicPalette,
  sampleCustomDynamicFrame,
} from '../src/ble/dynamicEngine';
import { calibrateAtomicStreamBytes, DEFAULT_CALIBRATION_CONFIG } from '../src/ble/ledCalibration';
import {
  DEFAULT_APP_STATE,
  loadPersistedState,
  STORAGE_KEY,
  savePersistedState,
} from '../src/storage/storage';
import {
  APP_VERSION,
  canInstallOtaUpdate,
  cleanVersion,
  isNewerVersion,
  NATIVE_SCHEMA_VERSION,
  normalizeSha256,
  parsePagesManifest,
} from '../src/storage/updater';
import { COLOR_DICTIONARY } from '../src/utils/colorDictionary';
import {
  describeKelvin,
  describeRgbColor,
  hexToRgb,
  hsvToRgb,
  kelvinToRgb,
  rgbToKelvinApprox,
} from '../src/utils/colorMath';
import { extractDominantLightColors } from '../src/utils/photoPalette';
import {
  computeNextScheduleOccurrence,
  findNextActiveSchedule,
  formatDaysMaskLabel,
  MASK_ALL_DAYS,
  MASK_WEEKDAYS,
  MASK_WEEKENDS,
  toggleDayBit,
} from '../src/utils/scheduleMath';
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

// 4. Парсинг 4-полосных FFT/PCM фреймов (суб-бас, голос 180–2600 Гц, верха 2600–8000 Гц, RMS)
{
  const visFrame = parseSystemAudioFrame({
    bassEnergy: 0.78,
    voiceEnergy: 0.42,
    highEnergy: 0.31,
    broadband: 0.54,
    tier: 'visualizer',
    silent: false,
    timestamp: 1700000000000,
  });
  assert.ok(visFrame !== null);
  assert.equal(visFrame.tier, 'visualizer');
  assert.equal(visFrame.bassEnergy, 0.78);
  assert.equal(visFrame.voiceEnergy, 0.42);
  assert.equal(visFrame.highEnergy, 0.31);
  assert.equal(visFrame.broadband, 0.54);
  assert.equal(visFrame.silent, false);
  const visCombined = combineAudioFrameEnergies(visFrame, 'beat');
  assert.ok(visCombined.driveEnergy > 0.65, 'Beat focus isolates strong bass');

  const micFrame = parseSystemAudioFrame({
    bassEnergy: 0.09,
    voiceEnergy: 0.86,
    highEnergy: 0.2,
    broadband: 0.52,
    tier: 'nativeMicrophone',
    silent: false,
    timestamp: 1700000000500,
  });
  assert.ok(micFrame !== null);
  assert.equal(micFrame.tier, 'nativeMicrophone');
  const micCombined = combineAudioFrameEnergies(micFrame, 'balance');
  assert.ok(
    micCombined.driveEnergy >= 0.78,
    `Native mic must respond strongly to voice band 180–2600 Hz (got ${micCombined.driveEnergy})`,
  );

  // Голосовой импульс на нативном микрофоне (при тихом басе) обязан уверенно триггерить BeatDetector
  const voiceDet = new BeatDetector({ sampleRate: 44100, fftSize: 512, cooldownMs: 145 });
  voiceDet.setSensitivity(65);
  for (let t = 0; t < 500; t += 34) {
    const bg = combineAudioFrameEnergies({
      bassEnergy: 0.06,
      voiceEnergy: 0.08,
      highEnergy: 0.05,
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
    'Voice transient 180–2600 Hz must trigger beat on native mic',
  );

  const clamped = parseSystemAudioFrame({
    bassEnergy: 1.9,
    voiceEnergy: -0.2,
    highEnergy: 4.5,
    broadband: -0.4,
    tier: 'playbackCapture',
    silent: true,
    timestamp: 1700000001000,
  });
  assert.ok(clamped !== null);
  assert.equal(clamped.tier, 'playbackCapture');
  assert.equal(clamped.bassEnergy, 1);
  assert.equal(clamped.voiceEnergy, 0);
  assert.equal(clamped.highEnergy, 1);
  assert.equal(clamped.broadband, 0);
  assert.equal(clamped.silent, true);

  assert.equal(parseSystemAudioFrame(null), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: Number.NaN, broadband: 0.2 }), null);
  assert.equal(parseSystemAudioFrame({ bassEnergy: '0.5', broadband: 0.2 }), null);
}

// 5. Температурная шкала «Белый» (2200K–6500K)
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

// 6. BLE Deadband-фильтр отсекает микроколебания, но пропускает граничные 0% / 1% / 100%
{
  const db = new BleDeadbandFilter(3.5, 5);
  assert.equal(db.shouldSendBrightness(50), true);
  assert.equal(db.shouldSendBrightness(51), false);
  assert.equal(db.shouldSendBrightness(52), false);
  assert.equal(db.shouldSendBrightness(53), false);
  assert.equal(db.shouldSendBrightness(54), true);
  assert.equal(db.shouldSendBrightness(53), false);
  assert.equal(db.shouldSendBrightness(0), true, '0% pause edge must always pass deadband');
  assert.equal(db.shouldSendBrightness(0), false);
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

// 8. OTA-логика v1.9.1 («Ореол»):
//    — для установленного APK v1.9.0 (nativeSchema = '1.9.0') релиз v1.9.1 (minNativeVersion = '1.9.1')
//      ОБЯЗАН предложить скачивание нового APK;
//    — для будущих UI-релизов поверх APK v1.9.1 (1.9.1 -> 1.9.2) снова работает бесшовный OTA!
{
  assert.equal(APP_VERSION, '1.9.1');
  assert.equal(NATIVE_SCHEMA_VERSION, '1.9.1');
  assert.equal(cleanVersion('v1.9.1-rc1'), '1.9.1');
  assert.equal(isNewerVersion('1.9.1', '1.9.0'), true);
  assert.equal(isNewerVersion('1.9.1', '1.9.1'), false);

  const validSha = 'b'.repeat(64);
  assert.equal(normalizeSha256(`sha256:${validSha.toUpperCase()}`), validSha);
  assert.equal(normalizeSha256('short'), null);

  const nativeUpgrade191 = parsePagesManifest(
    {
      version: '1.9.1',
      url: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
      sha256: validSha,
      minNativeVersion: '1.9.1',
    },
    '1.9.0',
  );
  assert.ok(nativeUpgrade191 !== null);
  assert.equal(nativeUpgrade191.version, '1.9.1');
  assert.equal(
    nativeUpgrade191.requiresApkUpdate,
    true,
    '1.9.0 -> 1.9.1 MUST require APK install due to 50Hz PWM-Space Morpher & Bez BT chip core',
  );
  assert.equal(
    canInstallOtaUpdate(nativeUpgrade191, true),
    false,
    'OTA button must be hidden when minNativeVersion > currentNativeSchema',
  );

  const futureOta192 = parsePagesManifest(
    {
      version: '1.9.2',
      bundleUrl: 'https://l1nex-x.github.io/grisard-led/ota/grisard-bundle.zip',
      sha256: validSha,
      minNativeVersion: '1.9.1',
    },
    '1.9.1',
  );
  assert.ok(futureOta192 !== null);
  assert.equal(futureOta192.requiresApkUpdate, false);
  assert.equal(canInstallOtaUpdate(futureOta192, true), true);
  assert.equal(
    canInstallOtaUpdate(futureOta192, false),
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

  assert.equal(getReconnectDelayMs(0), 1200);
  assert.equal(getReconnectDelayMs(1), 2000);
  assert.equal(getReconnectDelayMs(2), 3500);
  assert.equal(getReconnectDelayMs(3), 5000);
  assert.equal(getReconnectDelayMs(5), 5000);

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

    const engine = new AudioEngine();
    let canvasCallbacksInHidden = 0;
    const unsub = engine.subscribeFrame(() => {
      canvasCallbacksInHidden += 1;
    });

    await engine.start('device', true);
    const beforePackets = engine.getSnapshot().packetsSent;
    for (let t = 0; t < 450; t += 34) {
      engine.ingestNativeFrame(
        {
          bassEnergy: 0.08,
          voiceEnergy: 0.08,
          highEnergy: 0.04,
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
        highEnergy: 0.25,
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
    engine.dispose();

    const dyn = new CustomDynamicEngine();
    dyn.updateParams({
      colors: ['#FF4400', '#0088FF'],
      style: 'crossfade',
      stepSeconds: 2,
      baseBrightness: 80,
    });
    dyn.start();
    const t0 = Date.now() + 200;
    assert.equal(dyn.tickNow(t0), true);
    assert.equal(dyn.tickNow(t0 + 400), true);
    dyn.dispose();
    assert.equal(dyn.tickNow(t0 + 800), false, 'Stopped dynamic engine must ignore ticks');
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  }
}

// 11. 10-МИНУТНЫЙ СТРЕСС-ТЕСТ BeatDetector (18 180+ кадров, 600 секунд):
//     плотный сжатый EDM/рэп -> пауза -> тихий куплет -> новый трек + NaN/Infinity-вброс
{
  const det = new BeatDetector({ sampleRate: 44100, fftSize: 512, cooldownMs: 145, punch: 70 });
  det.setSensitivity(62);

  let beatsMin1 = 0;
  let beatsMin3 = 0;
  let beatsPause = 0;
  let beatsQuietVerse = 0;
  let beatsMin10 = 0;
  let frames = 0;

  for (let t = 0; t <= 600_000; t += 33) {
    frames += 1;
    let bass = 0.01;
    let broad = 0.01;

    if (t < 180_000) {
      // 0..3 мин: плотный сжатый рэп/EDM (высокий фон баса 0.56 + удары 0.90, 124 BPM)
      const phase = t % 484;
      const kick = phase < 40 ? 0.34 : phase < 120 ? 0.34 * Math.exp(-(phase - 40) / 36) : 0;
      bass = 0.56 + kick;
      broad = 0.62 + kick * 0.6;
    } else if (t < 186_000) {
      // 3:00..3:06: тихая пауза между треками
      bass = 0.01;
      broad = 0.01;
    } else if (t < 390_000) {
      // 3:06..6:30: тихий куплет (фон 0.09, удары 0.38, 100 BPM)
      const phase = (t - 186_000) % 600;
      const kick = phase < 36 ? 0.29 : phase < 110 ? 0.29 * Math.exp(-(phase - 36) / 35) : 0;
      bass = 0.09 + kick;
      broad = 0.14 + kick * 0.7;
    } else {
      // 6:30..10:00: новый громкий трек + вброс NaN/Infinity на 7-й минуте
      if (t >= 420_000 && t < 420_033) {
        const badOut = det.processEnergies(Number.NaN, Number.POSITIVE_INFINITY, t);
        assert.ok(Number.isFinite(badOut.envelope) && Number.isFinite(badOut.level));
        continue;
      }
      const phase = (t - 390_000) % 484;
      const kick = phase < 38 ? 0.42 : phase < 120 ? 0.42 * Math.exp(-(phase - 38) / 36) : 0;
      bass = 0.44 + kick;
      broad = 0.5 + kick * 0.55;
    }

    const out = det.processEnergies(bass, broad, t);
    assert.ok(
      Number.isFinite(out.level) && Number.isFinite(out.envelope) && Number.isFinite(out.threshold),
      `NaN detected at t=${t}ms`,
    );

    if (out.isBeat) {
      if (t >= 5_000 && t < 65_000) beatsMin1 += 1;
      else if (t >= 120_000 && t < 180_000) beatsMin3 += 1;
      else if (t >= 181_000 && t < 186_000) beatsPause += 1;
      else if (t >= 195_000 && t < 255_000) beatsQuietVerse += 1;
      else if (t >= 540_000 && t <= 600_000) beatsMin10 += 1;
    }
  }

  assert.ok(frames >= 18_000, `Expected >= 18000 frames, got ${frames}`);
  assert.ok(beatsMin1 >= 90, `Minute 1 compressed EDM beats too low: ${beatsMin1}`);
  assert.ok(beatsMin3 >= 90, `Minute 3 compressed EDM must NOT saturate/die: ${beatsMin3}`);
  assert.equal(beatsPause, 0, `Silence pause between tracks must produce 0 beats: ${beatsPause}`);
  assert.ok(
    beatsQuietVerse >= 70,
    `Quiet verse after loud drop must re-adapt cleanly: ${beatsQuietVerse}`,
  );
  assert.ok(beatsMin10 >= 90, `Minute 10 beats must stay rock solid: ${beatsMin10}`);
}

// 12. Тюнинг ритма: focus (Бит / Голос / Спектр), floor = 0%, punch (спад) и cooldownMs (плотность)
{
  const vocalOnly = { bassEnergy: 0.08, voiceEnergy: 0.9, highEnergy: 0.65, broadband: 0.68 };
  const beatFocus = combineBandsForFocus(vocalOnly, 'beat', false);
  const voiceFocus = combineBandsForFocus(vocalOnly, 'voice', false);
  assert.ok(
    beatFocus.driveEnergy < 0.05,
    `focus='beat' must reject vocal-only energy (got ${beatFocus.driveEnergy})`,
  );
  assert.ok(
    voiceFocus.driveEnergy >= 0.85,
    `focus='voice' must maximize vocal energy (got ${voiceFocus.driveEnergy})`,
  );

  const hiHatOnly = { bassEnergy: 0.08, voiceEnergy: 0.12, highEnergy: 0.88, broadband: 0.45 };
  const specFocus = combineBandsForFocus(hiHatOnly, 'spectrum', false);
  assert.ok(
    specFocus.driveEnergy >= 0.78,
    `focus='spectrum' must pick up 2600–8000 Hz highs (got ${specFocus.driveEnergy})`,
  );

  const engine = new AudioEngine();
  engine.updateRuntimeParams({ baseBrightness: 85 });
  engine.setTuning({ floor: 0, punch: 85 });
  assert.equal(
    engine.computeLedTarget({ level: 0, envelope: 0 }).targetBrightness,
    0,
    'floor=0 must drop pause brightness to 0%',
  );

  engine.setTuning({ floor: 32, punch: 30 });
  assert.equal(
    engine.computeLedTarget({ level: 0, envelope: 0 }).targetBrightness,
    32,
    'floor=32 must hold 32% ambient floor',
  );
  engine.dispose();

  assert.ok(punchToDecayMs(100) <= 105);
  assert.ok(punchToDecayMs(0) >= 390);
  const softDet = new BeatDetector({ punch: 0, cooldownMs: 145 });
  const hardDet = new BeatDetector({ punch: 100, cooldownMs: 145 });
  for (let t = 0; t < 400; t += 20) {
    softDet.processEnergies(0.1, 0.1, t);
    hardDet.processEnergies(0.1, 0.1, t);
  }
  softDet.processEnergies(0.92, 0.8, 420);
  hardDet.processEnergies(0.92, 0.8, 420);
  let softEnv = 1;
  let hardEnv = 1;
  for (let t = 440; t <= 580; t += 20) {
    softEnv = softDet.processEnergies(0.1, 0.1, t).envelope;
    hardEnv = hardDet.processEnergies(0.1, 0.1, t).envelope;
  }
  assert.ok(
    softEnv > hardEnv + 0.2,
    `punch=0 envelope (${softEnv}) must stay much longer than punch=100 (${hardEnv})`,
  );

  const fastDet = new BeatDetector({ cooldownMs: 90 });
  const slowDet = new BeatDetector({ cooldownMs: 240 });
  for (let t = 0; t < 400; t += 20) {
    fastDet.processEnergies(0.1, 0.1, t);
    slowDet.processEnergies(0.1, 0.1, t);
  }
  assert.equal(fastDet.processEnergies(0.9, 0.7, 420).isBeat, true);
  assert.equal(slowDet.processEnergies(0.9, 0.7, 420).isBeat, true);
  for (let t = 440; t <= 560; t += 20) {
    fastDet.processEnergies(0.1, 0.1, t);
    slowDet.processEnergies(0.1, 0.1, t);
  }
  assert.equal(
    fastDet.processEnergies(0.92, 0.75, 580).isBeat,
    true,
    'cooldown=90ms allows 160ms hit',
  );
  assert.equal(
    slowDet.processEnergies(0.92, 0.75, 580).isBeat,
    false,
    'cooldown=240ms blocks 160ms hit',
  );
}

// 13. Студия Динамики v1.8.0: все 8 алгоритмов (вкл. «Весь RGB»), 6 шаблонов и генератор гармонии
{
  assert.equal(DYNAMIC_STYLES.length, 8);
  assert.equal(BUILTIN_DYNAMIC_PRESETS.length, 6);

  const palette = [
    { r: 255, g: 59, b: 20 },
    { r: 255, g: 122, b: 31 },
    { r: 40, g: 180, b: 255 },
  ];

  for (const styleMeta of DYNAMIC_STYLES) {
    const s0 = sampleCustomDynamicFrame(palette, styleMeta.id, 2.0, 0, 80, 75);
    const sMid = sampleCustomDynamicFrame(palette, styleMeta.id, 2.0, 900, 80, 75);
    assert.ok(s0.brightness >= 0 && s0.brightness <= 100, `${styleMeta.id} s0 br out of range`);
    assert.ok(
      sMid.brightness >= 0 && sMid.brightness <= 100,
      `${styleMeta.id} sMid br out of range`,
    );
  }

  // Строб с высокой глубиной гасит между вспышками
  const strobeLit = sampleCustomDynamicFrame(palette, 'strobe', 1.0, 50, 90, 85);
  const strobeDark = sampleCustomDynamicFrame(palette, 'strobe', 1.0, 600, 90, 85);
  assert.equal(strobeLit.brightness, 90);
  assert.equal(strobeDark.brightness, 0);

  // Огонь варьирует яркость и оттенок во времени
  const fireSamples = [0, 300, 600, 900, 1200].map(
    (t) => sampleCustomDynamicFrame(palette, 'fire', 2.4, t, 80, 80).brightness,
  );
  assert.ok(
    Math.max(...fireSamples) > Math.min(...fireSamples),
    'Fire algorithm must flicker organically',
  );

  // Генератор гармонии выдаёт 4 валидных ЯРКИХ HEX-цвета (полная диодная яркость V=100%, не чёрные!)
  const harm = generateHarmonicPalette({ r: 245, g: 146, b: 64 }, 0);
  assert.equal(harm.length, 4);
  assert.ok(harm.every((h) => /^#[0-9A-F]{6}$/.test(h)));
  for (const h of harm) {
    const r = Number.parseInt(h.slice(1, 3), 16);
    const g = Number.parseInt(h.slice(3, 5), 16);
    const b = Number.parseInt(h.slice(5, 7), 16);
    assert.ok(
      Math.max(r, g, b) >= 240,
      `Harmonic color ${h} must be vivid full-brightness LED color, not dark`,
    );
  }
}

// 14. Железобетонный фикс RGB-круга в режиме Музыки (AudioEngine.setBaseColorImmediate)
{
  bleManager.enableDemoMode();
  const engine = new AudioEngine();
  engine.setSubMode('rhythm');
  await engine.start('device', true);

  const blue = { r: 24, g: 112, b: 255 };
  const res = engine.setBaseColorImmediate(blue, true);
  assert.equal(res.switchedFromRhythm, true, 'Touching RGB wheel in Rhythm must switch to Pulse');
  assert.equal(engine.getSnapshot().subMode, 'pulse');

  const nextTarget = engine.computeLedTarget({ level: 0.7, envelope: 0.9 });
  assert.deepEqual(
    nextTarget.activeColor,
    blue,
    'AudioEngine must immediately lock onto the newly picked wheel color without waiting for React',
  );

  // Повторный вызов уже в Pulse не триггерит повторный тост переключения
  const green = { r: 28, g: 230, b: 140 };
  const res2 = engine.setBaseColorImmediate(green, true);
  assert.equal(res2.switchedFromRhythm, false);
  assert.deepEqual(engine.computeLedTarget({ level: 0.5, envelope: 0.5 }).activeColor, green);

  engine.dispose();
}

// 15. Еженедельные расписания (daysMask, переход через полночь, выбор ближайшего)
{
  assert.equal(formatDaysMaskLabel(MASK_ALL_DAYS), 'Каждый день');
  assert.equal(formatDaysMaskLabel(MASK_WEEKDAYS), 'Будни');
  assert.equal(formatDaysMaskLabel(MASK_WEEKENDS), 'Выходные');
  assert.equal(toggleDayBit(1, 0), 1, 'Cannot clear last remaining weekday');

  // Среда 2026-05-13 23:40 локальное время
  const wedLate = new Date(2026, 4, 13, 23, 40, 0).getTime();
  const nextOff = computeNextScheduleOccurrence(
    { hour: 23, minute: 30, daysMask: MASK_ALL_DAYS, enabled: true },
    wedLate,
  );
  assert.ok(nextOff !== null && nextOff > wedLate);
  assert.equal(new Date(nextOff).getDate(), 14, 'Passed 23:30 must roll over to next day');

  const soonest = findNextActiveSchedule(
    [
      {
        id: 'a',
        name: 'Утро',
        enabled: true,
        hour: 7,
        minute: 30,
        daysMask: MASK_ALL_DAYS,
        action: 'sunrise',
        softFade: false,
        durationMin: 20,
      },
      {
        id: 'b',
        name: 'Ночь',
        enabled: true,
        hour: 0,
        minute: 15,
        daysMask: MASK_ALL_DAYS,
        action: 'off',
        softFade: true,
        durationMin: 20,
      },
    ],
    wedLate,
  );
  assert.equal(soonest?.schedule.id, 'b', '00:15 tomorrow must come before 07:30 tomorrow');
}

// 16. Безлимитные цвета в Динамике v1.7.0: 15, 25 и 50 цветов без обрезки до 10
{
  const makeHexChain = (count: number): string[] => {
    let list = ['#FF3B14', '#14C4E8'];
    let v = 0;
    while (list.length < count) {
      list = appendHarmonicSteps(list, v++);
    }
    return list.slice(0, count);
  };

  for (const count of [15, 25, 50]) {
    const hexChain = makeHexChain(count);
    assert.equal(hexChain.length, count);
    const rgbChain = hexChain.map(hexToRgb);

    // Проверяем O(1) доступ до последнего индекса (count - 1) и замыкание на 0
    const nearEnd = sampleCustomDynamicFrame(
      rgbChain,
      'crossfade',
      1.0,
      (count - 1) * 1000 + 200,
      85,
      80,
    );
    assert.equal(
      nearEnd.activeIndex,
      count - 1,
      `Chain of ${count} colors must reach index ${count - 1} without truncation`,
    );
    assert.equal(nearEnd.nextIndex, 0, 'Last index must wrap seamlessly back to 0');

    // Проверка сохранения и загрузки через localStorage (мокаем window.localStorage в Node)
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, val: string) => store.set(k, val),
      },
    };
    try {
      savePersistedState({
        ...DEFAULT_APP_STATE,
        dynamicColors: hexChain,
        savedDynamicPresets: [
          {
            id: `p-${count}`,
            name: `Спектр ${count}`,
            colors: hexChain,
            style: 'crossfade',
            stepSeconds: 24.0,
            depth: 80,
            brightness: 88,
          },
        ],
      });
      const loaded = loadPersistedState();
      assert.equal(
        loaded.dynamicColors.length,
        count,
        `Storage must preserve all ${count} dynamic colors without slicing to 10`,
      );
      assert.equal(
        loaded.savedDynamicPresets[0]?.colors.length,
        count,
        `Saved preset must preserve all ${count} colors`,
      );
      assert.equal(
        loaded.savedDynamicPresets[0]?.stepSeconds,
        24.0,
        'Storage must support ultra-slow stepSeconds up to 30s',
      );
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

// 17. Наследование режима в Музыке v1.7.0: Динамика (14 цв., Перелив) -> Музыка (Пульс / Шаг / Разгон / Поток)
{
  bleManager.enableDemoMode();
  const chain14 = [
    '#FF2020',
    '#FF6610',
    '#FFBB10',
    '#A0FF10',
    '#10FF60',
    '#10FFD0',
    '#10B0FF',
    '#1050FF',
    '#6010FF',
    '#C010FF',
    '#FF10C0',
    '#FF1060',
    '#FFE0A0',
    '#A0E0FF',
  ];
  const engine = new AudioEngine();
  engine.updateRuntimeParams({
    baseColor: { r: 255, g: 32, b: 32 },
    baseBrightness: 85,
    backdrop: {
      sourceTab: 'dynamic',
      kind: 'dynamic',
      label: 'Спектр · 14 цв.',
      color: { r: 255, g: 32, b: 32 },
      brightness: 85,
      dynamicColors: chain14,
      dynamicStyle: 'crossfade',
      dynamicStepSeconds: 2.0,
      dynamicDepth: 80,
      dynamicBrightness: 85,
    },
    dynamicLayer: {
      colorsHex: chain14,
      colorsRgb: chain14.map(hexToRgb),
      style: 'crossfade',
      stepSeconds: 2.0,
      depth: 80,
      brightness: 85,
      label: 'Спектр',
    },
  });
  engine.setBaseMode('inherit');
  await engine.start('device', true);
  assert.equal(engine.getSnapshot().backdropLabel, 'Спектр · 14 цв.');

  // Проверяем все 4 подрежима поверх 14-цветного эффекта
  for (const subMode of ['pulse', 'rhythm', 'boost', 'flow'] as const) {
    engine.setSubMode(subMode);
    const quiet = engine.computeLedTarget({ level: 0.1, envelope: 0.0 });
    const hit = engine.computeLedTarget({ level: 0.9, envelope: 1.0 });
    assert.ok(
      hit.targetBrightness >= quiet.targetBrightness,
      `${subMode} must respond positively to beat/energy`,
    );
  }

  // Ручной тап по RGB-кругу фиксирует цвет и НЕ откатывается битом
  engine.setSubMode('boost');
  const picked = { r: 24, g: 130, b: 255 };
  const tapRes = engine.setBaseColorImmediate(picked, true);
  assert.equal(tapRes.switchedFromRhythm, true);
  assert.equal(tapRes.switchedFromBackdrop, true);
  assert.equal(engine.getSnapshot().baseMode, 'color');
  assert.equal(engine.getSnapshot().subMode, 'pulse');
  assert.deepEqual(engine.computeLedTarget({ level: 0.85, envelope: 1.0 }).activeColor, picked);

  // Возврат к унаследованному эффекту в 1 тап
  engine.setBaseMode('inherit');
  assert.equal(engine.getSnapshot().baseMode, 'inherit');
  assert.equal(engine.getSnapshot().backdropLabel, 'Спектр · 14 цв.');

  engine.dispose();
}

// 18. Богатый словарь 150+ живых русских названий цветов (OKLab-поиск, 100% уникальность)
{
  assert.ok(
    COLOR_DICTIONARY.length >= 150,
    `Color dictionary must contain >= 150 names, got ${COLOR_DICTIONARY.length}`,
  );
  const uniqueNames = new Set(COLOR_DICTIONARY.map((c) => c.name));
  assert.equal(
    uniqueNames.size,
    COLOR_DICTIONARY.length,
    'All 150+ color dictionary names must be strictly unique',
  );

  // 14 контрольных точек по всему спектру и температурам белого
  assert.equal(describeRgbColor({ r: 255, g: 0, b: 0 }), 'Чистый красный');
  assert.equal(describeRgbColor({ r: 255, g: 0, b: 104 }), 'Малиновый');
  assert.equal(describeRgbColor({ r: 255, g: 0, b: 212 }), 'Фуксия');
  assert.equal(describeRgbColor({ r: 255, g: 102, b: 92 }), 'Коралловый');
  assert.equal(describeRgbColor({ r: 255, g: 106, b: 0 }), 'Оранжевый');
  assert.equal(describeRgbColor({ r: 255, g: 168, b: 28 }), 'Янтарный');
  assert.equal(describeRgbColor({ r: 255, g: 204, b: 24 }), 'Золотой');
  assert.equal(describeRgbColor({ r: 152, g: 255, b: 20 }), 'Лаймовый');
  assert.equal(describeRgbColor({ r: 18, g: 224, b: 118 }), 'Изумрудный');
  assert.equal(describeRgbColor({ r: 16, g: 226, b: 220 }), 'Бирюзовый');
  assert.equal(describeRgbColor({ r: 24, g: 102, b: 255 }), 'Кобальт');
  assert.equal(describeRgbColor({ r: 142, g: 44, b: 255 }), 'Фиолетовый');
  assert.equal(describeRgbColor({ r: 255, g: 152, b: 46 }), 'Свечной 2200K');
  assert.equal(describeRgbColor({ r: 236, g: 245, b: 255 }), 'Дневной 5500K');

  // КРИТИЧНЫЙ ТЕСТ v1.8.5: «Чистый красный» ТОЛЬКО при H ∈ [357.3°..2.7°] и S ≥ 90% (1-в-1 с зоной (R,0,0)!)
  for (const h of [335, 342, 348, 353, 355, 356, 4, 7, 12]) {
    const name = describeRgbColor(hsvToRgb({ h, s: 100, v: 100 }));
    assert.notEqual(
      name,
      'Чистый красный',
      `H=${h}° S=100% must NEVER be labelled «Чистый красный» (got ${name})`,
    );
  }
  for (const h of [350, 358, 0, 2, 8]) {
    const softName = describeRgbColor(hsvToRgb({ h, s: 50, v: 100 }));
    assert.notEqual(
      softName,
      'Чистый красный',
      `Soft H=${h}° S=50% must NEVER be labelled «Чистый красный» (got ${softName})`,
    );
  }
  assert.equal(describeRgbColor(hsvToRgb({ h: 0, s: 100, v: 100 })), 'Чистый красный');
  assert.equal(describeRgbColor(hsvToRgb({ h: 358, s: 95, v: 100 })), 'Чистый красный');
  assert.equal(describeRgbColor(hsvToRgb({ h: 357.5, s: 100, v: 100 })), 'Чистый красный');
  assert.equal(describeRgbColor(hsvToRgb({ h: 2.5, s: 100, v: 100 })), 'Чистый красный');
  assert.notEqual(describeRgbColor(hsvToRgb({ h: 0, s: 85, v: 100 })), 'Чистый красный');

  // При обходе спектра через каждые 10° должно появляться >= 24 разных живых названий
  const ringNames = new Set<string>();
  for (let h = 0; h < 360; h += 10) {
    ringNames.add(describeRgbColor(hsvToRgb({ h, s: 100, v: 100 })));
  }
  assert.ok(
    ringNames.size >= 24,
    `Expected >= 24 unique names around spectrum, got ${ringNames.size}`,
  );
}

// 19. Режим «Весь RGB» v1.8.2:
//     — «Макс. цветов» (gamut): 3-осевая квазипериодическая спираль золотого сечения (φ) ->
//       > 2500 уникальных калиброванных RGB-троек за 6000 шагов, >= 30 русских названий (вкл. пастели/тёплые/ледяные),
//       плавность кадр-к-кадру (maxChannelStep <= 8);
//     — «Чистый круг» (ring): бесшовный 360°-цикл (phase 0.999 -> 0.001) + R/G/B-первичные + наследование в Музыке!
{
  const cycleSec = 28;

  // 19a. «Макс. цветов» (gamut): 6000 шагов по 32 мс (~192 сек, несколько несовместимых витков φ)
  const uniqueCalibrated = new Set<number>();
  const seenNames = new Set<string>();
  let sawPastel = false;
  let sawSaturated = false;
  let maxFrameStep = 0;
  let prevFloat: { r: number; g: number; b: number } | null = null;

  for (let i = 0; i < 6000; i += 1) {
    const f = sampleCustomDynamicFrame([], 'spectrum', cycleSec, i * 32, 85, 85, 'gamut');
    const cal = calibrateAtomicStreamBytes(f.colorFloat, DEFAULT_CALIBRATION_CONFIG, f.brightness);
    uniqueCalibrated.add((cal.r << 16) | (cal.g << 8) | cal.b);

    if (i % 10 === 0) {
      seenNames.add(describeRgbColor(f.color));
    }
    const minC = Math.min(f.color.r, f.color.g, f.color.b);
    const maxC = Math.max(f.color.r, f.color.g, f.color.b);
    if (maxC >= 200 && minC >= 95) sawPastel = true;
    if (maxC >= 230 && minC <= 15) sawSaturated = true;

    if (prevFloat) {
      const step = Math.max(
        Math.abs(f.colorFloat.r - prevFloat.r),
        Math.abs(f.colorFloat.g - prevFloat.g),
        Math.abs(f.colorFloat.b - prevFloat.b),
      );
      if (step > maxFrameStep) maxFrameStep = step;
    }
    prevFloat = f.colorFloat;
  }

  assert.ok(
    uniqueCalibrated.size > 2500,
    `Full RGB gamut must produce > 2500 unique calibrated RGB triplets over 6000 steps (got ${uniqueCalibrated.size})`,
  );
  assert.ok(
    seenNames.size >= 30,
    `Full RGB gamut must traverse >= 30 distinct Russian color names (got ${seenNames.size})`,
  );
  assert.equal(sawPastel, true, 'Full RGB gamut must visit rich pastel / center tones');
  assert.equal(sawSaturated, true, 'Full RGB gamut must visit pure saturated perimeter tones');
  assert.ok(
    maxFrameStep <= 8,
    `Full RGB gamut frame-to-frame jump must stay silky smooth (<= 8, got ${maxFrameStep.toFixed(2)})`,
  );

  // 19b. «Чистый круг» (ring): бесшовный 360°-цикл (phase 0.999 -> 0.001) + все 3 первичных канала
  const ringSec = 24;
  const atEnd = sampleCustomDynamicFrame([], 'spectrum', ringSec, ringSec * 999, 80, 95, 'ring');
  const atStart = sampleCustomDynamicFrame([], 'spectrum', ringSec, ringSec * 1, 80, 95, 'ring');
  const seamRgbDiff = Math.max(
    Math.abs(atEnd.colorFloat.r - atStart.colorFloat.r),
    Math.abs(atEnd.colorFloat.g - atStart.colorFloat.g),
    Math.abs(atEnd.colorFloat.b - atStart.colorFloat.b),
  );
  assert.ok(
    seamRgbDiff < 3.5,
    `Full RGB ring seam (phase 0.999 -> 0.001) must be seamless (<3.5), got ${seamRgbDiff.toFixed(2)}`,
  );

  let sawRedDom = false;
  let sawGreenDom = false;
  let sawBlueDom = false;
  for (let i = 0; i < 24; i += 1) {
    const f = sampleCustomDynamicFrame([], 'spectrum', ringSec, i * 1000, 80, 100, 'ring');
    if (f.color.r > 240 && f.color.g < 40 && f.color.b < 40) sawRedDom = true;
    if (f.color.g > 240 && f.color.r < 40 && f.color.b < 40) sawGreenDom = true;
    if (f.color.b > 240 && f.color.r < 40 && f.color.g < 40) sawBlueDom = true;
  }
  assert.ok(
    sawRedDom && sawGreenDom && sawBlueDom,
    'Full RGB ring must traverse R, G and B primaries',
  );

  // 19c. Наследование «Весь RGB · Макс. цветов» в Музыке во всех 4 подрежимах
  const musicSpec = new AudioEngine();
  musicSpec.updateRuntimeParams({
    baseColor: { r: 255, g: 0, b: 0 },
    baseBrightness: 82,
    backdrop: {
      sourceTab: 'dynamic',
      kind: 'dynamic',
      label: 'Весь RGB · Макс.',
      color: { r: 255, g: 0, b: 0 },
      brightness: 82,
      dynamicStyle: 'spectrum',
      dynamicSpectrumMode: 'gamut',
      dynamicStepSeconds: 28,
      dynamicDepth: 85,
      dynamicBrightness: 82,
    },
  });
  musicSpec.setBaseMode('inherit');
  await musicSpec.start('device', true);
  assert.equal(musicSpec.getSnapshot().backdropLabel, 'Весь RGB · Макс.');
  for (const sm of ['pulse', 'rhythm', 'boost', 'flow'] as const) {
    musicSpec.setSubMode(sm);
    const out = musicSpec.computeLedTarget({ level: 0.75, envelope: 0.85 });
    assert.ok(out.targetBrightness > 10, `Full RGB music submode ${sm} must produce lit output`);
  }
  musicSpec.dispose();

  // 19d. КРИТИЧНЫЙ ТЕСТ v1.8.3: живое изменение «Охвата пастели» (0% -> 100%) на уже запущенном CustomDynamicEngine
  //      без перезапуска движка МГНОВЕННО меняет насыщенность кадра, snapshot.currentColor и BLE-пакет!
  bleManager.enableDemoMode();
  const liveDyn = new CustomDynamicEngine();
  liveDyn.updateParams({
    style: 'spectrum',
    spectrumMode: 'gamut',
    stepSeconds: 28,
    depth: 0,
    baseBrightness: 85,
  });
  liveDyn.start();
  const cAt0 = liveDyn.getSnapshot().currentColor;
  const minAt0 = Math.min(cAt0.r, cAt0.g, cAt0.b);
  assert.equal(
    minAt0,
    0,
    `At pastelDepth=0%, saturation must be pure 100% (got ${JSON.stringify(cAt0)})`,
  );

  bleManager.getSnapshot().packetHistory = [];
  liveDyn.updateParams({ depth: 100, immediate: true });
  await new Promise((r) => setTimeout(r, 35));

  const cAt100 = liveDyn.getSnapshot().currentColor;
  const minAt100 = Math.min(cAt100.r, cAt100.g, cAt100.b);
  assert.ok(
    minAt100 >= 75,
    `Live pastelDepth 0% -> 100% MUST immediately lift pastel floor >= 75 without restart (got ${JSON.stringify(cAt100)})`,
  );
  const pastelPkts = bleManager.getSnapshot().packetHistory.filter((p) => p.command === 'color');
  assert.ok(
    pastelPkts.length >= 1,
    'Live pastelDepth change MUST immediately emit a new BLE color packet',
  );
  const lastPkt = pastelPkts[pastelPkts.length - 1];
  assert.ok(
    Math.min(lastPkt.bytes[4], lastPkt.bytes[5], lastPkt.bytes[6]) >= 25,
    `Emitted BLE packet after pastelDepth=100% must carry raised pastel channels (got ${lastPkt.hex})`,
  );
  assert.equal(liveDyn.getLiveParams().depth, 100);
  liveDyn.dispose();
}

// 20. Музыка «под бит и вайб трека» v1.9.0: двухконтурный Macro-Loudness Vibe + Onset
{
  const det = new BeatDetector({
    sampleRate: 48000,
    fftSize: 512,
    cooldownMs: 145,
    punch: 70,
    vibeDepth: 70,
  });
  det.setSensitivity(65);

  const eng = new AudioEngine();
  eng.updateRuntimeParams({ baseBrightness: 100 });
  eng.setSubMode('pulse');
  eng.setTuning({ floor: 8, punch: 70, vibeDepth: 70 });

  let quietMaxBr = 0;
  let dropMaxBr = 0;
  let breakdownMaxBr = 0;
  let dropBeats = 0;
  let silenceBeats = 0;

  // Фаза A (0..4 сек): тихое вступление (RMS ~ 0.14, мягкие удары)
  for (let t = 0; t < 4000; t += 20) {
    const phase = t % 500;
    const kick = phase < 35 ? 0.12 : 0;
    const out = det.processEnergies(0.08 + kick, 0.13 + kick * 0.4, t);
    if (t >= 1200) {
      const target = eng.computeLedTarget(out);
      if (target.targetBrightness > quietMaxBr) quietMaxBr = target.targetBrightness;
    }
  }

  // Фаза B (4..8 сек): громкий дроп (RMS ~ 0.85, мощные удары)
  for (let t = 4000; t < 8000; t += 20) {
    const phase = (t - 4000) % 480;
    const kick = phase < 35 ? 0.36 : 0;
    const out = det.processEnergies(0.55 + kick, 0.82 + kick * 0.35, t);
    if (out.isBeat) dropBeats += 1;
    if (t >= 5200) {
      const target = eng.computeLedTarget(out);
      if (target.targetBrightness > dropMaxBr) dropMaxBr = target.targetBrightness;
    }
  }

  // Фаза C (8..13 сек): тихая яма после дропа (RMS ~ 0.15) — trackLoudPeak помнит дроп 40 сек!
  for (let t = 8000; t < 13000; t += 20) {
    const phase = (t - 8000) % 520;
    const kick = phase < 35 ? 0.14 : 0;
    const out = det.processEnergies(0.08 + kick, 0.14 + kick * 0.35, t);
    if (t >= 10200) {
      const target = eng.computeLedTarget(out);
      if (target.targetBrightness > breakdownMaxBr) breakdownMaxBr = target.targetBrightness;
    }
  }

  // Фаза D (13..15 сек): полная тишина -> 0 ложных ударов
  for (let t = 13000; t < 15000; t += 20) {
    const out = det.processEnergies(0.005, 0.005, t);
    if (out.isBeat) silenceBeats += 1;
  }

  assert.ok(
    quietMaxBr < 58,
    `Quiet verse must stay calm (<58% brightness at vibeDepth=70), got ${quietMaxBr}%`,
  );
  assert.ok(dropMaxBr >= 92, `Loud drop must expand to >= 92% brightness, got ${dropMaxBr}%`);
  assert.ok(
    breakdownMaxBr < 58,
    `Quiet breakdown after loud drop must fall back (<58%), got ${breakdownMaxBr}%`,
  );
  assert.ok(dropBeats >= 5, `Drop must trigger crisp onset beats (>=5), got ${dropBeats}`);
  assert.equal(silenceBeats, 0, 'Silence must trigger 0 false beats');

  // При vibeDepth = 0 вайб отключён -> даже тихий удар способен раскрываться до ~100%
  det.setVibeDepth(0);
  const flatVibe = det.processEnergies(0.28, 0.16, 15040);
  assert.equal(flatVibe.vibeFactor, 1, 'vibeDepth=0 must keep vibeFactor === 1');
  eng.dispose();
}

// 21. Неубиваемое сохранение темпа и режима Динамики при обрыве и переподключении BLE (v1.9.0)
{
  bleManager.enableDemoMode();
  const dyn = new CustomDynamicEngine();
  dyn.updateParams({
    colors: ['#FF4411', '#22AAFF', '#AA44FF'],
    style: 'crossfade',
    stepSeconds: 17.5,
    depth: 84,
    baseBrightness: 88,
  });
  dyn.start();

  assert.equal(dyn.getLiveParams().stepSeconds, 17.5);
  assert.equal(dyn.getSnapshot().running, true);
  assert.equal(bleManager.isStreamActive(), true);

  bleManager.getSnapshot().packetHistory = [];
  bleManager.simulateDisconnectAndReconnect();
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(
    dyn.getLiveParams().stepSeconds,
    17.5,
    'Dynamic stepSeconds MUST survive BLE disconnect & reconnect unchanged',
  );
  assert.equal(dyn.getLiveParams().style, 'crossfade');
  assert.equal(dyn.getLiveParams().depth, 84);
  assert.equal(
    dyn.getSnapshot().running,
    true,
    'Dynamic engine MUST stay running across BLE disconnect & reconnect',
  );
  assert.equal(bleManager.isStreamActive(), true);

  const hist = bleManager.getSnapshot().packetHistory;
  assert.ok(
    hist.some((p) => p.command === 'power'),
    'Reconnect during active Dynamic must restore strip power',
  );
  assert.ok(
    hist.some((p) => p.command === 'color'),
    'Reconnect during active Dynamic must resume dynamic frames cleanly',
  );
  dyn.dispose();
}

// 22. Миграция localStorage v8 -> v9 и сохранение всех 6 тем персонализации (калибровка v1.8.5 не тронута!)
{
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, val: string) => store.set(k, val),
    },
  };
  try {
    // 22a. Миграция из v1.8.5 (schemaVersion: 8)
    store.set(
      STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 8,
        theme: 'dark',
        oledNightMode: false,
        transitionSpeed: 'smooth',
        calibration: {
          profile: 'grisard-rgb',
          balance: { r: 100, g: 100, b: 100 },
          staticDimming: 'software',
          turnOnFloorG: 8,
          turnOnFloorB: 9,
        },
        musicTuning: {
          focus: 'beat',
          punch: 70,
          floor: 12,
          cooldownMs: 145,
        },
        mode: 'custom-dynamic',
        dynamicStepSeconds: 14.5,
      }),
    );

    const migrated = loadPersistedState();
    assert.equal(migrated.schemaVersion, 9);
    assert.equal(migrated.themeId, 'obsidian');
    assert.equal(migrated.transitionSpeed, 'silk', 'v8 smooth migrates to v9 silk');
    assert.equal(migrated.accentMode, 'live');
    assert.equal(migrated.domeIntensity, 'subtle');
    assert.equal(migrated.arcStyle, 'classic');
    assert.equal(migrated.musicTuning.vibeDepth, 70);
    assert.equal(
      migrated.mode,
      'custom-dynamic',
      'custom-dynamic mode must persist across reloads',
    );
    assert.equal(migrated.dynamicStepSeconds, 14.5);
    assert.equal(migrated.calibration.turnOnFloorG, 8, 'v1.8.5 floorG=8 must stay intact');
    assert.equal(migrated.calibration.turnOnFloorB, 9, 'v1.8.5 floorB=9 must stay intact');

    // 22b. Сохранение и чтение полной персонализации (тема Графит / Полночь / Тёплый шёлк, имя комнаты, HEX/RGB)
    for (const tid of [
      'obsidian',
      'ceramic',
      'oled',
      'graphite',
      'midnight',
      'warm-silk',
    ] as const) {
      savePersistedState({
        ...DEFAULT_APP_STATE,
        themeId: tid,
        accentMode: 'ice',
        domeIntensity: 'rich',
        arcStyle: 'bold',
        customStripName: 'Спальня',
        showColorCode: true,
        startTab: 'dynamic',
        hapticLevel: 'crisp',
      });
      const loaded = loadPersistedState();
      assert.equal(loaded.themeId, tid);
      assert.equal(loaded.accentMode, 'ice');
      assert.equal(loaded.domeIntensity, 'rich');
      assert.equal(loaded.arcStyle, 'bold');
      assert.equal(loaded.customStripName, 'Спальня');
      assert.equal(loaded.showColorCode, true);
      assert.equal(loaded.startTab, 'dynamic');
      assert.equal(loaded.hapticLevel, 'crisp');
    }
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
}

// 23. Работа RGB-круга после выключения Bluetooth (v1.9.1):
//     — 23a: Потоковый «Весь RGB · Чистый круг» продолжает двигаться по фазе при отключённом BT
//            (не обнуляет темп и фазу, не спамит пакетами в офлайне, мягко подхватывает живую фазу при включении BT);
//     — 23b: Автономный «Весь RGB · Без BT (чип)» шлёт BR->Speed->Mode (0x87), 0 RGB-пакетов в стриме,
//            крутит визуальный круг и при обратном включении BT НЕ перезаписывает работающий чип RGB-пакетом!
{
  // 23a. Потоковый «Весь RGB» при отключении и повторном включении BT
  bleManager.enableDemoMode();
  const streamDyn = new CustomDynamicEngine();
  streamDyn.updateParams({
    style: 'spectrum',
    spectrumMode: 'ring',
    stepSeconds: 12,
    depth: 100,
    baseBrightness: 85,
  });
  streamDyn.start();
  const colorStart = { ...streamDyn.getSnapshot().currentColor };

  bleManager.simulateDisconnect();
  bleManager.getSnapshot().packetHistory = [];
  const tBase = Date.now();
  streamDyn.tickNow(tBase + 2500);
  streamDyn.tickNow(tBase + 5000);
  const colorWhileOff = { ...streamDyn.getSnapshot().currentColor };

  assert.equal(
    streamDyn.getSnapshot().running,
    true,
    'Streaming RGB circle must stay running while Bluetooth is OFF',
  );
  assert.equal(streamDyn.getLiveParams().stepSeconds, 12);
  const movedOff =
    Math.abs(colorWhileOff.r - colorStart.r) +
    Math.abs(colorWhileOff.g - colorStart.g) +
    Math.abs(colorWhileOff.b - colorStart.b);
  assert.ok(
    movedOff > 40,
    `RGB circle phase must advance continuously while BT is OFF (start=${JSON.stringify(colorStart)}, off=${JSON.stringify(colorWhileOff)})`,
  );
  assert.equal(
    bleManager.getSnapshot().packetHistory.length,
    0,
    'Disconnected BLE must skip GATT writes silently',
  );

  // Обратное включение BT: темп сохранён, лента получает power + живой цвет без сброса фазы!
  bleManager.simulateReconnect(true);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(streamDyn.getLiveParams().stepSeconds, 12);
  assert.equal(streamDyn.getSnapshot().running, true);
  assert.ok(bleManager.getSnapshot().packetHistory.some((p) => p.command === 'color'));
  streamDyn.dispose();

  // 23b. Автономный «Без BT (чип)»
  bleManager.enableDemoMode();
  bleManager.setConfig({ protocolOverride: 'elk-bledom' });
  bleManager.getSnapshot().packetHistory = [];

  const chipDyn = new CustomDynamicEngine();
  chipDyn.updateParams({
    style: 'spectrum',
    spectrumMode: 'chip',
    chipStyle: 'smooth-rgb',
    stepSeconds: 20,
    baseBrightness: 80,
  });
  chipDyn.start();
  await new Promise((r) => setTimeout(r, 45));

  const initPkts = bleManager.getSnapshot().packetHistory;
  assert.equal(
    initPkts.filter((p) => p.command === 'color').length,
    0,
    'Bez BT chip mode must emit ZERO RGB stream packets on start',
  );
  assert.ok(
    initPkts.some((p) => p.hex === '7E 00 03 87 03 00 00 00 EF'),
    'Bez BT chip mode must emit ELK-BLEDOM 0x87 smooth RGB hardware mode',
  );

  // Визуальный круг двигается, но 0 RGB-пакетов уходит в BLE
  bleManager.getSnapshot().packetHistory = [];
  const c0 = { ...chipDyn.getSnapshot().currentColor };
  chipDyn.tickNow(Date.now() + 4500);
  const c1 = { ...chipDyn.getSnapshot().currentColor };
  assert.ok(
    Math.abs(c1.r - c0.r) + Math.abs(c1.g - c0.g) + Math.abs(c1.b - c0.b) > 40,
    'Chip mode must smoothly advance visual RGB wheel marker',
  );
  assert.equal(
    bleManager.getSnapshot().packetHistory.filter((p) => p.command === 'color').length,
    0,
    'Chip mode ticks must NEVER emit RGB packets',
  );

  // Отключаем BT и включаем обратно: при реконнекте chip-режима НЕ шлём RGB, чтобы не сбить чип!
  bleManager.simulateDisconnect();
  bleManager.getSnapshot().packetHistory = [];
  bleManager.simulateReconnect(true);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    bleManager.getSnapshot().packetHistory.filter((p) => p.command === 'color').length,
    0,
    'Reconnecting in Bez BT chip mode must NOT overwrite hardware strip mode with RGB',
  );
  chipDyn.dispose();

  // Сохранение dynamicSpectrumMode='chip' + dynamicChipStyle='soft-breath' в localStorage
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, val: string) => store.set(k, val),
    },
  };
  try {
    savePersistedState({
      ...DEFAULT_APP_STATE,
      dynamicStyle: 'spectrum',
      dynamicSpectrumMode: 'chip',
      dynamicChipStyle: 'soft-breath',
    });
    const loaded = loadPersistedState();
    assert.equal(loaded.dynamicSpectrumMode, 'chip');
    assert.equal(loaded.dynamicChipStyle, 'soft-breath');
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  }
}

console.log(
  '✓ Beat DSP (10-min 18k-frame + Vibe/Onset), Unbreakable Dynamic + Без BT Chip + Offline Phase & OTA v1.9.1 tests passed',
);
