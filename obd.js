// Lógica pura (sin DOM): parseo ELM327, decodificación OBD-II, consumo y diagnóstico.
// Subaru Forester 2010 2.5 NA (EJ253). Solo OBD-II genérico (modos 01/03/04/07/0A).

const AB = b => b[0] * 256 + b[1];
const pct = b => b[0] * 100 / 255;
const trim = b => b[0] / 1.28 - 100;
const lambda = b => AB(b) * 2 / 65536;

// pid: [nombre, unidad, decodificador]
export const PIDS = {
  0x03: ['Estado sistema de combustible', '', b => b[0]],
  0x04: ['Carga calculada del motor', '%', pct],
  0x05: ['Temp. refrigerante', '°C', b => b[0] - 40],
  0x06: ['Ajuste combustible corto plazo (STFT)', '%', trim],
  0x07: ['Ajuste combustible largo plazo (LTFT)', '%', trim],
  0x0B: ['Presión colector (MAP)', 'kPa', b => b[0]],
  0x0C: ['RPM', 'rpm', b => AB(b) / 4],
  0x0D: ['Velocidad', 'km/h', b => b[0]],
  0x0E: ['Avance de encendido', '°', b => b[0] / 2 - 64],
  0x0F: ['Temp. aire de admisión', '°C', b => b[0] - 40],
  0x10: ['Flujo de aire (MAF)', 'g/s', b => AB(b) / 100],
  0x11: ['Posición del acelerador', '%', pct],
  0x14: ['Sensor O2 B1S1', 'V', b => b[0] / 200],
  0x15: ['Sensor O2 B1S2 (post-catalizador)', 'V', b => b[0] / 200],
  0x1F: ['Tiempo desde arranque', 's', AB],
  0x21: ['Distancia con MIL encendida', 'km', AB],
  0x24: ['Sensor A/F B1S1', 'λ', lambda],
  0x2E: ['Purga EVAP comandada', '%', pct],
  0x2F: ['Nivel de combustible', '%', pct],
  0x30: ['Calentamientos desde borrado', '', b => b[0]],
  0x31: ['Distancia desde borrado de códigos', 'km', AB],
  0x33: ['Presión barométrica', 'kPa', b => b[0]],
  0x34: ['Sensor A/F B1S1', 'λ', lambda],
  0x3C: ['Temp. catalizador B1S1', '°C', b => AB(b) / 10 - 40],
  0x42: ['Voltaje módulo de control', 'V', b => AB(b) / 1000],
  0x43: ['Carga absoluta', '%', b => AB(b) * 100 / 255],
  0x44: ['Lambda comandada', 'λ', lambda],
  0x45: ['Acelerador relativo', '%', pct],
  0x46: ['Temp. ambiente', '°C', b => b[0] - 40],
  0x47: ['Acelerador absoluto B', '%', pct],
  0x49: ['Pedal acelerador D', '%', pct],
  0x4A: ['Pedal acelerador E', '%', pct],
  0x4C: ['Acelerador comandado', '%', pct],
  0x4D: ['Tiempo con MIL encendida', 'min', AB],
  0x4E: ['Tiempo desde borrado de códigos', 'min', AB],
  0x5C: ['Temp. aceite', '°C', b => b[0] - 40],
  0x5E: ['Consumo de combustible (ECU)', 'L/h', b => AB(b) / 20],
};

export const FUEL_STATUS = {
  1: 'Lazo abierto (motor frío)',
  2: 'Lazo cerrado (normal)',
  4: 'Lazo abierto (carga alta o corte en desaceleración)',
  8: 'Lazo abierto POR FALLA',
  16: 'Lazo cerrado con falla en un sensor O2',
};

export const hex2 = n => n.toString(16).toUpperCase().padStart(2, '0');

const ERRORS = /^(NODATA|\?|UNABLETOCONNECT|STOPPED|CANERROR|BUSERROR|ERROR)/;

// Respuesta cruda del ELM (hasta '>') -> mensajes en bytes, uno por ECU.
export function messages(raw) {
  const lines = raw.replace(/>/g, '').split(/[\r\n]+/)
    .map(s => s.replace(/\s+/g, '').toUpperCase())
    .filter(s => s && s !== 'OK' && !/^(SEARCHING|BUSINIT)/.test(s));
  if (lines.some(l => ERRORS.test(l))) return [];
  const frames = lines.filter(l => /^[0-9A-F]:/.test(l));
  const hexMsgs = frames.length ? [frames.map(l => l.slice(2)).join('')] : lines.filter(l => /^[0-9A-F]+$/.test(l));
  return hexMsgs.map(h => h.match(/../g).map(x => parseInt(x, 16)));
}

