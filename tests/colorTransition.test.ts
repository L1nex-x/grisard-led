import assert from 'node:assert/strict';
import {
  ColorTransitionEngine,
  computePwmBezierControl,
  easeInOutCubic,
  easeOutCubic,
  getTransitionDurationMs,
  interpolateOklabRgb,
  MORPH_STEP_MS,
  PwmTransitionEngine,
  sampleOklabCatmullRomFloat,
  samplePwmMorphPoint,
  smootherstep,
} from '../src/ble/colorTransition';
import {
  calibrateAtomicStreamBytes,
  calibrateAtomicStreamFloat,
  DEFAULT_CALIBRATION_CONFIG,
} from '../src/ble/ledCalibration';
import type { RgbColor } from '../src/ble/types';

// 1. Базовая математика OKLab-интерполяции, кривых smootherstep и замкнутого Catmull-Rom сплайна
{
  assert.equal(getTransitionDurationMs('silk', 'color'), 950);
  assert.equal(getTransitionDurationMs('silk', 'brightness'), 480);
  assert.equal(getTransitionDurationMs('silk', 'power-on'), 800);
  assert.equal(getTransitionDurationMs('silk', 'power-off'), 1000);
  assert.equal(getTransitionDurationMs('smooth'), 600);
  assert.equal(getTransitionDurationMs('fast'), 220);
  assert.equal(getTransitionDurationMs('instant'), 0);

  assert.equal(smootherstep(0), 0);
  assert.equal(smootherstep(0.5), 0.5);
  assert.equal(smootherstep(1), 1);
  assert.ok(smootherstep(0.02) < 0.0001, 'smootherstep must have zero derivative at start');
  assert.ok(1 - smootherstep(0.98) < 0.0001, 'smootherstep must have zero derivative at end');

  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.8, 'Ease-out cubic must move briskly at start');
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);

  const red: RgbColor = { r: 255, g: 30, b: 20 };
  const blue: RgbColor = { r: 30, g: 90, b: 255 };
  assert.deepEqual(interpolateOklabRgb(red, blue, 0), red);
  assert.deepEqual(interpolateOklabRgb(red, blue, 1), blue);
  const mid = interpolateOklabRgb(red, blue, 0.5);
  assert.ok(
    mid.r > 80 && mid.b > 80,
    `OKLab midpoint should stay luminous, got ${JSON.stringify(mid)}`,
  );

  // Замкнутый OKLab Catmull-Rom сплайн: непрерывность при переходе через границу цикла (N-1 -> 0)
  const ring: RgbColor[] = [
    { r: 255, g: 40, b: 20 },
    { r: 20, g: 220, b: 140 },
    { r: 45, g: 100, b: 255 },
    { r: 195, g: 55, b: 245 },
  ];
  const beforeWrap = sampleOklabCatmullRomFloat(ring, 3, 0.999);
  const afterWrap = sampleOklabCatmullRomFloat(ring, 0, 0.001);
  const wrapJump = Math.max(
    Math.abs(beforeWrap.r - afterWrap.r),
    Math.abs(beforeWrap.g - afterWrap.g),
    Math.abs(beforeWrap.b - afterWrap.b),
  );
  assert.ok(wrapJump < 2.0, `Catmull-Rom loop boundary must be seamless, got jump=${wrapJump}`);
}

// 2. Плавный переход выдаёт промежуточные кадры и ровно 1 финальный кадр с целевым цветом
{
  const engine = new ColorTransitionEngine();
  engine.snap({ r: 255, g: 0, b: 0 }, 80);

  const frames: Array<{ color: RgbColor; brightness: number; isFinal: boolean }> = [];
  let completed = false;

  engine.transitionTo({ r: 0, g: 120, b: 255 }, 40, 180, {
    onFrame: (f) => frames.push(f),
    onComplete: () => {
      completed = true;
    },
  });

  await new Promise((r) => setTimeout(r, 290));

  assert.equal(completed, true, 'Transition must call onComplete');
  assert.ok(frames.length >= 3, `Expected >= 3 interpolated frames, got ${frames.length}`);
  const last = frames[frames.length - 1];
  assert.equal(last.isFinal, true);
  assert.deepEqual(last.color, { r: 0, g: 120, b: 255 });
  assert.equal(last.brightness, 40);
}

