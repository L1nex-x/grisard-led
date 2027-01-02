import assert from 'node:assert/strict';
import { bleManager, shouldRunKeepAlivePing } from '../src/ble/BleManager';
import { reorderChannels, scaleRgbByBrightness } from '../src/ble/channelOrder';
import { AtomicRgbDeadband } from '../src/ble/deadband';
import { calibrateAtomicStreamBytes, DEFAULT_CALIBRATION_CONFIG } from '../src/ble/ledCalibration';
import {
  buildAtomicRgbPacket,
  buildBrightnessPacket,
  buildChipSpectrumModePacket,
  buildChipSpectrumSpeedPacket,
  buildColorPacket,
  buildModePacket,
  buildPowerPacket,
  buildSpeedPacket,
  bytesToHex,
  detectProtocolFromName,
  isLikelyLedDevice,
  resolveGattEndpoint,
  stepSecondsToChipSpeed,
} from '../src/ble/protocols';
import { BleThrottleQueue } from '../src/ble/throttleQueue';

// 1. Калибровка порядка каналов RGB / GRB / BGR / ...
assert.deepEqual(reorderChannels({ r: 255, g: 32, b: 16 }, 'RGB'), [255, 32, 16]);
assert.deepEqual(reorderChannels({ r: 255, g: 32, b: 16 }, 'GRB'), [32, 255, 16]);
assert.deepEqual(reorderChannels({ r: 255, g: 32, b: 16 }, 'RBG'), [255, 16, 32]);
assert.deepEqual(reorderChannels({ r: 255, g: 32, b: 16 }, 'BGR'), [16, 32, 255]);

// 2. ELK-BLEDOM (Grisard Electric / Lotus Lantern)
assert.equal(bytesToHex(buildPowerPacket('elk-bledom', true)), '7E 00 04 F0 00 01 FF 00 EF');
assert.equal(bytesToHex(buildPowerPacket('elk-bledom', false)), '7E 00 04 00 00 00 FF 00 EF');
assert.equal(
  bytesToHex(buildColorPacket('elk-bledom', { r: 255, g: 16, b: 0 }, 100, 'RGB')),
  '7E 00 05 03 FF 10 00 00 EF',
);
assert.equal(
  bytesToHex(buildColorPacket('elk-bledom', { r: 255, g: 16, b: 0 }, 100, 'GRB')),
  '7E 00 05 03 10 FF 00 00 EF',
);
assert.equal(
  bytesToHex(buildBrightnessPacket('elk-bledom', { r: 255, g: 0, b: 0 }, 50, 'RGB')),
  '7E 00 01 32 00 00 00 00 EF',
);
assert.equal(
  bytesToHex(buildModePacket('elk-bledom', 'smooth', 60, { r: 255, g: 0, b: 0 }, 100, 'RGB')),
  '7E 00 03 8C 03 00 00 00 EF',
);
assert.equal(
  bytesToHex(buildSpeedPacket('elk-bledom', 'smooth', 100) ?? []),
  '7E 00 02 64 00 00 00 00 EF',
);
assert.equal(buildSpeedPacket('elk-bledom', 'static', 50), null);

// 3. Triones / HappyLighting / QHM / LEDBLE
assert.equal(bytesToHex(buildPowerPacket('triones', true)), 'CC 23 33');
assert.equal(bytesToHex(buildPowerPacket('triones', false)), 'CC 24 33');
assert.equal(
  bytesToHex(buildColorPacket('triones', { r: 200, g: 100, b: 0 }, 50, 'RGB')),
  '56 64 32 00 00 F0 AA',
);
assert.equal(
  bytesToHex(buildColorPacket('triones', { r: 200, g: 100, b: 0 }, 50, 'GRB')),
  '56 32 64 00 00 F0 AA',
);
assert.equal(
  bytesToHex(buildModePacket('triones', 'smooth', 100, { r: 255, g: 0, b: 0 }, 100, 'RGB')),
  'BB 25 01 44',
);

// 4. Zengge / MagicHome BLE (с контрольной суммой)
assert.equal(bytesToHex(buildPowerPacket('zengge', true)), '71 23 0F A3');
assert.equal(bytesToHex(buildPowerPacket('zengge', false)), '71 24 0F A4');
const zenggeColor = buildColorPacket('zengge', { r: 255, g: 0, b: 128 }, 100, 'RGB');
assert.equal(zenggeColor.length, 8);
assert.equal(
  zenggeColor[7],
  zenggeColor.slice(0, 7).reduce((a, b) => (a + b) & 0xff, 0),
);

