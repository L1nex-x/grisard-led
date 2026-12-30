import assert from 'node:assert/strict';
import {
  calibrateAtomicStreamBytes,
  calibrateRgbForLed,
  DEFAULT_CALIBRATION_CONFIG,
  hueToWarpedAngle,
  warpedAngleToHue,
} from '../src/ble/ledCalibration';
import { hsvToRgb } from '../src/utils/colorMath';

function srgbToLin(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function oklabDistance(
  c1: { r: number; g: number; b: number },
  c2: { r: number; g: number; b: number },
): number {
  const toLab = (c: { r: number; g: number; b: number }) => {
    const r = srgbToLin(c.r);
    const g = srgbToLin(c.g);
    const b = srgbToLin(c.b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const a = toLab(c1);
  const b = toLab(c2);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// 1. Гладкая C∞-периодическая карта углов круга v1.8.0: строгая монотонность + точный round-trip + 0 шва на 359° -> 0° -> 1°
{
  let prevHue = -1;
  for (let angle = 0; angle < 360; angle += 1) {
    const hue = warpedAngleToHue(angle);
    assert.ok(
      hue > prevHue,
      `Hue must grow monotonically at angle=${angle} (${prevHue} -> ${hue})`,
    );
    prevHue = hue;

    const backAngle = hueToWarpedAngle(hue);
    const angErr = Math.min(Math.abs(backAngle - angle), 360 - Math.abs(backAngle - angle));
    assert.ok(
      angErr < 0.001,
      `Round-trip mismatch: angle=${angle} -> hue=${hue} -> back=${backAngle}`,
    );
  }

  // Тёплая зона (красный -> золото = 52° HSV) заметно расширена (> 72° на диске)
  const goldAngle = hueToWarpedAngle(52);
  assert.ok(
    goldAngle >= 72 && goldAngle <= 86,
    `Expected expanded warm arc ~76°, got ${goldAngle}°`,
  );

  // Критичный тест непрерывности малина -> красный (330° -> 359° -> 0° -> 15° по 1°)
  let maxLabJump = 0;
  let seamJump = 0;
  for (let deg = 330; deg < 375; deg += 1) {
    const a1 = deg % 360;
    const a2 = (deg + 1) % 360;
    const rgb1 = hsvToRgb({ h: warpedAngleToHue(a1), s: 100, v: 100 });
    const rgb2 = hsvToRgb({ h: warpedAngleToHue(a2), s: 100, v: 100 });
    const d = oklabDistance(rgb1, rgb2);
    if (d > maxLabJump) maxLabJump = d;
    if (a1 === 359 && a2 === 0) seamJump = d;
  }
  assert.ok(
    maxLabJump < 0.015,
    `Magenta -> Red arc (330°..15°) must have zero sudden jumps (maxLabJump=${maxLabJump.toFixed(4)})`,
  );
  assert.ok(
    seamJump <= maxLabJump && seamJump < 0.008,
    `359° -> 0° seam must be silky smooth (seamJump=${seamJump.toFixed(4)})`,
  );
}

// 2. Профиль 5050 RGB компенсирует избыточный зелёный и синий (оранжевый и тёплый белый не зеленят)
{
  const amber = { r: 255, g: 165, b: 40 };
  const raw = calibrateRgbForLed(amber, { profile: 'raw', balance: { r: 100, g: 100, b: 100 } });
  const cal = calibrateRgbForLed(amber, DEFAULT_CALIBRATION_CONFIG);

  assert.deepEqual(raw, amber, 'RAW profile with 100% balance must be identity');
  assert.equal(cal.r, 255, 'Dominant red channel stays full brightness');
  assert.ok(
    cal.g < raw.g * 0.45,
    `5050 RGB profile must tame green channel in amber (raw.g=${raw.g}, cal.g=${cal.g})`,
  );
  assert.ok(cal.b <= 20, `Warm amber must suppress parasitic blue (cal.b=${cal.b})`);

  const warmWhite = { r: 255, g: 225, b: 180 };
  const calWhite = calibrateRgbForLed(warmWhite, DEFAULT_CALIBRATION_CONFIG);
  assert.ok(
    calWhite.r > calWhite.g && calWhite.g > calWhite.b,
    `Calibrated warm white must keep R > G > B, got ${JSON.stringify(calWhite)}`,
  );
  assert.ok(calWhite.g < warmWhite.g - 70, 'Green must be reduced in warm white on 5050 RGB');
}

// 3. Обход «мёртвой зоны» нижнего ШИМ в статике на высокой яркости
{
  const lowActive = calibrateRgbForLed({ r: 255, g: 75, b: 0 }, DEFAULT_CALIBRATION_CONFIG);
  assert.equal(lowActive.b, 0);
  assert.ok(
    lowActive.g === 0 || lowActive.g >= 14,
    `Active PWM channel must be 0 or >= 14 deadzone floor, got g=${lowActive.g}`,
  );

  const nearPureRed = calibrateRgbForLed({ r: 255, g: 10, b: 5 }, DEFAULT_CALIBRATION_CONFIG);
  assert.equal(nearPureRed.g, 0);
  assert.equal(nearPureRed.b, 0);
}

// 4. КРИТИЧНЫЙ ТЕСТ v1.8.0: Chromaticity-Locked Low-End Scaling — на яркости 18%, 10%, 5%, 2%, 1%
//    розовый, малиновый, оранжевый, жёлтый, фиолетовый, бирюзовый и тёплый белый НИКОГДА не вырождаются в чистый красный!
{
  const testLevels = [18, 10, 5, 2, 1] as const;
  const cases: ReadonlyArray<{
    name: string;
    rgb: { r: number; g: number; b: number };
    expectGMin?: number;
    expectBMin?: number;
    expectRZero?: boolean;
  }> = [
    { name: 'Розовый', rgb: { r: 255, g: 51, b: 136 }, expectGMin: 3, expectBMin: 4 },
    { name: 'Малиновый', rgb: { r: 232, g: 32, b: 104 }, expectGMin: 3, expectBMin: 4 },
    { name: 'Оранжевый', rgb: { r: 255, g: 107, b: 26 }, expectGMin: 4 },
    { name: 'Жёлтый', rgb: { r: 255, g: 224, b: 32 }, expectGMin: 4 },
    { name: 'Фиолетовый', rgb: { r: 147, g: 71, b: 255 }, expectGMin: 3, expectBMin: 4 },
    {
      name: 'Бирюзовый',
      rgb: { r: 12, g: 208, b: 214 },
      expectGMin: 4,
      expectBMin: 4,
      expectRZero: true,
    },
    { name: 'Тёплый белый', rgb: { r: 255, g: 225, b: 179 }, expectGMin: 4, expectBMin: 4 },
  ];

  for (const br of testLevels) {
    for (const tc of cases) {
      const out = calibrateAtomicStreamBytes(tc.rgb, DEFAULT_CALIBRATION_CONFIG, br);
      if (tc.expectGMin !== undefined) {
        assert.ok(
          out.g >= tc.expectGMin,
          `${tc.name} at ${br}% collapsed green channel (looks red!): got ${JSON.stringify(out)}`,
        );
      }
      if (tc.expectBMin !== undefined) {
        assert.ok(
          out.b >= tc.expectBMin,
          `${tc.name} at ${br}% collapsed blue channel (looks red!): got ${JSON.stringify(out)}`,
        );
      }
      if (tc.expectRZero) {
        assert.equal(out.r, 0, `${tc.name} at ${br}% must keep R=0, got ${JSON.stringify(out)}`);
      }
      // Проверка: на низкой яркости не раздувается до 100%
      assert.ok(
        Math.max(out.r, out.g, out.b) <= 85,
        `${tc.name} at ${br}% should stay genuinely dim (<=85), got ${JSON.stringify(out)}`,
      );
    }
  }
}

// 5. Профиль 2835 / Раздельные диоды сильнее очищает насыщенные цвета от примеси слабых каналов
{
  const saturatedOrange = { r: 255, g: 140, b: 28 };
  const discrete = calibrateRgbForLed(saturatedOrange, {
    profile: 'discrete-2835',
    balance: { r: 100, g: 100, b: 100 },
  });
  assert.equal(discrete.b, 0, '2835 discrete profile clears weak <14% channel on high saturation');
}

// 6. Пользовательские ползунки баланса R/G/B (50..100%) корректно масштабируют выход
{
  const halfGreenRaw = calibrateRgbForLed(
    { r: 200, g: 200, b: 200 },
    { profile: 'raw', balance: { r: 100, g: 50, b: 75 } },
  );
  assert.deepEqual(halfGreenRaw, { r: 200, g: 100, b: 150 });

  const bal100 = calibrateRgbForLed(
    { r: 255, g: 255, b: 255 },
    { profile: 'grisard-rgb', balance: { r: 100, g: 100, b: 100 } },
  );
  const bal60 = calibrateRgbForLed(
    { r: 255, g: 255, b: 255 },
    { profile: 'grisard-rgb', balance: { r: 100, g: 60, b: 100 } },
  );
  assert.ok(bal60.g < bal100.g, 'Lowering G balance must reduce calibrated green output');
}

console.log(
  '✓ LED hardware calibration tests passed (C∞ seamless warp, 330°->15° continuity, low-brightness 1..18% chromatic lock, 5050/2835/RAW)',
);
