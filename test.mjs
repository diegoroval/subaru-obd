// node test.mjs — verifica parseo, decodificación, consumo y diagnóstico con el auto simulado.
import assert from 'node:assert/strict';
import * as o from './obd.js';

// Decodificación básica
assert.equal(o.decodePid(0x0C, o.responses('410C1AF8\r\r>', 1, 0x0C)[0]), 1726);
assert.equal(o.decodePid(0x05, [0x7B]), 83);
assert.equal(Math.round(o.decodePid(0x07, [0x71])), -12);
assert.deepEqual(o.responses('SEARCHING...\rNO DATA\r\r>', 1, 0x0C), []);

// PIDs soportados (dos ECUs responden: se combinan)
assert.deepEqual(o.supportedFrom(0, [0x80, 0, 0, 0x01]), [1, 32]);

// DTC: CAN (byte de cantidad), multi-frame y no-CAN
assert.deepEqual(o.parseDtcs('43020171 0420\r>', 3, true), ['P0171', 'P0420']);
assert.deepEqual(o.parseDtcs('00A\r0:43040171\r1:04200300C1\r2:00\r>', 3, true), ['P0171', 'P0420', 'P0300', 'U0100']);
assert.deepEqual(o.parseDtcs('43017104200000\r>', 3, false), ['P0171', 'P0420']);

// Monitores: MIL encendida, 1 código, catalizador incompleto
const st = o.parseMonitorStatus([0x81, 0x07, 0x65, 0x01]);
assert.equal(st.mil, true);
assert.equal(st.count, 1);
assert.equal(st.monitors.find(m => m.name === 'Catalizador').complete, false);

// Consumo: 3 g/s en ralentí ≈ 0,99 L/h
assert.ok(Math.abs(o.fuelRateLh({ 0x10: 3 }) - 0.986) < 0.01);
assert.equal(o.fuelRateLh({ 0x10: 10, 0x03: 4, 0x04: 5 }), 0); // corte en desaceleración

// Flujo completo con el auto simulado
const car = o.createMockCar();
let supported = [];
for (let base = 0; base <= 0x40; base += 0x20) {
  supported.push(...o.supportedFrom(base, o.responses(car('01' + o.hex2(base)), 1, base)[0]));
}
assert.ok(supported.includes(0x10) && supported.includes(0x44));
assert.deepEqual(o.parseDtcs(car('03'), 3, true), ['P0128']);
assert.deepEqual(o.parseDtcs(car('07'), 7, true), ['P0420']);

const v = {}, trip = o.newTrip();
for (let i = 0; i < 400; i++) {
  for (const pid of [0x03, 0x04, 0x05, 0x06, 0x07, 0x0C, 0x0D, 0x10, 0x1F, 0x34, 0x42, 0x44]) {
    const r = o.responses(car('01' + o.hex2(pid)), 1, pid)[0];
    if (r) v[pid] = o.decodePid(pid, r);
  }
  o.updateTrip(trip, v, 1);
}
const titles = o.analyze(v, trip).map(f => f.title).join(' | ');
assert.match(titles, /Motor frío/);
assert.match(titles, /Mezcla rica/);
const s = o.tripSummary(trip);
assert.ok(s.l100 > 4 && s.l100 < 20, `l100 ${s.l100}`);
console.log('OK', { km: trip.km.toFixed(2), l100: s.l100.toFixed(1), kmGal: s.kmGal.toFixed(0) }, '\n', titles);

// Modo 06: catalizador (MID 0x21), CAN multi-frame con dos pruebas
{
  const r = o.parseMode06('012\r0:462191100130\r1:000000FF219211\r2:00500000006400\r\r>', 0x21);
  assert.deepEqual(r.map(x => [x.tid, x.value, x.min, x.max, x.pass]), [[0x91, 0x130, 0, 0xFF, false], [0x92, 0x50, 0, 0x64, true]]);
  assert.deepEqual(o.parseMode06('NO DATA\r\r>', 0x21), []);
  console.log('OK modo 06');
}