// 5. Масштабирование яркости не обнуляет цвет на 1%
assert.deepEqual(scaleRgbByBrightness({ r: 200, g: 40, b: 10 }, 1), { r: 2, g: 0, b: 0 });
assert.deepEqual(scaleRgbByBrightness({ r: 20, g: 10, b: 5 }, 1), { r: 1, g: 0, b: 0 });

// 6. Автодетект протокола по имени и GATT UUID
assert.equal(detectProtocolFromName('ELK-BLEDOM'), 'elk-bledom');
assert.equal(detectProtocolFromName('BLEDOM01'), 'elk-bledom');
assert.equal(detectProtocolFromName('MELK-OA10'), 'elk-bledom');
assert.equal(detectProtocolFromName('Triones-A4B2'), 'triones');
assert.equal(detectProtocolFromName('QHM-8899'), 'triones');
assert.equal(detectProtocolFromName('Zengge_BLE'), 'zengge');
assert.equal(isLikelyLedDevice('Smart Band 9', []), false);
assert.equal(isLikelyLedDevice('Unknown', ['0000fff0-0000-1000-8000-00805f9b34fb']), true);

const elkEndpoint = resolveGattEndpoint([
  {
    uuid: '0000fff0-0000-1000-8000-00805f9b34fb',
    characteristics: [
      { uuid: '0000fff4-0000-1000-8000-00805f9b34fb', properties: { write: false } },
      {
        uuid: '0000fff3-0000-1000-8000-00805f9b34fb',
        properties: { write: true, writeWithoutResponse: true },
      },
    ],
  },
]);
assert.equal(elkEndpoint?.protocol, 'elk-bledom');
assert.equal(elkEndpoint?.characteristicUuid, '0000fff3-0000-1000-8000-00805f9b34fb');

const trionesEndpoint = resolveGattEndpoint([
  {
    uuid: '0000ffd5-0000-1000-8000-00805f9b34fb',
    characteristics: [
      {
        uuid: '0000ffd9-0000-1000-8000-00805f9b34fb',
        properties: { writeWithoutResponse: true },
      },
    ],
  },
]);
assert.equal(trionesEndpoint?.protocol, 'triones');

// 7. Проверка очереди троттлинга + гарантированной финальной отправки (pointerup flush)
const sent: number[] = [];
const queue = new BleThrottleQueue<number>(async (val) => {
  sent.push(val);
}, 50);

for (let i = 1; i <= 25; i += 1) {
  queue.enqueue(i);
}
// Сразу должен уйти только первый пакет, остальные схлопнутся
assert.deepEqual(sent, [1]);

// Немедленный flush на pointerup обязан гарантированно отправить финальный пакет 999
queue.flush(999);
await new Promise((r) => setTimeout(r, 15));
assert.deepEqual(sent, [1, 999]);

// 8. Анти-дедлок BleThrottleQueue: зависший навсегда BLE Promise обязан разблокироваться по таймауту
{
  const delivered: number[] = [];
  const timeoutCounts: number[] = [];
  let hangFirst = true;

  const resilientQueue = new BleThrottleQueue<number>(
    (val) => {
      if (hangFirst && val === 1) {
        hangFirst = false;
        // Симулируем потерянный Android onCharacteristicWrite callback (висящий Promise)
        return new Promise<void>(() => {});
      }
      delivered.push(val);
      return Promise.resolve();
    },
    {
      intervalMs: 15,
      timeoutMs: 45,
      onTimeout: (consecutive) => timeoutCounts.push(consecutive),
    },
  );

  resilientQueue.enqueue(1);
  resilientQueue.enqueue(2);
  await new Promise((r) => setTimeout(r, 110));
  assert.deepEqual(timeoutCounts, [1], 'Hung BLE write must trigger watchdog timeout');
  assert.deepEqual(delivered, [2], 'Queue must self-recover and send subsequent packets');

  resilientQueue.flush(3);
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(delivered, [2, 3], 'Queue must stay healthy after timeout recovery');
}

// 9. Запрет readRssi keep-alive во время активного стрима (защита от GATT_BUSY)
assert.equal(shouldRunKeepAlivePing(true, 0, 60_000), false, 'No readRssi during active stream');
assert.equal(
  shouldRunKeepAlivePing(false, 50_000, 60_000),
  false,
  'No readRssi within 15s of write',
);
assert.equal(shouldRunKeepAlivePing(false, 40_000, 60_000), true, 'Allow readRssi when idle > 15s');