// Modo 06 en CAN: resultados de las pruebas internas de la ECU para un monitor (MID).
// Cada prueba son 9 bytes: MID, TID, UASID, valor, mínimo, máximo (2 bytes c/u). Valores en bruto (sin escalar por UASID).
export function parseMode06(raw, mid) {
  const out = [];
  for (const b of messages(raw)) {
    if (b[0] !== 0x46) continue;
    for (let i = 1; i + 9 <= b.length; i += 9) {
      if (b[i] !== mid) continue;
      const [value, min, max] = [AB(b.slice(i + 3)), AB(b.slice(i + 5)), AB(b.slice(i + 7))];
      out.push({ tid: b[i + 1], value, min, max, pass: value >= min && value <= max });
    }
  }
  return out;
}

// Datos de un modo/PID (de todas las ECUs que respondieron).
export function responses(raw, mode, pid) {
  return messages(raw)
    .filter(b => b[0] === 0x40 + mode && (pid == null || b[1] === pid))
    .map(b => b.slice(pid == null ? 1 : 2));
}

export function supportedFrom(base, data) {
  const out = [];
  for (let i = 0; i < 32; i++) if (data[i >> 3] & (0x80 >> (i & 7))) out.push(base + i + 1);
  return out;
}

export function decodePid(pid, bytes) {
  if (pid === 0x03) return bytes[0];
  if (PIDS[pid]) return PIDS[pid][2](bytes);
  return bytes.map(hex2).join(' ');
}

export function dtcCode(a, b) {
  return 'PCBU'[a >> 6] + ((a >> 4) & 3) + (a & 0xF).toString(16).toUpperCase() + hex2(b);
}

// Modos 03/07/0A. En CAN el primer byte es la cantidad de códigos.
export function parseDtcs(raw, mode, isCan) {
  const codes = new Set();
  for (let data of responses(raw, mode)) {
    if (isCan) data = data.slice(1);
    for (let i = 0; i + 1 < data.length; i += 2) {
      if (data[i] || data[i + 1]) codes.add(dtcCode(data[i], data[i + 1]));
    }
  }
  return [...codes];
}

// PID 01: MIL, cantidad de códigos y monitores de preparación (motor a gasolina).
export function parseMonitorStatus([A, B, C, D]) {
  const mon = [];
  ['Fallos de encendido', 'Sistema de combustible', 'Componentes'].forEach((name, i) => {
    if (B & (1 << i)) mon.push({ name, complete: !(B & (1 << (i + 4))) });
  });
  ['Catalizador', 'Catalizador calefaccionado', 'Sistema EVAP', 'Aire secundario',
    'Refrigerante A/C', 'Sensor O2', 'Calefactor sensor O2', 'EGR'].forEach((name, i) => {
    if (C & (1 << i)) mon.push({ name, complete: !(D & (1 << i)) });
  });
  return { mil: !!(A & 0x80), count: A & 0x7F, monitors: mon };
}

// ---------- Consumo ----------
const AFR = 14.7;       // estequiométrico gasolina
const DENSITY = 745;    // g/L gasolina
export const REF_L100 = { city: 11.8, highway: 9.0 }; // EPA 2010 Forester 2.5X AT: 20/26 mpg
export const L100_TO_KMGAL = l100 => 378.5 / l100;

// L/h a partir del MAF, corrigiendo por lambda comandada y ajustes de combustible.
export function fuelRateLh(v) {
  if (v[0x5E] != null) return v[0x5E];
  if (v[0x10] == null) return null;
  if (v[0x03] === 4 && (v[0x04] ?? 100) < 20) return 0; // corte de inyección en desaceleración
  const trims = 1 + ((v[0x06] ?? 0) + (v[0x07] ?? 0)) / 100;
  return v[0x10] / (AFR * (v[0x44] ?? 1)) * trims * 3600 / DENSITY;
}

export function newTrip() {
  return { t: 0, fuelL: 0, km: 0, idleS: 0, movingS: 0, highRpmS: 0, hardAccel: 0, lastSpeed: null, accel: false };
}

