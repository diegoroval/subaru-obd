import * as o from './obd.js?v=6';

const $ = id => document.getElementById(id);
let elm = null, isCan = false, supported = [], values = {}, trip = o.newTrip(), running = false, log = null;

// ---------- Transportes: Serial (Bluetooth clásico/USB), BLE y simulado ----------
async function serialTransport() {
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 38400 });
  const writer = port.writable.getWriter(), reader = port.readable.getReader();
  const enc = new TextEncoder(), dec = new TextDecoder();
  let cb;
  (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; cb?.(dec.decode(value)); } } catch {} })();
  return {
    write: s => writer.write(enc.encode(s)),
    onData: f => (cb = f),
    close: async () => { await reader.cancel(); reader.releaseLock(); writer.releaseLock(); await port.close(); },
  };
}

let step = '';
const errText = e => e?.message || e?.name || (typeof e === 'string' ? e : JSON.stringify(e)) || 'desconocido';
async function bleTransport() {
  const services = ['0000fff0-0000-1000-8000-00805f9b34fb', '0000ffe0-0000-1000-8000-00805f9b34fb', '000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'];
  step = 'elegir dispositivo';
  const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: services });
  step = `conectar a ${dev.name || 'adaptador'}`;
  const gatt = await dev.gatt.connect();
  step = 'buscar canal de datos';
  let rx, tx;
  // Bluefy (iPhone) es más fiable pidiendo cada servicio conocido que listándolos todos.
  for (const uuid of services) {
    const s = await gatt.getPrimaryService(uuid).catch(() => null);
    if (!s) continue;
    for (const c of await s.getCharacteristics().catch(() => [])) {
      if (!rx && (c.properties.notify || c.properties.indicate)) rx = c;
      if (!tx && (c.properties.write || c.properties.writeWithoutResponse)) tx = c;
    }
  }
  if (!rx || !tx) throw new Error('El adaptador BLE no expone un canal de datos conocido');
  step = 'activar notificaciones';
  const enc = new TextEncoder(), dec = new TextDecoder();
  let cb;
  await rx.startNotifications();
  rx.addEventListener('characteristicvaluechanged', e => cb?.(dec.decode(e.target.value)));
  return {
    write: s => {
      const data = enc.encode(s);
      if (tx.properties.writeWithoutResponse && tx.writeValueWithoutResponse) return tx.writeValueWithoutResponse(data);
      return (tx.writeValueWithResponse ?? tx.writeValue).call(tx, data);
    },
    onData: f => (cb = f),
    close: async () => gatt.disconnect(),
  };
}

function mockTransport() {
  const car = o.createMockCar();
  let cb;
  return { write: s => setTimeout(() => cb?.(car(s)), 20), onData: f => (cb = f), close: async () => {} };
}

// ---------- ELM327: un comando a la vez, respuesta hasta el prompt '>' ----------
class Elm {
  constructor(t) {
    this.t = t; this.buf = ''; this.waiter = null; this.q = Promise.resolve();
    t.onData(s => {
      this.buf += s;
      if (this.buf.includes('>') && this.waiter) { const r = this.buf; this.buf = ''; this.waiter(r); }
    });
  }
  send(cmd, ms = 4000) {
    const run = () => new Promise((res, rej) => {
      const to = setTimeout(() => { this.waiter = null; this.buf = ''; rej(new Error('Sin respuesta a ' + cmd)); }, ms);
      this.waiter = r => { clearTimeout(to); this.waiter = null; res(r); };
      this.t.write(cmd + '\r');
    });
    const p = this.q.then(run, run);
    this.q = p.catch(() => {});
    return p;
  }
}