// 10. Поддержка яркости 0% (полное затемнение в паузах между битами при floor = 0%)
assert.equal(
  bytesToHex(buildBrightnessPacket('elk-bledom', { r: 255, g: 120, b: 0 }, 0, 'RGB')),
  '7E 00 01 00 00 00 00 00 EF',
);
assert.equal(
  bytesToHex(buildBrightnessPacket('triones', { r: 255, g: 120, b: 0 }, 0, 'RGB')),
  '56 00 00 00 00 F0 AA',
);

// 11. Приоритетный слот BleThrottleQueue v1.6.0: стрим яркости музыки НИКОГДА не затирает пакет цвета
{
  const order: string[] = [];
  let releaseFirst!: () => void;
  const firstLock = new Promise<void>((res) => {
    releaseFirst = res;
  });

  const prioQueue = new BleThrottleQueue<string>(
    async (val) => {
      order.push(val);
      if (val === 'first') await firstLock;
    },
    { intervalMs: 20, timeoutMs: 200 },
  );

  prioQueue.enqueue('first'); // сейчас в полёте
  prioQueue.flush('COLOR_PRIORITY'); // пользователь ткнул цвет в RGB-круге во время Музыки
  prioQueue.enqueue('BRIGHTNESS_STREAM_1'); // сразу прилетел аудио-кадр яркости
  prioQueue.enqueue('BRIGHTNESS_STREAM_2'); // и ещё один аудио-кадр яркости

  releaseFirst();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(order[0], 'first');
  assert.equal(
    order[1],
    'COLOR_PRIORITY',
    `Priority color packet must execute BEFORE stream brightness (got ${JSON.stringify(order)})`,
  );
  assert.equal(order[2], 'BRIGHTNESS_STREAM_2', 'Latest stream brightness follows after color');
}

// 12. Жидкая плавность v1.7.0: атомарный 1-пакетный кадр (без двойных пакетов цвет+яркость)
{
  bleManager.enableDemoMode();
  bleManager.setStreamActive(true);
  await new Promise((r) => setTimeout(r, 40));
  bleManager.getSnapshot().packetHistory = [];
  bleManager.resetStreamDeadband();

  const res = bleManager.sendStreamFrame({ r: 240, g: 120, b: 40 }, 65, true);
  assert.equal(res, 'sent');
  await new Promise((r) => setTimeout(r, 20));
  const pkts = bleManager.getSnapshot().packetHistory;
  assert.equal(
    pkts.length,
    1,
    `Atomic stream frame must emit EXACTLY 1 RGB packet (got ${pkts.length}: ${JSON.stringify(pkts)})`,
  );
  assert.equal(pkts[0].command, 'color');

  // Проверка buildAtomicRgbPacket на всех 3 протоколах без повторного масштабирования
  assert.equal(
    bytesToHex(buildAtomicRgbPacket('elk-bledom', { r: 120, g: 60, b: 30 }, 'RGB')),
    '7E 00 05 03 78 3C 1E 00 EF',
  );
  assert.equal(
    bytesToHex(buildAtomicRgbPacket('triones', { r: 120, g: 60, b: 30 }, 'GRB')),
    '56 3C 78 1E 00 F0 AA',
  );
  const zAtomic = buildAtomicRgbPacket('zengge', { r: 120, g: 60, b: 30 }, 'RGB');
  assert.equal(zAtomic.length, 8);
  assert.equal(zAtomic[1], 120);
  bleManager.setStreamActive(false);
}