export function updateTrip(trip, v, dt) {
  const rate = fuelRateLh(v) ?? 0, spd = v[0x0D] ?? 0, rpm = v[0x0C] ?? 0;
  trip.t += dt;
  trip.fuelL += rate * dt / 3600;
  trip.km += spd * dt / 3600;
  if (rpm > 400 && spd < 2) trip.idleS += dt; else if (spd >= 2) trip.movingS += dt;
  if (rpm > 3500) trip.highRpmS += dt;
  if (trip.lastSpeed != null && dt > 0) {
    const hard = (spd - trip.lastSpeed) / dt > 8; // > 8 km/h por segundo
    if (hard && !trip.accel) trip.hardAccel++;
    trip.accel = hard;
  }
  trip.lastSpeed = spd;
  return trip;
}

export function tripSummary(trip) {
  const avgSpeed = trip.t ? trip.km / (trip.t / 3600) : 0;
  const l100 = trip.km > 0.5 ? trip.fuelL / trip.km * 100 : null;
  const ref = avgSpeed >= 60 ? REF_L100.highway : REF_L100.city;
  return { avgSpeed, l100, ref, kmGal: l100 ? L100_TO_KMGAL(l100) : null };
}

// ---------- Diagnóstico ----------
// level: ok | info | warn | bad. fuel: true si explica consumo alto.
export function analyze(v, trip) {
  const out = [];
  const add = (level, title, detail, fuel = false) => out.push({ level, title, detail, fuel });
  const ect = v[0x05], rpm = v[0x0C] ?? 0, spd = v[0x0D] ?? 0, status = v[0x03];
  const running = rpm > 400, warm = ect != null && ect >= 75;
  const runtime = v[0x1F] ?? trip?.t ?? 0;
  const closedLoop = status === 2 && (ect ?? 0) >= 60;
  const idle = running && spd < 2;

  if (status === 8) add('bad', 'ECU en lazo abierto por falla', 'La ECU ignora el sensor A/F y usa una mezcla fija, normalmente rica. Revisa los códigos de falla.', true);
  if (status === 16) add('warn', 'Lazo cerrado con falla en sensor O2', 'Un sensor de oxígeno reporta problemas. Revisa P0130–P0141 y P2096/P2097.', true);

  if (running && ect != null && runtime > 900 && ect < 75) {
    add('warn', `Motor frío después de ${Math.round(runtime / 60)} min (${ect.toFixed(0)} °C)`,
      'Termostato probablemente pegado abierto (típico en EJ25, código P0128). La ECU enriquece la mezcla mientras el motor no llega a temperatura: sube el consumo.', true);
  }

  if (closedLoop && v[0x06] != null && v[0x07] != null) {
    const total = v[0x06] + v[0x07];
    if (total > 10) add(total > 20 ? 'bad' : 'warn', `Mezcla pobre: ajuste total +${total.toFixed(1)}%`,
      'La ECU está agregando combustible. Causas típicas: fuga de vacío (mangueras, PCV, junta del colector), MAF sucio, bomba o filtro de combustible débil. Si el MAF lee bajo, el consumo real puede ser mayor al estimado.', true);
    else if (total < -10) add(total < -20 ? 'bad' : 'warn', `Mezcla rica: ajuste total ${total.toFixed(1)}%`,
      'La ECU está quitando combustible porque le sobra. Causas: inyector que gotea, presión de combustible alta (regulador), sensor A/F degradado, purga EVAP pegada, aceite contaminado con gasolina. Una mezcla rica sube el consumo.', true);
    else add('ok', `Ajustes de combustible normales (${total.toFixed(1)}%)`, 'La mezcla está dentro de ±10%.');
  }

  const af = v[0x34] ?? v[0x24];
  if (closedLoop && idle && af != null) {
    if (af < 0.95) add('warn', `Sensor A/F indica mezcla rica en ralentí (λ ${af.toFixed(2)})`, 'En lazo cerrado debería oscilar cerca de 1,00.', true);
    else if (af > 1.05) add('warn', `Sensor A/F indica mezcla pobre en ralentí (λ ${af.toFixed(2)})`, 'Posible fuga de vacío o sensor A/F lento.');
  }

  if (warm && idle) {
    if (rpm > 900) add('warn', `Ralentí alto (${rpm.toFixed(0)} rpm)`, 'Normal en caliente: ~650–800 rpm. Causas: A/C encendido, fuga de vacío, cuerpo de aceleración sucio.', true);
    else if (rpm < 550) add('warn', `Ralentí bajo (${rpm.toFixed(0)} rpm)`, 'Puede indicar cuerpo de aceleración sucio o fallos de encendido.');
    const maf = v[0x10];
    if (maf != null && maf > 5) add('info', `MAF alto en ralentí (${maf.toFixed(1)} g/s)`, 'Referencia aproximada en ralentí: 2,5–4 g/s. Revisa si el A/C o cargas eléctricas están encendidas.', true);
    if (maf != null && maf < 2) add('info', `MAF bajo en ralentí (${maf.toFixed(1)} g/s)`, 'Puede ser un sensor MAF sucio (se limpia con limpiador específico de MAF).');
  }

  const volt = v[0x42];
  if (running && volt != null) {
    if (volt < 13.0) add('warn', `Voltaje bajo con motor encendido (${volt.toFixed(1)} V)`, 'Alternador o batería con problemas. Normal: 13,5–14,7 V.');
    else if (volt > 15) add('warn', `Voltaje alto (${volt.toFixed(1)} V)`, 'Posible regulador del alternador defectuoso.');
  }

  if (v[0x3C] != null && v[0x3C] > 900) add('warn', `Catalizador muy caliente (${v[0x3C].toFixed(0)} °C)`, 'Suele deberse a fallos de encendido o mezcla rica.', true);

  if (trip && trip.t > 120) {
    const s = tripSummary(trip);
    if (s.l100 != null) {
      const msg = `${s.l100.toFixed(1)} L/100 km (${s.kmGal.toFixed(0)} km/gal) frente a ~${s.ref} L/100 km de referencia ${s.avgSpeed >= 60 ? 'en carretera' : 'en ciudad'}.`;
      if (s.l100 > s.ref * 1.2) add('warn', 'Consumo del trayecto por encima de lo esperado', msg, true);
      else add('ok', 'Consumo del trayecto dentro de lo esperado', msg);
    }
    const idlePct = trip.idleS / trip.t * 100;
    if (idlePct > 25) add('info', `${idlePct.toFixed(0)}% del tiempo en ralentí`, 'Detenido con el motor encendido consume ~0,8–1 L/h sin avanzar. En tráfico pesado esto domina el consumo.', true);
    const highPct = trip.highRpmS / trip.t * 100;
    if (highPct > 10) add('info', `${highPct.toFixed(0)}% del tiempo sobre 3500 rpm`, 'Conducir a altas rpm sube mucho el consumo.', true);
    if (trip.km > 1 && trip.hardAccel / trip.km * 10 > 5) add('info', `${trip.hardAccel} aceleraciones bruscas`, 'Más de 5 cada 10 km. Acelerar de forma progresiva baja el consumo.', true);
  }
  return out;
}

