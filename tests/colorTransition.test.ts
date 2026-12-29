import assert from 'node:assert/strict';
import {
  ColorTransitionEngine,
  easeOutCubic,
  getTransitionDurationMs,
  interpolateOklabRgb,
} from '../src/ble/colorTransition';
import type { RgbColor } from '../src/ble/types';

// 1. Базовая математика OKLab-интерполяции и кривых
{
  assert.equal(getTransitionDurationMs('smooth'), 400);
  assert.equal(getTransitionDurationMs('fast'), 200);
  assert.equal(getTransitionDurationMs('instant'), 0);

  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.8, 'Ease-out cubic must move briskly at start');

  const red: RgbColor = { r: 255, g: 30, b: 20 };
  const blue: RgbColor = { r: 30, g: 90, b: 255 };
  assert.deepEqual(interpolateOklabRgb(red, blue, 0), red);
  assert.deepEqual(interpolateOklabRgb(red, blue, 1), blue);
  const mid = interpolateOklabRgb(red, blue, 0.5);
  assert.ok(
    mid.r > 80 && mid.b > 80,
    `OKLab midpoint should stay luminous, got ${JSON.stringify(mid)}`,
  );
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

console.log('✓ Color transition engine tests passed (OKLab crossfade, interrupt/snap, instant)');
