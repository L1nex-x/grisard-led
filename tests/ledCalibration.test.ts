import assert from 'node:assert/strict';
import {
  calibrateAtomicStreamBytes,
  calibrateRgbForLed,
  computeHardwarePrecompensatedCommand,
  DEFAULT_CALIBRATION_CONFIG,
  DEFAULT_TURN_ON_FLOOR_B,
  DEFAULT_TURN_ON_FLOOR_G,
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

// 3. КРИТИЧНЫЙ ТЕСТ v1.8.1: плавность дуги «розовый / малиновый -> красный» (300°..360° с шагом 3°)
//    Без преждевременного падения B в 0 на 335°..355° и без обрыва 17 -> 0 на границе 360°/0°!
{
  let prevB = 256;
  let maxSingleStep = 0;
  let bAt336 = 0;
  let bAt348 = 0;
  let bAt354 = 0;

  for (let angle = 300; angle <= 360; angle += 3) {
    const hue = warpedAngleToHue(angle === 360 ? 0 : angle);
    const rgb = hsvToRgb({ h: hue, s: 100, v: 100 });
    const cal = calibrateRgbForLed(rgb, DEFAULT_CALIBRATION_CONFIG);

    assert.equal(cal.r, 255, `Red must stay 255 across magenta->red arc at angle=${angle}`);
    assert.ok(
      cal.b <= prevB,
      `Calibrated B must decrease monotonically from 300° to 360° (angle=${angle}: ${prevB} -> ${cal.b})`,
    );
    if (prevB <= 255) {
      const step = prevB - cal.b;
      if (step > maxSingleStep) maxSingleStep = step;
    }
    if (angle === 336) bAt336 = cal.b;
    if (angle === 348) bAt348 = cal.b;
    if (angle === 354) bAt354 = cal.b;
    prevB = cal.b;
  }

  assert.equal(prevB, 0, 'At exact 360°/0° red, calibrated B must reach 0');
  assert.ok(
    bAt336 >= 20 && bAt348 >= 8 && bAt354 >= 3,
    `Blue channel must stay visibly alive through 336°..354° without dead red zone (b336=${bAt336}, b348=${bAt348}, b354=${bAt354})`,
  );
  assert.ok(
    maxSingleStep <= 24,
    `No sudden jump allowed on 3° steps across 300°..360° (maxSingleStep=${maxSingleStep})`,
  );

  // Проверка плавности по HSV напрямую: H = 335°, 345°, 350°, 355° не падают в 0!
  for (const h of [335, 345, 350, 355]) {
    const cal = calibrateRgbForLed(hsvToRgb({ h, s: 100, v: 100 }), DEFAULT_CALIBRATION_CONFIG);
    assert.ok(
      cal.b >= 10,
      `HSV H=${h}° must retain strong calibrated B >= 10 (got ${JSON.stringify(cal)})`,
    );
  }
}

// 4. КРИТИЧНЫЙ ТЕСТ v1.8.2: физическая модель Deadzone-Offset на реальных точках свала 20-метровой ленты
//    — Вишнёвый (255,0,24) на 49%, 35%, 20%, 10%, 5%, 2% -> B >= turnOnFloorB (13), G === 0
//    — Морковный (255,88,14) на 33%, 25%, 15%, 10%, 5%, 2% -> G >= turnOnFloorG (12)
//    — Кармин (255,0,44) на 7%, 5%, 3%, 1% -> B >= turnOnFloorB (13), G === 0
//    — Чистый красный (255,0,0) на 100%, 49%, 33%, 10%, 5%, 2%, 1% -> строго G === 0 и B === 0!
{
  const cherry = { r: 255, g: 0, b: 24 };
  for (const br of [49, 35, 20, 10, 5, 2]) {
    const out = calibrateAtomicStreamBytes(cherry, DEFAULT_CALIBRATION_CONFIG, br);
    assert.ok(
      out.b >= DEFAULT_TURN_ON_FLOOR_B,
      `Вишнёвый at ${br}% collapsed B below turnOnFloorB (${DEFAULT_TURN_ON_FLOOR_B}): got ${JSON.stringify(out)}`,
    );
    assert.equal(out.g, 0, `Вишнёвый at ${br}% must keep G=0, got ${JSON.stringify(out)}`);
    assert.ok(
      out.r >= 10,
      `Вишнёвый at ${br}% must preserve red dominance, got ${JSON.stringify(out)}`,
    );
  }

  const carrot = { r: 255, g: 88, b: 14 };
  for (const br of [33, 25, 15, 10, 5, 2]) {
    const out = calibrateAtomicStreamBytes(carrot, DEFAULT_CALIBRATION_CONFIG, br);
    assert.ok(
      out.g >= DEFAULT_TURN_ON_FLOOR_G,
      `Морковный at ${br}% collapsed G below turnOnFloorG (${DEFAULT_TURN_ON_FLOOR_G}): got ${JSON.stringify(out)}`,
    );
    assert.equal(
      out.b,
      0,
      `Морковный at ${br}% must reject weak parasitic 3rd channel B consistently across 1..100%: got ${JSON.stringify(out)}`,
    );
  }

  const carmine = { r: 255, g: 0, b: 44 };
  for (const br of [7, 5, 3, 1]) {
    const out = calibrateAtomicStreamBytes(carmine, DEFAULT_CALIBRATION_CONFIG, br);
    assert.ok(
      out.b >= DEFAULT_TURN_ON_FLOOR_B,
      `Кармин at ${br}% collapsed B below turnOnFloorB (${DEFAULT_TURN_ON_FLOOR_B}): got ${JSON.stringify(out)}`,
    );
    assert.equal(out.g, 0, `Кармин at ${br}% must keep G=0, got ${JSON.stringify(out)}`);
  }

  const pureRed = { r: 255, g: 0, b: 0 };
  for (const br of [100, 49, 33, 10, 5, 2, 1]) {
    const out = calibrateAtomicStreamBytes(pureRed, DEFAULT_CALIBRATION_CONFIG, br);
    assert.equal(
      out.g,
      0,
      `Чистый красный at ${br}% must keep G === 0, got ${JSON.stringify(out)}`,
    );
    assert.equal(
      out.b,
      0,
      `Чистый красный at ${br}% must keep B === 0, got ${JSON.stringify(out)}`,
    );
    assert.ok(out.r >= 1, `Чистый красный at ${br}% must remain lit (R >= 1)`);
  }

  // Плавность без скачков при спуске яркости 49% -> 1% на всех сложных цветах
  const testLevels = [27, 20, 10, 5, 1] as const;
  const cases: ReadonlyArray<{
    name: string;
    rgb: { r: number; g: number; b: number };
    expectGMin?: number;
    expectBMin?: number;
    expectRZero?: boolean;
  }> = [
    {
      name: 'Розовый',
      rgb: { r: 255, g: 51, b: 136 },
      expectGMin: DEFAULT_TURN_ON_FLOOR_G,
      expectBMin: DEFAULT_TURN_ON_FLOOR_B,
    },
    {
      name: 'Малиновый',
      rgb: { r: 232, g: 32, b: 104 },
      expectGMin: DEFAULT_TURN_ON_FLOOR_G,
      expectBMin: DEFAULT_TURN_ON_FLOOR_B,
    },
    { name: 'Оранжевый', rgb: { r: 255, g: 107, b: 26 }, expectGMin: DEFAULT_TURN_ON_FLOOR_G },
    { name: 'Жёлтый', rgb: { r: 255, g: 224, b: 32 }, expectGMin: DEFAULT_TURN_ON_FLOOR_G },
    {
      name: 'Фиолетовый',
      rgb: { r: 147, g: 71, b: 255 },
      expectGMin: DEFAULT_TURN_ON_FLOOR_G,
      expectBMin: DEFAULT_TURN_ON_FLOOR_B,
    },
    {
      name: 'Бирюзовый',
      rgb: { r: 12, g: 208, b: 214 },
      expectGMin: DEFAULT_TURN_ON_FLOOR_G,
      expectBMin: DEFAULT_TURN_ON_FLOOR_B,
      expectRZero: true,
    },
    {
      name: 'Тёплый белый',
      rgb: { r: 255, g: 225, b: 179 },
      expectGMin: DEFAULT_TURN_ON_FLOOR_G,
      expectBMin: DEFAULT_TURN_ON_FLOOR_B,
    },
  ];

  for (const br of testLevels) {
    for (const tc of cases) {
      const out = calibrateAtomicStreamBytes(tc.rgb, DEFAULT_CALIBRATION_CONFIG, br);
      if (tc.expectGMin !== undefined) {
        assert.ok(
          out.g >= tc.expectGMin,
          `${tc.name} at ${br}% collapsed green channel below 20m LED threshold: got ${JSON.stringify(out)}`,
        );
      }
      if (tc.expectBMin !== undefined) {
        assert.ok(
          out.b >= tc.expectBMin,
          `${tc.name} at ${br}% collapsed blue channel below 20m LED threshold: got ${JSON.stringify(out)}`,
        );
      }
      if (tc.expectRZero) {
        assert.equal(out.r, 0, `${tc.name} at ${br}% must keep R=0, got ${JSON.stringify(out)}`);
      }
      assert.ok(
        Math.max(out.r, out.g, out.b) <= 110,
        `${tc.name} at ${br}% should stay genuinely dim (<=110), got ${JSON.stringify(out)}`,
      );
    }
  }

  // Пользовательские пороги зажигания (например, повышенные 18/20 для длинной просевшей ленты)
  const boostedCfg = { ...DEFAULT_CALIBRATION_CONFIG, turnOnFloorG: 18, turnOnFloorB: 20 };
  const boostedCarrot = calibrateAtomicStreamBytes(carrot, boostedCfg, 10);
  const boostedCherry = calibrateAtomicStreamBytes(cherry, boostedCfg, 10);
  assert.ok(
    boostedCarrot.g >= 18,
    `Custom turnOnFloorG=18 must be respected: ${JSON.stringify(boostedCarrot)}`,
  );
  assert.ok(
    boostedCherry.b >= 20,
    `Custom turnOnFloorB=20 must be respected: ${JSON.stringify(boostedCherry)}`,
  );

  // Проверка предкомпенсации для аппаратного регистра BR (`floor(sent * BR / 100) >= eff`)
  for (const [label, rgb, br] of [
    ['Вишнёвый 49%', cherry, 49],
    ['Вишнёвый 10%', cherry, 10],
    ['Морковный 33%', carrot, 33],
    ['Морковный 10%', carrot, 10],
    ['Кармин 7%', carmine, 7],
    ['Кармин 2%', carmine, 2],
    ['Чистый красный 10%', pureRed, 10],
  ] as const) {
    const cmd = computeHardwarePrecompensatedCommand(rgb, DEFAULT_CALIBRATION_CONFIG, br);
    const actualR = Math.floor((cmd.sentRgb.r * cmd.hardwareBrightness) / 100);
    const actualG = Math.floor((cmd.sentRgb.g * cmd.hardwareBrightness) / 100);
    const actualB = Math.floor((cmd.sentRgb.b * cmd.hardwareBrightness) / 100);
    assert.ok(
      actualR >= cmd.effectiveRgb.r &&
        actualG >= cmd.effectiveRgb.g &&
        actualB >= cmd.effectiveRgb.b,
      `${label}: hardware precomp floor(sent*BR/100) must reach effectiveRgb (sent=${JSON.stringify(cmd.sentRgb)} BR=${cmd.hardwareBrightness} -> actual=[${actualR},${actualG},${actualB}] vs eff=${JSON.stringify(cmd.effectiveRgb)})`,
    );
    if (label.startsWith('Чистый красный')) {
      assert.equal(cmd.sentRgb.g, 0);
      assert.equal(cmd.sentRgb.b, 0);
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
  '✓ LED hardware calibration tests passed (v1.8.2: Deadzone-Offset Cherry/Carrot/Carmine 49..1%, Pure Red G=0/B=0, hardware BR precomp, 300°->360°)',
);