// Códigos frecuentes (descripción breve). fuel: afecta el consumo.
export const DTC_INFO = {
  P0031: ['Calefactor sensor A/F B1S1: circuito bajo', true], P0032: ['Calefactor sensor A/F B1S1: circuito alto', true],
  P0037: ['Calefactor sensor O2 B1S2: circuito bajo'], P0038: ['Calefactor sensor O2 B1S2: circuito alto'],
  P0101: ['Sensor MAF: rango/rendimiento', true], P0102: ['Sensor MAF: señal baja', true], P0103: ['Sensor MAF: señal alta', true],
  P0106: ['Sensor MAP: rango/rendimiento'], P0107: ['Sensor MAP: señal baja'], P0108: ['Sensor MAP: señal alta'],
  P0111: ['Sensor temp. aire admisión: rango'], P0112: ['Sensor temp. aire admisión: señal baja'], P0113: ['Sensor temp. aire admisión: señal alta'],
  P0116: ['Sensor temp. refrigerante: rango', true], P0117: ['Sensor temp. refrigerante: señal baja', true], P0118: ['Sensor temp. refrigerante: señal alta', true],
  P0122: ['Sensor posición acelerador: señal baja'], P0123: ['Sensor posición acelerador: señal alta'],
  P0125: ['Temperatura insuficiente para lazo cerrado', true], P0128: ['Termostato: refrigerante bajo la temperatura de regulación', true],
  P0130: ['Sensor A/F B1S1: circuito', true], P0131: ['Sensor A/F B1S1: voltaje bajo', true], P0132: ['Sensor A/F B1S1: voltaje alto', true],
  P0133: ['Sensor A/F B1S1: respuesta lenta', true], P0134: ['Sensor A/F B1S1: sin actividad', true],
  P0137: ['Sensor O2 B1S2: voltaje bajo'], P0138: ['Sensor O2 B1S2: voltaje alto'], P0139: ['Sensor O2 B1S2: respuesta lenta'], P0140: ['Sensor O2 B1S2: sin actividad'],
  P0171: ['Mezcla pobre (banco 1)', true], P0172: ['Mezcla rica (banco 1)', true],
  P0300: ['Fallos de encendido aleatorios', true], P0301: ['Fallo de encendido cilindro 1', true], P0302: ['Fallo de encendido cilindro 2', true],
  P0303: ['Fallo de encendido cilindro 3', true], P0304: ['Fallo de encendido cilindro 4', true],
  P0327: ['Sensor de detonación: señal baja', true], P0328: ['Sensor de detonación: señal alta', true],
  P0335: ['Sensor de posición del cigüeñal'], P0340: ['Sensor de posición del árbol de levas'],
  P0420: ['Eficiencia del catalizador bajo el umbral'],
  P0441: ['EVAP: flujo de purga incorrecto', true], P0442: ['EVAP: fuga pequeña'], P0455: ['EVAP: fuga grande'], P0456: ['EVAP: fuga muy pequeña'],
  P0457: ['EVAP: tapa del tanque floja o ausente'], P0458: ['Válvula de purga EVAP: circuito bajo'], P0459: ['Válvula de purga EVAP: circuito alto'],
  P0500: ['Sensor de velocidad del vehículo'], P0506: ['Ralentí más bajo de lo esperado'], P0507: ['Ralentí más alto de lo esperado', true],
  P0600: ['Falla de comunicación serial de la ECU'], P0700: ['Falla en el sistema de la transmisión (ver TCM)'],
  P2096: ['Ajuste post-catalizador: demasiado pobre', true], P2097: ['Ajuste post-catalizador: demasiado rico', true],
};