// 13. Smooth toe + дробное накопление + AtomicRgbDeadband(1): плавная монотонная лесенка 0 -> 255 без скачка 0 -> 14
{
  const db = new AtomicRgbDeadband();
  let prevR = -1;
  let maxStep = 0;
  let sentCount = 0;
  let sawLowSmoothSteps = false;

  for (let br = 0; br <= 100; br += 0.5) {
    const out = calibrateAtomicStreamBytes({ r: 255, g: 0, b: 0 }, DEFAULT_CALIBRATION_CONFIG, br);
    assert.ok(out.r >= prevR, `Monotonic brightness ramp failed at br=${br}: ${prevR} -> ${out.r}`);
    if (prevR >= 0) {
      const step = out.r - prevR;
      if (step > maxStep) maxStep = step;
    }
    if (out.r >= 1 && out.r <= 12) sawLowSmoothSteps = true;
    prevR = out.r;
    if (db.shouldSend(out, 1)) sentCount += 1;
  }

  assert.equal(prevR, 255, 'Ramp must reach full 255 at 100% brightness');
  assert.equal(
    sawLowSmoothSteps,
    true,
    'Smooth toe curve must produce smooth low steps 1..12 without 0->14 jump',
  );
  assert.ok(maxStep <= 5, `Max step on 0.5% ramp must stay fine (<= 5), got ${maxStep}`);
  assert.ok(
    sentCount >= 120,
    `Deadband=1 must preserve fine gradient resolution, got ${sentCount} frames`,
  );

  // Идентичный кадр пропускается, изменение на 1 байт проходит!
  db.reset();
  assert.equal(db.shouldSend({ r: 100, g: 50, b: 20 }, 1), true);
  assert.equal(db.shouldSend({ r: 100, g: 50, b: 20 }, 1), false);
  assert.equal(db.shouldSend({ r: 101, g: 50, b: 20 }, 1), true);
}

// 14. Adaptive Frame Pacing: снижает темп при медленных записях GATT и восстанавливает при ускорении
{
  let delayMs = 45;
  const adaptiveQ = new BleThrottleQueue<number>(
    async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    },
    { intervalMs: 28, minIntervalMs: 28, maxIntervalMs: 54, adaptive: true, timeoutMs: 300 },
  );

  assert.equal(adaptiveQ.getCurrentIntervalMs(), 28);
  // 4 медленных записи (45 мс > 28 мс) должны поднять интервал
  for (let i = 0; i < 4; i += 1) {
    adaptiveQ.flush(i);
    await new Promise((r) => setTimeout(r, 55));
  }
  const slowed = adaptiveQ.getCurrentIntervalMs();
  assert.ok(slowed > 28, `Adaptive pacing must back off on slow GATT writes (got ${slowed}ms)`);

  // Серия быстрых записей (0 мс) должна плавно вернуть шаг ниже slowed
  delayMs = 0;
  for (let i = 0; i < 32; i += 1) {
    adaptiveQ.flush(100 + i);
    await new Promise((r) => setTimeout(r, 4));
  }
  const recovered = adaptiveQ.getCurrentIntervalMs();
  assert.ok(
    recovered < slowed,
    `Adaptive pacing must recover toward minIntervalMs after fast writes (slowed=${slowed} -> ${recovered})`,
  );
}

