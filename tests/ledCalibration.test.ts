import assert from 'node:assert/strict';
import {
  calibrateRgbForLed,
  DEFAULT_CALIBRATION_CONFIG,
  hueToWarpedAngle,
  warpedAngleToHue,
} from '../src/ble/ledCalibration';

// 1. Перцептивная карта углов круга: строгая монотонность + расширенная тёплая зона (108°) + точный round-trip
{
  let prevHue = -1;
  for (let angle = 0; angle < 360; angle += 3) {
    const hue = warpedAngleToHue(angle);
    assert.ok(
      hue > prevHue,
      `Hue must grow monotonically at angle=${angle} (${prevHue} -> ${hue})`,
    );
    prevHue = hue;

    const backAngle = hueToWarpedAngle(hue);
    assert.ok(
      Math.abs(backAngle - angle) < 0.01,
      `Round-trip mismatch: angle=${angle} -> hue=${hue} -> back=${backAngle}`,
    );
  }

  // Тёплая зона (красный -> золото = 52° HSV) должна занимать >= 100° на круге
  const goldAngle = hueToWarpedAngle(52);
  assert.ok(goldAngle >= 105 && goldAngle <= 112, `Expected warm arc ~108°, got ${goldAngle}°`);
}

// 2. Профиль Grisard RGB компенсирует избыточный зелёный и синий (оранжевый и тёплый белый не зеленят)
{
  const amber = { r: 255, g: 165, b: 40 };
  const raw = calibrateRgbForLed(amber, { profile: 'raw', balance: { r: 100, g: 100, b: 100 } });
  const cal = calibrateRgbForLed(amber, DEFAULT_CALIBRATION_CONFIG);

  assert.deepEqual(raw, amber, 'RAW profile with 100% balance must be identity');
  assert.equal(cal.r, 255, 'Dominant red channel stays full brightness');
  assert.ok(
    cal.g < raw.g * 0.45,
    `Grisard profile must tame green channel in amber (raw.g=${raw.g}, cal.g=${cal.g})`,
  );
  assert.ok(cal.b <= 20, `Warm amber must suppress parasitic blue (cal.b=${cal.b})`);

  // Тёплый белый: R > G > B и заметно теплее, чем RAW
  const warmWhite = { r: 255, g: 225, b: 180 };
  const calWhite = calibrateRgbForLed(warmWhite, DEFAULT_CALIBRATION_CONFIG);
  assert.ok(
    calWhite.r > calWhite.g && calWhite.g > calWhite.b,
    `Calibrated warm white must keep R > G > B, got ${JSON.stringify(calWhite)}`,
  );
  assert.ok(calWhite.g < warmWhite.g - 70, 'Green must be reduced in warm white on 5050 RGB');
}

// 3. Обход «мёртвой зоны» нижнего ШИМ (активный канал не падает в 1..13, а очень слабый уходит в 0)
{
  const lowActive = calibrateRgbForLed({ r: 255, g: 75, b: 0 }, DEFAULT_CALIBRATION_CONFIG);
  assert.equal(lowActive.b, 0);
  assert.ok(
    lowActive.g === 0 || lowActive.g >= 14,
    `Active PWM channel must be 0 or >= 14 deadzone floor, got g=${lowActive.g}`,
  );

  // Очень слабый паразитный канал < 1.2% после гаммы обнуляется
  const nearPureRed = calibrateRgbForLed({ r: 255, g: 10, b: 5 }, DEFAULT_CALIBRATION_CONFIG);
  assert.equal(nearPureRed.g, 0);
  assert.equal(nearPureRed.b, 0);
}

// 4. Профиль 2835 / Раздельные диоды сильнее очищает насыщенные цвета от примеси слабых каналов
{
  const saturatedOrange = { r: 255, g: 140, b: 28 };
  const discrete = calibrateRgbForLed(saturatedOrange, {
    profile: 'discrete-2835',
    balance: { r: 100, g: 100, b: 100 },
  });
  assert.equal(discrete.b, 0, '2835 discrete profile clears weak <14% channel on high saturation');
}

// 5. Пользовательские ползунки баланса R/G/B (50..100%) корректно масштабируют выход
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

console.log('✓ LED hardware calibration tests passed (Grisard RGB, 2835, RAW, PWM floor, warp)');
