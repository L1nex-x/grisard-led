import assert from 'node:assert/strict';
import { reorderChannels, scaleRgbByBrightness } from '../src/ble/channelOrder';
import {
  buildBrightnessPacket,
  buildColorPacket,
  buildModePacket,
  buildPowerPacket,
  buildSpeedPacket,
  bytesToHex,
  detectProtocolFromName,
  isLikelyLedDevice,
  resolveGattEndpoint,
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

console.log('✓ BLE engine tests passed (protocols, channel order, auto-detect, throttle & flush)');