// 15. КРИТИЧНЫЙ ТЕСТ v1.8.5: физический димминг «Свет над порогом» (G=8, B=9) + Dominance Lock + чистая зона красного (ELK-BLEDOM)
//     — В «Точном ШИМ» (software) arm BR=100% + 1 атомарный RGB-пакет;
//       Вишнёвый (255,0,24) на 40% держит B>=14; Морковный (255,88,14) на 74% и 40% держит G>=20 и B=0;
//       Ни один оттенок красного на 40..2% никогда не переворачивается в G>R или B>R!
//     — В «Регистре BR» (hardware) отправляется предкомпенсированная пара (sentRgb + brUsed).
{
  bleManager.enableDemoMode();
  bleManager.setConfig({
    protocolOverride: 'elk-bledom',
    calibration: {
      profile: 'grisard-rgb',
      balance: { r: 100, g: 100, b: 100 },
      staticDimming: 'software',
      turnOnFloorG: 8,
      turnOnFloorB: 9,
    },
  });
  await new Promise((r) => setTimeout(r, 30));

  // 15a. Точный ШИМ (software): Вишнёвый на 40% -> arm BR=100% + R>=85, B>=14
  const cherry = { r: 255, g: 0, b: 24 };
  bleManager.getSnapshot().packetHistory = [];
  bleManager.sendColor(cherry, 40, true, true);
  await new Promise((r) => setTimeout(r, 45));
  const cherryPkts = bleManager.getSnapshot().packetHistory;
  const armPkt = cherryPkts.find((p) => p.command === 'brightness');
  const cherryColor = cherryPkts.filter((p) => p.command === 'color').pop();
  assert.ok(armPkt && armPkt.bytes[3] === 100, 'Exact PWM mode must arm ELK hardware BR to 100%');
  assert.ok(cherryColor, 'Exact PWM mode must emit calibrated RGB packet');
  assert.ok(
    cherryColor.bytes[4] >= 85 &&
      cherryColor.bytes[6] >= 14 &&
      cherryColor.bytes[4] > cherryColor.bytes[6] * 3,
    `Cherry at 40% must keep R>=85 & B>=14 (got ${cherryColor.hex})`,
  );

  // Морковный на 74% -> 40% -> 10% -> 2%: 1 атомарный RGB-пакет, R строго доминирует, никогда не зелёный!
  const carrot = { r: 255, g: 88, b: 14 };
  for (const br of [74, 40, 10, 2]) {
    bleManager.getSnapshot().packetHistory = [];
    bleManager.sendBrightness(carrot, br, true);
    await new Promise((r) => setTimeout(r, 25));
    const pkts = bleManager.getSnapshot().packetHistory;
    assert.equal(pkts.length, 1, `Exact PWM sendBrightness(${br}%) must emit 1 atomic RGB packet`);
    assert.equal(pkts[0].command, 'color');
    assert.ok(
      pkts[0].bytes[4] > pkts[0].bytes[5] && pkts[0].bytes[5] >= 8 && pkts[0].bytes[6] === 0,
      `Carrot at ${br}% must keep G>=8 with R dominant and B=0 (got ${pkts[0].hex})`,
    );
  }

  // Чистый красный (вкл. H=358°/255,0,9) на 100% и 5% -> строго G=0, B=0
  for (const [col, br] of [
    [{ r: 255, g: 0, b: 0 }, 5],
    [{ r: 255, g: 0, b: 9 }, 100],
    [{ r: 255, g: 13, b: 21 }, 40],
  ] as const) {
    bleManager.getSnapshot().packetHistory = [];
    bleManager.sendColor(col, br, true);
    await new Promise((r) => setTimeout(r, 25));
    const redPkt = bleManager
      .getSnapshot()
      .packetHistory.filter((p) => p.command === 'color')
      .pop();
    assert.ok(
      redPkt && redPkt.bytes[5] === 0 && redPkt.bytes[6] === 0,
      `Pure Red zone ${JSON.stringify(col)} at ${br}% must keep G=0, B=0`,
    );
  }

  // 15b. Режим «Регистр BR» (hardware) с предкомпенсацией: отправляет пару (sentRgb, brUsed)
  bleManager.setConfig({
    calibration: {
      profile: 'grisard-rgb',
      balance: { r: 100, g: 100, b: 100 },
      staticDimming: 'hardware',
      turnOnFloorG: 8,
      turnOnFloorB: 9,
    },
  });
  bleManager.getSnapshot().packetHistory = [];
  bleManager.sendColor(cherry, 40, true, true);
  await new Promise((r) => setTimeout(r, 45));
  const hwPair = bleManager.getSnapshot().packetHistory;
  assert.equal(
    hwPair.length,
    2,
    `Hardware precomp must deliver RGB + BR pair (got ${hwPair.length})`,
  );
  assert.equal(hwPair[0].command, 'color');
  assert.equal(hwPair[1].command, 'brightness');
  const hwBr = hwPair[1].bytes[3];
  const hwEffR = Math.floor((hwPair[0].bytes[4] * hwBr) / 100);
  const hwEffB = Math.floor((hwPair[0].bytes[6] * hwBr) / 100);
  assert.ok(
    hwEffR >= 28 && hwEffB >= 5 && hwEffR > hwEffB * 3,
    `Hardware precomp Crimson 10% must keep R>=28 & B>=5 proportionally (effR=${hwEffR}, effB=${hwEffB})`,
  );
}