// ---------- Conexión ----------
async function connect(kind) {
  try {
    status('Conectando…');
    const t = kind === 'serial' ? await serialTransport() : kind === 'ble' ? await bleTransport() : mockTransport();
    elm = new Elm(t); elm.transport = t;
    step = 'inicializar ELM327';
    for (const c of ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATSP0']) await elm.send(c, 5000);
    step = 'hablar con el auto';
    status('Buscando protocolo del auto (puede tardar ~10 s)…');
    await elm.send('0100', 15000);
    isCan = parseInt((await elm.send('ATDPN')).replace(/[^0-9A-F]/gi, '').slice(-1), 16) >= 6;
    if (isCan) await elm.send('ATSH7E0'); // solo la ECU del motor: evita que la transmisión responda otros valores
    supported = [];
    for (let base = 0; base <= 0xE0; base += 0x20) {
      const masks = o.responses(await elm.send('01' + o.hex2(base)), 1, base);
      if (!masks.length) break;
      const pids = [...new Set(masks.flatMap(m => o.supportedFrom(base, m)))];
      supported.push(...pids);
      if (!pids.includes(base + 0x20)) break;
    }
    status(`Conectado (${isCan ? 'CAN' : 'no CAN'}). ${supported.length} PIDs soportados.`);
    setConnected(true);
    navigator.wakeLock?.request('screen').catch(() => {}); // que la pantalla no se apague manejando
    await readDtcs();
    trip = o.newTrip();
    poll();
  } catch (e) {
    status(`Error al ${step || 'conectar'}: ${errText(e)}`);
    setConnected(false);
  }
}

async function disconnect() {
  running = false;
  await elm?.transport.close().catch(() => {});
  elm = null;
  setConnected(false);
  status('Desconectado');
}

// ---------- Lectura continua ----------
const FAST = [0x0C, 0x0D, 0x10, 0x06, 0x07, 0x04, 0x11, 0x03, 0x44, 0x34, 0x24, 0x5E];

async function poll() {
  running = true;
  let cycle = 0, last = performance.now();
  while (running && elm) {
    const slow = supported.filter(p => p % 0x20 !== 0 && !FAST.includes(p));
    const pids = [...FAST.filter(p => supported.includes(p)), ...(cycle % 5 === 0 ? slow : [])];
    for (const pid of pids) {
      if (!running) return;
      try {
        const r = o.responses(await elm.send('01' + o.hex2(pid)), 1, pid)[0];
        if (r) values[pid] = pid === 0x01 ? o.parseMonitorStatus(r) : o.decodePid(pid, r);
      } catch (e) { status('Lectura con errores: ' + e.message); }
    }
    const now = performance.now();
    o.updateTrip(trip, values, (now - last) / 1000);
    last = now;
    if (log) log.push({ t: new Date().toISOString(), ...Object.fromEntries(Object.entries(values).filter(([, x]) => typeof x === 'number')) });
    render();
    cycle++;
  }
}

// ---------- Códigos de falla ----------
async function readDtcs() {
  if (isCan) await elm.send('ATSH7DF'); // códigos: preguntar a todas las ECUs
  const read = async mode => o.parseDtcs(await elm.send(o.hex2(mode)), mode, isCan);
  const groups = lastDtcs = [['Confirmados', await read(3)], ['Pendientes', await read(7)], ['Permanentes', await read(0x0A)]];
  if (isCan) await elm.send('ATSH7E0');
  const st = o.responses(await elm.send('0101'), 1, 0x01)[0];
  const cat = lastCat = isCan ? o.parseMode06(await elm.send('0621'), 0x21) : [];
  if (st) values[0x01] = o.parseMonitorStatus(st);
  const mon = values[0x01];
  $('mil').textContent = mon ? (mon.mil ? `Luz Check Engine ENCENDIDA · ${mon.count} código(s)` : 'Luz Check Engine apagada') : '';
  $('mil').className = mon?.mil ? 'bad' : 'ok';
  $('dtcs').innerHTML = groups.map(([name, codes]) => `<h3>${name}</h3>` + (codes.length
    ? '<ul>' + codes.map(c => {
      const [desc, fuel] = o.DTC_INFO[c] ?? [c[1] === '1' ? 'Código del fabricante (Subaru)' : 'Sin descripción local: búscalo en el manual'];
      return `<li><b>${c}</b> ${desc}${fuel ? ' <span class="tag">afecta consumo</span>' : ''}</li>`;
    }).join('') + '</ul>'
    : '<p class="muted">Ninguno</p>')).join('');
  $('cat').innerHTML = !isCan ? '' : cat.length
    ? '<h3>Prueba del catalizador (Modo 06)</h3><ul>' + cat.map(c => `<li class="${c.pass ? 'ok' : 'bad'}">Prueba ${o.hex2(c.tid)}: valor ${c.value}, límite ${c.min}–${c.max} · ${c.pass ? 'pasa' : 'FALLA'}${c.max ? ` (${Math.round(c.value / c.max * 100)}% del máximo)` : ''}</li>`).join('') + '</ul>'
    : '<p class="muted">La ECU aún no tiene resultado de la prueba del catalizador.</p>';
  $('monitors').innerHTML = mon ? mon.monitors.map(m => `<li class="${m.complete ? 'ok' : 'warn'}">${m.name}: ${m.complete ? 'listo' : 'incompleto'}</li>`).join('') : '';
}

async function clearDtcs() {
  if (!confirm('Esto borra los códigos y apaga la luz Check Engine, pero también reinicia los monitores de emisiones (la revisión técnica puede fallar hasta que se completen tras varios días de manejo). Si la falla sigue, el código volverá. ¿Continuar?')) return;
  await elm.send('04');
  await readDtcs();
}

// ---------- Interfaz ----------
const fmt = (x, d = 1) => (x == null || Number.isNaN(x) ? '–' : x.toFixed(d));

function render() {
  const rate = o.fuelRateLh(values), spd = values[0x0D] ?? 0;
  $('rate').textContent = fmt(rate);
  $('inst').textContent = spd > 5 && rate != null ? fmt(rate / spd * 100) : '–';
  const s = o.tripSummary(trip);
  $('avg').textContent = fmt(s.l100);
  $('kmgal').textContent = fmt(s.kmGal, 0);
  $('ref').textContent = `Referencia ${s.avgSpeed >= 60 ? 'carretera' : 'ciudad'}: ${s.ref} L/100 km (${fmt(o.L100_TO_KMGAL(s.ref), 0)} km/gal) · ${fmt(trip.km, 2)} km · ${fmt(trip.fuelL, 2)} L · ${Math.round(trip.t / 60)} min`;
  $('source').textContent = values[0x5E] != null ? 'Consumo reportado por la ECU' : 'Consumo estimado con MAF, lambda y ajustes de combustible';

  $('findings').innerHTML = o.analyze(values, trip).map(f =>
    `<li class="${f.level}"><b>${f.title}</b>${f.fuel ? ' <span class="tag">consumo</span>' : ''}<br><span>${f.detail}</span></li>`).join('')
    || '<li class="muted">Recolectando datos…</li>';

  $('live').innerHTML = Object.keys(values).map(Number).filter(p => p !== 0x01).sort((a, b) => a - b).map(pid => {
    const [name, unit] = o.PIDS[pid] ?? [pid === 0x03 ? 'Estado del sistema de combustible' : `PID 0x${o.hex2(pid)}`, ''];
    const v = values[pid];
    const shown = pid === 0x03 ? (o.FUEL_STATUS[v] ?? v) : typeof v === 'number' ? fmt(v, Math.abs(v) < 10 ? 2 : 1) : v;
    return `<tr><td>${name}</td><td class="num">${shown}</td><td>${unit}</td></tr>`;
  }).join('');
}

function status(msg) { $('status').textContent = msg; }
function setConnected(on) {
  for (const id of ['btnSerial', 'btnBle', 'btnDemo']) $(id).disabled = on;
  for (const id of ['btnDisconnect', 'btnDtc', 'btnClear', 'btnLog', 'btnReset']) $(id).disabled = !on;
}

let lastDtcs = [], lastCat = [];
async function toggleLog() {
  if (!log) { log = []; $('btnLog').textContent = 'Detener y descargar CSV'; return; }
  const cols = [...new Set(log.flatMap(Object.keys))];
  const head = cols.map(c => c === 't' ? 'hora' : (o.PIDS[c]?.[0] ?? c) + (o.PIDS[c]?.[1] ? ` (${o.PIDS[c][1]})` : ''));
  const csv = [head, ...log.map(r => cols.map(c => c === '3' ? (o.FUEL_STATUS[r[c]] ?? r[c] ?? '') : r[c] ?? ''))].map(r => r.map(x => `"${x}"`).join(',')).join('\n');
  const notes = [...lastDtcs.map(([g, c]) => `# DTC ${g}: ${c.join(' ') || 'ninguno'}`),
    ...lastCat.map(c => `# Catalizador modo 06 prueba ${o.hex2(c.tid)}: valor ${c.value} límite ${c.min}-${c.max} ${c.pass ? 'pasa' : 'FALLA'}`),
    ...o.analyze(values, trip).map(f => `# Hallazgo ${f.level}: ${f.title} - ${f.detail}`)];
  const file = new File([[...notes, csv].join('\n')], `forester_${new Date().toISOString().slice(0, 16).replace(':', '')}.csv`, { type: 'text/csv' });
  log = null; $('btnLog').textContent = 'Grabar registro';
  // iPhone/Bluefy: la hoja de compartir (AirDrop, Archivos, WhatsApp) es más fiable que una descarga
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
  Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name }).click();
}

$('btnSerial').onclick = () => connect('serial');
$('btnBle').onclick = () => connect('ble');
$('btnDemo').onclick = () => connect('demo');
$('btnDisconnect').onclick = disconnect;
$('btnDtc').onclick = () => readDtcs().catch(e => status('Error: ' + e.message));
$('btnClear').onclick = () => clearDtcs().catch(e => status('Error: ' + e.message));
$('btnLog').onclick = toggleLog;
$('btnReset').onclick = () => { trip = o.newTrip(); render(); };
setConnected(false);
if (!navigator.serial) $('btnSerial').hidden = true;
if (!navigator.bluetooth) {
  $('btnBle').hidden = true;
  if (!navigator.serial) status('Este navegador no puede usar Bluetooth. En iPhone abre la página con la app Bluefy; en computadora, con Chrome.');
}