// 3. Мгновенный перехват (snap / новый transitionTo) отменяет старый переход без лишних хвостов
{
  const engine = new ColorTransitionEngine();
  engine.snap({ r: 255, g: 0, b: 0 }, 100);

  let oldCompleted = false;
  let oldFinalFired = false;

  engine.transitionTo({ r: 0, g: 255, b: 0 }, 100, 220, {
    onFrame: (f) => {
      if (f.isFinal) oldFinalFired = true;
    },
    onComplete: () => {
      oldCompleted = true;
    },
  });

  await new Promise((r) => setTimeout(r, 60));
  // Пользователь начал драг пальцем — немедленный snap отменяет активный crossfade
  engine.snap({ r: 12, g: 34, b: 56 }, 77);
  await new Promise((r) => setTimeout(r, 240));

  assert.equal(oldCompleted, false, 'Interrupted transition must NOT fire onComplete');
  assert.equal(oldFinalFired, false, 'Interrupted transition must NOT emit stale final frame');
  assert.deepEqual(engine.getCurrentState().color, { r: 12, g: 34, b: 56 });
  assert.equal(engine.getCurrentState().brightness, 77);
}

// 4. Режим instant (duration = 0) сразу выдаёт ровно 1 финальный кадр синхронно
{
  const engine = new ColorTransitionEngine();
  engine.snap({ r: 10, g: 20, b: 30 }, 50);

  const frames: Array<{ color: RgbColor; brightness: number; isFinal: boolean }> = [];
  let completed = false;
  engine.transitionTo({ r: 200, g: 180, b: 100 }, 90, 0, {
    onFrame: (f) => frames.push(f),
    onComplete: () => {
      completed = true;
    },
  });

  assert.equal(frames.length, 1);
  assert.equal(frames[0].isFinal, true);
  assert.deepEqual(frames[0].color, { r: 200, g: 180, b: 100 });
  assert.equal(completed, true);
}

// 5. Continuous State Morpher v1.9.0: старт строго от trackLiveOutput (float) + нулевой рывок на первом кадре
{
  const engine = new ColorTransitionEngine();
  engine.trackLiveOutput({ r: 40.4, g: 210.6, b: 155.2 }, 66.5);
  const st = engine.getCurrentFloatState();
  assert.ok(Math.abs(st.colorFloat.g - 210.6) < 0.01);
  assert.ok(Math.abs(st.brightnessFloat - 66.5) < 0.01);

  const frames: Array<{ color: RgbColor; brightness: number; isFinal: boolean }> = [];
  engine.transitionTo({ r: 255, g: 40, b: 10 }, 95, 240, {
    onFrame: (f) => frames.push(f),
  });
  await new Promise((r) => setTimeout(r, 320));
  assert.ok(frames.length >= 6, `Expected >= 6 silk 33Hz frames, got ${frames.length}`);

  // Первый кадр не должен резко прыгать от исходного trackLiveOutput
  const firstJump = Math.max(
    Math.abs(frames[0].color.r - 40),
    Math.abs(frames[0].color.g - 211),
    Math.abs(frames[0].color.b - 155),
  );
  assert.ok(
    firstJump <= 35,
    `First frame of smootherstep transition must start smoothly from live output (jump=${firstJump})`,
  );

  // Финальный кадр точный
  const last = frames[frames.length - 1];
  assert.equal(last.isFinal, true);
  assert.deepEqual(last.color, { r: 255, g: 40, b: 10 });
  assert.equal(last.brightness, 95);
}

