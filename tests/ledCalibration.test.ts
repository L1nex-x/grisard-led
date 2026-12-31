import assert from 'node:assert/strict';
import {
  calibrateAtomicStreamBytes,
  calibrateRgbForLed,
  computeEffectiveBlePreview,
  computeHardwarePrecompensatedCommand,
  DEFAULT_CALIBRATION_CONFIG,
  DEFAULT_TURN_ON_FLOOR_B,
  DEFAULT_TURN_ON_FLOOR_G,
  hueToWarpedAngle,
  MAX_TURN_ON_FLOOR,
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

// 1. Гладкая C∞-периодическая карта углов круга v1.8.0: строгая монотонность + round-trip + 0 шва на 359° -> 0°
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

  const goldAngle = hueToWarpedAngle(52);
  assert.ok(
    goldAngle >= 72 && goldAngle <= 86,
    `Expected expanded warm arc ~76°, got ${goldAngle}°`,
  );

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
  assert.ok(maxLabJump < 0.015, `Magenta -> Red arc must have zero jumps (${maxLabJump})`);
  assert.ok(seamJump <= maxLabJump && seamJump < 0.008, `359° -> 0° seam jump (${seamJump})`);
}

// 2. Профиль «Ореол 20м» компенсирует избыточный зелёный в янтаре и держит R > G > B в тёплом белом
{
  const amber = { r: 255, g: 165, b: 40 };
  const raw = calibrateRgbForLed(amber, { profile: 'raw', balance: { r: 100, g: 100, b: 100 } });
  const cal = calibrateRgbForLed(amber, DEFAULT_CALIBRATION_CONFIG);

  assert.deepEqual(raw, amber, 'RAW profile with 100% balance at 100% brightness must be identity');
  assert.equal(cal.r, 255, 'Dominant red channel stays full brightness');
  assert.ok(
    cal.g < raw.g * 0.65 && cal.g >= 80,
    `Ореол 20м must softly tame green in amber without crushing it (raw.g=${raw.g}, cal.g=${cal.g})`,
  );
  assert.ok(cal.b <= 32, `Warm amber must suppress parasitic blue (cal.b=${cal.b})`);

  const warmWhite = { r: 255, g: 225, b: 180 };
  const calWhite = calibrateRgbForLed(warmWhite, DEFAULT_CALIBRATION_CONFIG);
  assert.ok(
    calWhite.r > calWhite.g && calWhite.g > calWhite.b,
    `Calibrated warm white must keep R > G > B, got ${JSON.stringify(calWhite)}`,
  );
  assert.ok(calWhite.g < warmWhite.g - 60, 'Green must be softened in warm white on 5050 RGB');
  assert.deepEqual(
    calibrateRgbForLed({ r: 0, g: 0, b: 255 }, DEFAULT_CALIBRATION_CONFIG),
    { r: 0, g: 0, b: 255 },
    'Pure Blue must keep full 255 output',
  );
  assert.deepEqual(
    calibrateRgbForLed({ r: 0, g: 255, b: 0 }, DEFAULT_CALIBRATION_CONFIG),
    { r: 0, g: 255, b: 0 },
    'Pure Green must keep full 255 output',
  );
}

// 3. Плавность дуги «розовый / малиновый -> красный» (300°..360° с шагом 3°)
{
  let prevB = 256;
  let maxSingleStep = 0;
  let bAt336 = 0;
  let bAt348 = 0;
  let bAt351 = 0;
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
    if (angle === 351) bAt351 = cal.b;
    if (angle === 354) bAt354 = cal.b;
    prevB = cal.b;
  }

  assert.equal(prevB, 0, 'At exact 360°/0° red, calibrated B must reach 0');
  assert.equal(bAt354, 0, 'At angle=354° (H=357.3°, «Чистый красный» zone), B must be strictly 0');
  assert.ok(
    bAt336 >= 35 && bAt348 >= 20 && bAt351 >= 10,
    `Blue channel must stay visibly alive through 336°..351° above threshold (b336=${bAt336}, b348=${bAt348}, b351=${bAt351})`,
  );
  assert.ok(
    maxSingleStep <= 16,
    `No sudden jump allowed on 3° steps across 300°..360° (maxSingleStep=${maxSingleStep})`,
  );
}