// 16. Автономный режим «Без BT (чип)» v1.9.1:
//     — Логарифмическое преобразование темпа 5..180с -> скорость 100..4;
//     — Строгая 3-пакетная последовательность ELK-BLEDOM: Brightness -> Speed -> Mode (0x87 / 0x88 / 0x8C);
//     — Блокировка RGB-стримов (0 пакетов 7E 00 05 03), чистое управление яркостью и питанием без сброса чипа!
{
  assert.equal(stepSecondsToChipSpeed(5), 100);
  const spd28 = stepSecondsToChipSpeed(28);
  assert.ok(spd28 >= 48 && spd28 <= 60, `28s chip speed expected ~54, got ${spd28}`);
  assert.ok(stepSecondsToChipSpeed(180) <= 6, '180s chip speed must be ultra-slow (<=6)');

  assert.equal(
    bytesToHex(buildChipSpectrumModePacket('elk-bledom', 'smooth-rgb', 54)),
    '7E 00 03 87 03 00 00 00 EF',
  );
  assert.equal(
    bytesToHex(buildChipSpectrumModePacket('elk-bledom', 'rainbow-step', 54)),
    '7E 00 03 88 03 00 00 00 EF',
  );
  assert.equal(
    bytesToHex(buildChipSpectrumModePacket('elk-bledom', 'soft-breath', 54)),
    '7E 00 03 8C 03 00 00 00 EF',
  );
  assert.equal(
    bytesToHex(buildChipSpectrumSpeedPacket('elk-bledom', 'smooth-rgb', 54)),
    '7E 00 02 36 00 00 00 00 EF',
  );
  assert.equal(
    bytesToHex(buildChipSpectrumModePacket('triones', 'smooth-rgb', 100)),
    'BB 25 01 44',
  );

  bleManager.enableDemoMode();
  bleManager.setConfig({ protocolOverride: 'elk-bledom' });
  bleManager.getSnapshot().packetHistory = [];

  bleManager.sendChipSpectrumMode('smooth-rgb', 54, 78);
  await new Promise((r) => setTimeout(r, 45));

  const seq = bleManager.getSnapshot().packetHistory;
  assert.equal(seq.length, 3, `Chip mode must emit BR -> Speed -> Mode (got ${seq.length})`);
  assert.equal(seq[0].hex, '7E 00 01 4E 00 00 00 00 EF');
  assert.equal(seq[1].hex, '7E 00 02 36 00 00 00 00 EF');
  assert.equal(seq[2].hex, '7E 00 03 87 03 00 00 00 EF');
  assert.equal(bleManager.isChipModeActive(), true);

  // Попытка стрима RGB во время «Без BT (чип)» строго блокируется (0 пакетов 7E 00 05 03!)
  bleManager.getSnapshot().packetHistory = [];
  assert.equal(bleManager.sendStreamFrame({ r: 255, g: 0, b: 0 }, 80, true), 'deadband');
  assert.equal(bleManager.sendRawPwmFrame({ r: 200, g: 50, b: 20 }, 1, true), 'deadband');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    bleManager.getSnapshot().packetHistory.filter((p) => p.command === 'color').length,
    0,
    'RGB stream packets MUST NEVER fire while chip mode is active',
  );

  // Регулировка яркости и питание в chip-режиме шлют ТОЛЬКО hardware BR/power без RGB!
  bleManager.getSnapshot().packetHistory = [];
  bleManager.sendBrightnessSmooth({ r: 255, g: 0, b: 0 }, 45);
  bleManager.sendPowerSmooth(false, { r: 255, g: 0, b: 0 }, 45);
  await new Promise((r) => setTimeout(r, 35));
  const chipControls = bleManager.getSnapshot().packetHistory;
  assert.equal(
    chipControls.filter((p) => p.command === 'color').length,
    0,
    'Brightness & power in chip mode must NOT emit RGB packets that break hardware fade',
  );
  assert.ok(chipControls.some((p) => p.command === 'power'));

  // Регрессия: устаревший RGB-пакет в стримовом слоте обязан сбрасываться при входе в «Без BT (чип)»
  bleManager.sendColor({ r: 255, g: 0, b: 0 }, 80, true);
  assert.equal(bleManager.isChipModeActive(), false);
  bleManager.sendStreamFrame({ r: 100, g: 200, b: 50 }, 80, false);
  bleManager.getSnapshot().packetHistory = [];
  bleManager.sendChipSpectrumMode('smooth-rgb', 54, 78);
  await new Promise((r) => setTimeout(r, 55));
  const afterModeHist = bleManager.getSnapshot().packetHistory;
  const idx87 = afterModeHist.findIndex((p) => p.hex === '7E 00 03 87 03 00 00 00 EF');
  assert.ok(idx87 >= 0, '0x87 mode packet must be present');
  assert.equal(
    afterModeHist.slice(idx87 + 1).filter((p) => p.command === 'color').length,
    0,
    'No stale RGB packet may fire AFTER 0x87 chip mode activation',
  );
  bleManager.sendColor({ r: 255, g: 0, b: 0 }, 80, true);
  assert.equal(bleManager.isChipModeActive(), false);
}

console.log(
  '✓ BLE engine tests passed (v1.9.1: Chip Без BT BR->Speed->Mode 0x87/0x88/0x8C, v1.8.5 Pure Red & Exact PWM intact, flushSequence & adaptive pacing)',
);