// 6. «Масляный» 50 Гц PWM-Space Morpher v1.9.1:
//    — НИКАКИХ скачков 0 -> 8/9 на границе зажигания (Чистый красный -> Вишнёвый / Алый, Чёрный -> Кармин 15%);
//    — Противоположные оттенки (Красный -> Голубой) идут по Безье-дуге через живой цвет, а не тускло-серый;
//    — Финальный кадр 100% побайтово равен калибровке v1.8.5!
{
  assert.equal(MORPH_STEP_MS, 20, 'Morph cadence must be 20ms (50 Hz)');

  const assertSmoothPwmTransition = (
    label: string,
    startPwm: { r: number; g: number; b: number },
    targetUi: RgbColor,
    targetBr: number,
    steps: number,
    maxAllowedStep: number,
  ) => {
    const endPwm = calibrateAtomicStreamFloat(targetUi, DEFAULT_CALIBRATION_CONFIG, targetBr);
    const expectedRest = calibrateAtomicStreamBytes(targetUi, DEFAULT_CALIBRATION_CONFIG, targetBr);
    let prev = {
      r: Math.round(startPwm.r),
      g: Math.round(startPwm.g),
      b: Math.round(startPwm.b),
    };
    let maxStep = 0;

    for (let i = 1; i <= steps; i += 1) {
      const p = samplePwmMorphPoint(startPwm, null, endPwm, i / steps, true);
      const cur = { r: Math.round(p.r), g: Math.round(p.g), b: Math.round(p.b) };
      const step = Math.max(
        Math.abs(cur.r - prev.r),
        Math.abs(cur.g - prev.g),
        Math.abs(cur.b - prev.b),
      );
      if (step > maxStep) maxStep = step;
      prev = cur;
    }

    assert.ok(
      maxStep <= maxAllowedStep,
      `${label}: max PWM jump per 20ms frame must be <= ${maxAllowedStep} (got ${maxStep})`,
    );
    assert.deepEqual(prev, expectedRest, `${label}: final PWM byte must match v1.8.5 1:1`);
  };

  // Чистый красный (255, 0, 0) -> Вишнёвый (255, 0, 24) на 100% за 500 мс (25 кадров 50 Гц): 0 скачка 0 -> 9!
  assertSmoothPwmTransition(
    'Pure Red -> Cherry 100%',
    { r: 255, g: 0, b: 0 },
    { r: 255, g: 0, b: 24 },
    100,
    25,
    2,
  );
  // Чистый красный -> Алый (255, 26, 0) на 100% за 400 мс (20 кадров): финал ровно (255, 11, 0), maxStep <= 2!
  assertSmoothPwmTransition(
    'Pure Red -> Scarlet 100%',
    { r: 255, g: 0, b: 0 },
    { r: 255, g: 26, b: 0 },
    100,
    20,
    2,
  );
  // Чёрный (0, 0, 0) -> Кармин (255, 0, 40) на 15% за 600 мс (30 кадров): 0 скачка 0 -> 9!
  assertSmoothPwmTransition(
    'Black -> Carmine 15%',
    { r: 0, g: 0, b: 0 },
    { r: 255, g: 0, b: 40 },
    15,
    30,
    3,
  );

  // Противоположные оттенки: Чистый красный -> Голубой 85% через Безье-дугу без тусклого провала
  const redStartPwm = calibrateAtomicStreamFloat(
    { r: 255, g: 0, b: 0 },
    DEFAULT_CALIBRATION_CONFIG,
    85,
  );
  const cyanEndPwm = calibrateAtomicStreamFloat(
    { r: 0, g: 230, b: 255 },
    DEFAULT_CALIBRATION_CONFIG,
    85,
  );
  const ctrl = computePwmBezierControl(
    redStartPwm,
    cyanEndPwm,
    { r: 255, g: 0, b: 0 },
    { r: 0, g: 230, b: 255 },
    85,
    85,
    DEFAULT_CALIBRATION_CONFIG,
  );
  assert.ok(ctrl !== null, 'Opposite hues (>105 deg) must generate PWM Bezier mid-waypoint');
  const mid = samplePwmMorphPoint(redStartPwm, ctrl, cyanEndPwm, 0.5, true);
  assert.ok(
    Math.max(mid.r, mid.g, mid.b) >= 150,
    `Opposite-hue Bezier midpoint must stay vivid (got ${JSON.stringify(mid)})`,
  );

  // Живой PwmTransitionEngine (50 Гц) выдаёт >= 12 кадров за 400 мс, 0 скачка 0->9 и точный финал
  const pwmEngine = new PwmTransitionEngine();
  pwmEngine.snapPwm({ r: 255, g: 0, b: 0 });
  const pwmFrames: Array<{ r: number; g: number; b: number; isFinal: boolean }> = [];
  pwmEngine.morphToPwm({ r: 255, g: 0, b: 25 }, 400, {
    onFrame: ({ pwmBytes, isFinal }) => pwmFrames.push({ ...pwmBytes, isFinal }),
  });
  await new Promise((r) => setTimeout(r, 520));
  assert.ok(pwmFrames.length >= 12, `Expected >= 12 50Hz PWM frames, got ${pwmFrames.length}`);
  const firstNonZeroB = pwmFrames.find((f) => f.b > 0);
  assert.ok(
    firstNonZeroB && firstNonZeroB.b <= 3,
    `First non-zero B step must rise gently from 0 (<=3, no 0->9 jump), got ${firstNonZeroB?.b}`,
  );
  for (let i = 1; i < pwmFrames.length; i += 1) {
    const dB = Math.abs(pwmFrames[i].b - pwmFrames[i - 1].b);
    assert.ok(dB <= 4, `PWM B channel must climb smoothly without jump (got dB=${dB})`);
  }
  const lastPwm = pwmFrames[pwmFrames.length - 1];
  assert.equal(lastPwm.isFinal, true);
  assert.deepEqual({ r: lastPwm.r, g: lastPwm.g, b: lastPwm.b }, { r: 255, g: 0, b: 25 });
}

console.log(
  '✓ Color transition engine tests passed (50Hz PWM-Space Morpher, Bezier opposite-hue arc, 0->9 jump eliminated, OKLab smootherstep)',
);