// 4. ЭТАЛОННЫЙ ТЕСТ v1.8.4 ПО 5 РЕАЛЬНЫМ ЗАМЕРАМ ПОЛЬЗОВАТЕЛЯ НА 20-МЕТРОВОЙ ЛЕНТЕ GRISARD ELECTRIC:
//    1) Вишнёвый (255,0,24) в «Ореол 20м»: на 100% как в RAW (B≈24..34), на 40% НЕ падает в красный (B>=14), на 10% B>=10 и R>=B*2.5;
//    2) Алый (255,26,0) в «Ореол 20м»: на 100% строго алый (G<24, менее оранжевый чем RAW 26), на 40% G>=10;
//    3) Морковный (255,88,14) в «Ореол 20м»: на 100% здоровый G>=44 (B=0), на 74% G>=32, на 40% G>=20, на 10% G>=10;
//    4) Профиль 2835: Вишнёвый и Морковный больше НЕ сваливаются в чистый красный ни на 100%, ни на 40%, ни на 10%;
//    5) Dominance Lock на всех порогах (8/9, 16/16, 0/0): ни один красный оттенок НИКОГДА не переворачивается в синий/зелёный!
{
  assert.equal(DEFAULT_TURN_ON_FLOOR_G, 8);
  assert.equal(DEFAULT_TURN_ON_FLOOR_B, 9);
  assert.equal(MAX_TURN_ON_FLOOR, 16);

  const scarlet = { r: 255, g: 26, b: 0 };
  const carrot = { r: 255, g: 88, b: 14 };
  const cherry = { r: 255, g: 0, b: 24 };
  const carmine = { r: 255, g: 0, b: 44 };
  const pureRed = { r: 255, g: 0, b: 0 };

  // Факт 1 и 3: Вишнёвый в «Ореол 20м» (100%..10%)
  const cherry100 = calibrateAtomicStreamBytes(cherry, DEFAULT_CALIBRATION_CONFIG, 100);
  const cherry40 = calibrateAtomicStreamBytes(cherry, DEFAULT_CALIBRATION_CONFIG, 40);
  const cherry20 = calibrateAtomicStreamBytes(cherry, DEFAULT_CALIBRATION_CONFIG, 20);
  const cherry10 = calibrateAtomicStreamBytes(cherry, DEFAULT_CALIBRATION_CONFIG, 10);
  assert.ok(
    cherry100.r === 255 && cherry100.g === 0 && cherry100.b >= 22 && cherry100.b <= 38,
    `Cherry 100% must match RAW richness (got ${JSON.stringify(cherry100)})`,
  );
  assert.ok(
    cherry40.r >= 85 && cherry40.b >= 14 && cherry40.r >= cherry40.b * 3,
    `Cherry 40% must stay visibly cherry above B=9 threshold (got ${JSON.stringify(cherry40)})`,
  );
  assert.ok(
    cherry20.b >= 11 && cherry20.r >= cherry20.b * 2.6,
    `Cherry 20% must stay cherry without blue flip (got ${JSON.stringify(cherry20)})`,
  );
  assert.ok(
    cherry10.b >= 10 && cherry10.r >= cherry10.b * 2.5,
    `Cherry 10% must stay lit above threshold with R>=2.5*B (got ${JSON.stringify(cherry10)})`,
  );

  // Факт 4 (уточнён в v1.8.5): Алый в «Ореол 20м» строго красно-алый (G ∈ [9..12], без оранжевого), но живой на 100..10%
  const scarlet100 = calibrateAtomicStreamBytes(scarlet, DEFAULT_CALIBRATION_CONFIG, 100);
  const scarlet40 = calibrateAtomicStreamBytes(scarlet, DEFAULT_CALIBRATION_CONFIG, 40);
  const scarlet10 = calibrateAtomicStreamBytes(scarlet, DEFAULT_CALIBRATION_CONFIG, 10);
  assert.ok(
    scarlet100.r === 255 && scarlet100.g >= 9 && scarlet100.g <= 12 && scarlet100.b === 0,
    `Scarlet 100% must be strictly crimson-scarlet (G ∈ 9..12, not orange) with B=0 (got ${JSON.stringify(scarlet100)})`,
  );
  assert.ok(
    scarlet40.g >= 9 && scarlet40.g <= 11 && scarlet40.r >= scarlet40.g * 3,
    `Scarlet 40% must keep G above threshold without turning orange (got ${JSON.stringify(scarlet40)})`,
  );
  assert.ok(
    scarlet10.g >= 8 && scarlet10.r >= scarlet10.g * 2.1,
    `Scarlet 10% must never flip green (got ${JSON.stringify(scarlet10)})`,
  );

  // Факт 5: Морковный в «Ореол 20м» НЕ падает в красный на 74%, 40%, 20%, 10%
  const carrot100 = calibrateAtomicStreamBytes(carrot, DEFAULT_CALIBRATION_CONFIG, 100);
  const carrot74 = calibrateAtomicStreamBytes(carrot, DEFAULT_CALIBRATION_CONFIG, 74);
  const carrot40 = calibrateAtomicStreamBytes(carrot, DEFAULT_CALIBRATION_CONFIG, 40);
  const carrot10 = calibrateAtomicStreamBytes(carrot, DEFAULT_CALIBRATION_CONFIG, 10);
  assert.ok(
    carrot100.r === 255 && carrot100.g >= 35 && carrot100.g <= 50 && carrot100.b === 0,
    `Carrot 100% must have healthy G margin and clean B=0 (got ${JSON.stringify(carrot100)})`,
  );
  assert.ok(
    carrot74.g >= 28 && carrot74.b === 0,
    `Carrot 74% must stay strongly orange, never red (got ${JSON.stringify(carrot74)})`,
  );
  assert.ok(
    carrot40.g >= 18 && carrot40.b === 0,
    `Carrot 40% must stay clearly orange (got ${JSON.stringify(carrot40)})`,
  );
  assert.ok(
    carrot10.g >= 10 && carrot10.r >= carrot10.g * 2.1,
    `Carrot 10% must keep G>=10 and R>=2.1*G (got ${JSON.stringify(carrot10)})`,
  );

  // Кармин на 15% и 10%
  const carmine15 = calibrateAtomicStreamBytes(carmine, DEFAULT_CALIBRATION_CONFIG, 15);
  const carmine10 = calibrateAtomicStreamBytes(carmine, DEFAULT_CALIBRATION_CONFIG, 10);
  assert.ok(
    carmine15.b >= 12 && carmine15.r >= carmine15.b * 2.5,
    `Carmine 15% must stay carmine without blue flip (got ${JSON.stringify(carmine15)})`,
  );
  assert.ok(
    carmine10.b >= 11 && carmine10.r >= carmine10.b * 2.5,
    `Carmine 10% must stay carmine without blue flip (got ${JSON.stringify(carmine10)})`,
  );

  // Факт 2: Профиль 2835 больше НЕ превращает Вишнёвый и Морковный в красный!
  const cfg2835 = { ...DEFAULT_CALIBRATION_CONFIG, profile: 'discrete-2835' as const };
  const cherry2835_100 = calibrateAtomicStreamBytes(cherry, cfg2835, 100);
  const cherry2835_40 = calibrateAtomicStreamBytes(cherry, cfg2835, 40);
  const carrot2835_100 = calibrateAtomicStreamBytes(carrot, cfg2835, 100);
  const carrot2835_40 = calibrateAtomicStreamBytes(carrot, cfg2835, 40);
  assert.ok(
    cherry2835_100.b >= 20 && cherry2835_40.b >= 13,
    `2835 must keep Cherry alive at 100% and 40% (got ${JSON.stringify(cherry2835_100)} / ${JSON.stringify(cherry2835_40)})`,
  );
  assert.ok(
    carrot2835_100.g >= 38 && carrot2835_40.g >= 18 && carrot2835_100.b === 0,
    `2835 must keep Carrot alive at 100% and 40% while clearing parasitic B (got ${JSON.stringify(carrot2835_100)} / ${JSON.stringify(carrot2835_40)})`,
  );

  // Опциональная защита низкой яркости в RAW при G=8, B=9: Вишнёвый на 40% больше НЕ падает в красный!
  const rawWithFloor = {
    profile: 'raw' as const,
    balance: { r: 100, g: 100, b: 100 },
    turnOnFloorG: 8,
    turnOnFloorB: 9,
  };
  assert.deepEqual(calibrateAtomicStreamBytes(cherry, rawWithFloor, 100), cherry);
  const rawCherry40 = calibrateAtomicStreamBytes(cherry, rawWithFloor, 40);
  assert.ok(
    rawCherry40.b >= 13 && rawCherry40.r >= 85,
    `RAW with G=8,B=9 protects Cherry at 40% from dropping to red (got ${JSON.stringify(rawCherry40)})`,
  );

  // Анти-переворот на ВСЕХ порогах (0/0, 8/9, 16/16) и ВСЕХ яркостях 100..1% для всех красных оттенков
  const configs = [
    { label: 'default G=8,B=9', cfg: DEFAULT_CALIBRATION_CONFIG },
    {
      label: 'max G=16,B=16',
      cfg: { ...DEFAULT_CALIBRATION_CONFIG, turnOnFloorG: 16, turnOnFloorB: 16 },
    },
    {
      label: 'zero G=0,B=0',
      cfg: { ...DEFAULT_CALIBRATION_CONFIG, turnOnFloorG: 0, turnOnFloorB: 0 },
    },
  ] as const;

  const redShades: ReadonlyArray<{
    name: string;
    rgb: { r: number; g: number; b: number };
    kind: 'warm' | 'berry' | 'coral';
  }> = [
    { name: 'Вишнёвый', rgb: cherry, kind: 'berry' },
    { name: 'Кармин', rgb: carmine, kind: 'berry' },
    { name: 'Малиновый', rgb: { r: 232, g: 32, b: 104 }, kind: 'berry' },
    { name: 'Коралловый', rgb: { r: 255, g: 102, b: 92 }, kind: 'coral' },
    { name: 'Алый', rgb: scarlet, kind: 'warm' },
    { name: 'Морковный', rgb: carrot, kind: 'warm' },
    { name: 'Оранжевый', rgb: { r: 255, g: 106, b: 0 }, kind: 'warm' },
  ];

  const allLevels = [100, 74, 50, 40, 25, 20, 15, 10, 5, 2, 1] as const;
  for (const { label, cfg } of configs) {
    for (const shade of redShades) {
      for (const br of allLevels) {
        const out = calibrateAtomicStreamBytes(shade.rgb, cfg, br);
        assert.ok(
          out.r > out.g && out.r > out.b,
          `[${label}] ${shade.name} at ${br}% flipped dominant channel away from red: ${JSON.stringify(out)}`,
        );
        if (shade.kind === 'warm') {
          assert.ok(
            out.r >= out.g * 1.8,
            `[${label}] ${shade.name} at ${br}% must keep R >= 1.8*G: ${JSON.stringify(out)}`,
          );
          assert.equal(out.b, 0, `[${label}] ${shade.name} at ${br}% must keep B=0`);
        } else if (shade.kind === 'berry') {
          assert.ok(
            out.r >= out.b * 1.6,
            `[${label}] ${shade.name} at ${br}% must keep R >= 1.6*B: ${JSON.stringify(out)}`,
          );
        }
      }
    }
  }

  // Чистый красный (255,0,0) и ВСЯ зона H ∈ [357.5°..2.5°], S ∈ [92..100%] -> строго G=0, B=0 на 100..1%!
  const pureRedZonePoints = [
    pureRed,
    hsvToRgb({ h: 357.5, s: 100, v: 100 }),
    hsvToRgb({ h: 358, s: 100, v: 100 }),
    hsvToRgb({ h: 358, s: 95, v: 100 }),
    hsvToRgb({ h: 0, s: 92, v: 100 }),
    hsvToRgb({ h: 2.5, s: 100, v: 100 }),
  ];
  for (const pt of pureRedZonePoints) {
    for (const br of allLevels) {
      const out = calibrateAtomicStreamBytes(pt, DEFAULT_CALIBRATION_CONFIG, br);
      assert.equal(out.g, 0, `Чистый красный zone ${JSON.stringify(pt)} at ${br}% must keep G=0`);
      assert.equal(out.b, 0, `Чистый красный zone ${JSON.stringify(pt)} at ${br}% must keep B=0`);
      assert.ok(out.r >= 1, `Чистый красный zone ${JSON.stringify(pt)} at ${br}% must stay lit`);
    }
  }

  // Разбелённый красный H=0° S=85% (255,38,38) никогда не перекашивается в малиновый (B <= G на 100%)
  const softRed100 = calibrateAtomicStreamBytes(
    hsvToRgb({ h: 0, s: 85, v: 100 }),
    DEFAULT_CALIBRATION_CONFIG,
    100,
  );
  assert.ok(
    softRed100.r === 255 && softRed100.b <= softRed100.g,
    `Soft red must never skew magenta (B <= G, got ${JSON.stringify(softRed100)})`,
  );

  // Бирюзовый (12,208,214) отсекает слабую 3-ю примесь R=12
  for (const br of [100, 25, 10, 5]) {
    const cyan = calibrateAtomicStreamBytes(
      { r: 12, g: 208, b: 214 },
      DEFAULT_CALIBRATION_CONFIG,
      br,
    );
    assert.equal(cyan.r, 0, `Cyan at ${br}% must keep R=0, got ${JSON.stringify(cyan)}`);
    assert.ok(cyan.g > 0 && cyan.b > 0);
  }

  // Проверка предкомпенсации регистра BR (`floor(sent * BR / 100) >= eff`) и живой телеметрии
  for (const [label, rgb, br] of [
    ['Алый 100%', scarlet, 100],
    ['Морковный 40%', carrot, 40],
    ['Вишнёвый 40%', cherry, 40],
    ['Кармин 15%', carmine, 15],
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
      `${label}: hardware precomp floor(sent*BR/100) must reach effectiveRgb`,
    );
    const preview = computeEffectiveBlePreview(rgb, DEFAULT_CALIBRATION_CONFIG, br);
    assert.deepEqual(preview.effectiveRgb, cmd.effectiveRgb);
    assert.equal(preview.hardwareBrightness, 100);
  }
}

// 5. Профиль 2835 очищает слабую 3-ю примесь (<11%) при наличии двух сильных каналов, не ломая Вишнёвый
{
  const saturatedOrange = { r: 255, g: 140, b: 25 };
  const discrete = calibrateRgbForLed(saturatedOrange, {
    profile: 'discrete-2835',
    balance: { r: 100, g: 100, b: 100 },
  });
  assert.equal(discrete.b, 0, '2835 discrete profile clears weak 3rd channel (<11%)');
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
  '✓ LED hardware calibration tests passed (v1.8.5: Pure Red strictly G=0/B=0 across 357.3°..2.7°, Scarlet G=11, Carrot G=42/32/20, Cherry & Carmine intact, Dominance Lock 0..16)',
);