// ---------- Auto simulado (botón Demo y tests) ----------
// Simula un Forester con termostato pegado (P0128) y mezcla algo rica, en protocolo CAN.
export function createMockCar() {
  let t = 1200;
  const SUPPORTED = [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x15, 0x1F,
    0x20, 0x21, 0x2E, 0x2F, 0x31, 0x33, 0x34, 0x3C, 0x40, 0x42, 0x44, 0x46];
  const mask = base => {
    const d = [0, 0, 0, 0];
    SUPPORTED.filter(p => p > base && p <= base + 32).forEach(p => { const i = p - base - 1; d[i >> 3] |= 0x80 >> (i & 7); });
    return d;
  };
  const w = n => [n >> 8 & 0xFF, n & 0xFF];
  const ok = s => s + '\r\r>';
  return cmd => {
    cmd = cmd.trim().toUpperCase();
    if (cmd.startsWith('AT')) return ok(cmd === 'ATZ' ? 'ELM327 v1.5' : cmd === 'ATDPN' ? 'A6' : 'OK');
    if (cmd === '03') return ok('43010128');
    if (cmd === '07') return ok('47010420');
    if (cmd === '0A') return ok('4A00');
    if (cmd === '04') return ok('44');
    if (cmd === '0621') return ok('4621' + '9110' + '0130' + '0000' + '00FF'); // catalizador: 0x130 > máx 0xFF → falla
    const pid = parseInt(cmd.slice(2), 16);
    if (!cmd.startsWith('01') || isNaN(pid)) return ok('NO DATA');
    t += 0.25;
    const speed = Math.max(0, Math.round(40 + 45 * Math.sin(t / 25)));
    const rpm = speed < 2 ? 720 : 1300 + speed * 22;
    const data = {
      0x01: [0x81, 0x07, 0x65, 0x01], 0x03: [2, 0],
      0x04: [Math.round((speed < 2 ? 22 : 38) * 2.55)], 0x05: [72 + 40], 0x06: [Math.round((100 + 2 * Math.sin(t)) * 1.28)],
      0x07: [Math.round(88 * 1.28)], 0x0B: [speed < 2 ? 34 : 58], 0x0C: w(rpm * 4), 0x0D: [speed], 0x0E: [(16 + 64) * 2],
      0x0F: [30 + 40], 0x10: w(Math.round((3.2 + speed * 0.25) * 100)), 0x11: [Math.round((14 + speed * 0.2) * 2.55)],
      0x15: [130, 0xFF], 0x1F: w(Math.round(t)), 0x21: w(0), 0x2E: [25], 0x2F: [140], 0x31: w(320), 0x33: [100],
      0x34: [...w(Math.round(0.98 * 32768)), 0x80, 0x00], 0x3C: w((550 + 40) * 10), 0x42: w(14100), 0x44: w(32768), 0x46: [62],
    };
    if (pid % 0x20 === 0) return ok('41' + hex2(pid) + mask(pid).map(hex2).join(''));
    return data[pid] ? ok('41' + hex2(pid) + data[pid].map(hex2).join('')) : ok('NO DATA');
  };
}
