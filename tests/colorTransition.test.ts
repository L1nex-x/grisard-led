import assert from 'node:assert/strict';
import {
  ColorTransitionEngine,
  easeInOutCubic,
  easeOutCubic,
  getTransitionDurationMs,
  interpolateOklabRgb,
  sampleOklabCatmullRomFloat,
  smootherstep,
} from '../src/ble/colorTransition';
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

console.log(
  '✓ Color transition engine tests passed (OKLab smootherstep silk, live tracking, interrupt/snap, instant)',
);
