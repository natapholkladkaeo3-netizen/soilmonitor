{
const $ = id => document.getElementById(id);
const P = [
  { k: 'temp',  en: 'Temperature °C',     th: 'อุณหภูมิ',        u: '°C',    d: 1, c: '#0a9a14', i: 'temp' },
  { k: 'moist', en: 'Moisture %',         th: 'ความชื้น',        u: '%',     d: 1, c: '#0a64f0', i: 'drop' },
  { k: 'ec',    en: 'EC µS/cm',           th: 'การนำไฟฟ้า',      u: 'µS/cm', d: 0, c: '#5b23dc', i: 'ec' },
  { k: 'ph',    en: 'pH',                 th: 'กรด–ด่าง',        u: '',      d: 1, c: '#d97400', i: 'ph' },
  { k: 'n',     en: '(N) mg/kg',          th: 'ไนโตรเจน',        u: 'mg/kg', d: 0, c: '#b32288', i: 'soil' },
  { k: 'p',     en: '(P) mg/kg',          th: 'ฟอสฟอรัส',        u: 'mg/kg', d: 0, c: '#0a50e0', i: 'soil' },
  { k: 'k',     en: '(K) mg/kg',          th: 'โพแทสเซียม',      u: 'mg/kg', d: 0, c: '#0084b8', i: 'soil' },
  { k: 'fert',  en: 'Fertility mg/kg',    th: 'ความอุดมสมบูรณ์', u: 'mg/kg', d: 0, c: '#b0632a', i: 'sprout' }
];
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
const two = n => String(n).padStart(2, '0');
const day = t => { const d = new Date(t); return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`; };
const hm = t => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const sleep = ms => new Promise(f => setTimeout(f, ms));

let cfg = { mode: 'auto', baud: 9600, addr: 1, poll: 1000, auto: 0, wake: true, demo: false, gps: false, ...load('soil.cfg', {}) };
let recs = load('soil.recs', []);
let port = null, bus = null, busy = false, fails = 0, now = null, recent = [], pos = null, lastAuto = 0, lock = null, shown = 50, run = 0;
const lines = [];
const saveCfg = () => store('soil.cfg', cfg);

/* ---------- ข้อความแจ้ง ---------- */
let toastT;
function toast(msg, act, fn) {
  const t = $('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = msg;
  b.hidden = !act; b.textContent = act || ''; b.onclick = () => { t.hidden = true; fn(); };
  t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, act ? 7000 : 4000);
}
function log(dir, bytes) {
  const d = new Date();
  const body = typeof bytes === 'string' ? bytes : Array.from(bytes, x => two(x.toString(16))).join(' ').toUpperCase() || '(ไม่มีข้อมูล)';
  lines.push(`${hm(d)}:${two(d.getSeconds())} ${dir} ${body}`);
  if (lines.length > 80) lines.shift();
  if (!$('settings').hidden) $('log').textContent = lines.join('\n');
}
function status(cls, text) { $('status').className = cls; $('status').querySelector('span').textContent = text; }
function hint(cls, text) {
  if ($('hint').textContent !== text) $('hint').textContent = text;
  $('hint').className = cls;
}

/* ---------- หน้าหลัก ---------- */
$('tiles').innerHTML = P.map(p => `<div class="tile" id="t-${p.k}" style="background:${p.c}"><div><svg aria-hidden="true"><use href="#i-${p.i}"/></svg><span>${p.en}<small>${p.th}</small></span></div><b>–</b></div>`).join('');

function steady() {
  if (recent.length < 6) return false;
  const span = k => { const v = recent.map(r => r[k]); return Math.max(...v) - Math.min(...v); };
  return span('ph') <= 0.1 && span('moist') <= 1 && span('temp') <= 0.3;
}
function show(v) {
  now = v;
  for (const p of P) $('t-' + p.k).querySelector('b').textContent = v ? v[p.k].toFixed(p.d) : '–';
  const dry = !!v && v.moist < 20;
  for (const k of ['ec', 'ph', 'n', 'p', 'k', 'fert']) $('t-' + k).classList.toggle('dim', dry);
  $('save').disabled = !v;
  if (!v) return;
  if (v.moist < 1 && v.ec === 0) hint('warn', 'เสียบเข็มลงดินให้สุดเพื่อเริ่มวัด');
  else if (dry) hint('warn', 'ดินชื้นไม่ถึง 20% มีแค่อุณหภูมิกับความชื้นที่ใช้ได้ รดน้ำแล้ววัดใหม่');
  else if (steady()) hint('good', 'ค่านิ่งแล้ว บันทึกได้');
  else hint('', 'กำลังวัด รอให้ค่านิ่งก่อนบันทึก');
}
function idle() {
  show(null); recent = [];
  $('connect').textContent = 'เชื่อมต่อหัววัด';
  $('connect').disabled = false;
  status('', 'ยังไม่ได้เชื่อมต่อ');
  const T = transport();
  hint(T ? '' : 'warn', T ? 'เสียบหัววัดเข้าช่อง USB แล้วกดเชื่อมต่อ' : noSupport());
}
function noSupport() {
  if (!window.isSecureContext) return 'ต้องเปิดเว็บผ่าน https จึงจะใช้ช่อง USB ได้';
  if (/iPhone|iPad/.test(navigator.userAgent)) return 'iPhone และ iPad อ่านช่อง USB ผ่านเว็บไม่ได้ ใช้ Chrome บน Android';
  return 'เบราว์เซอร์นี้ใช้ช่อง USB ไม่ได้ เปิดด้วย Chrome หรือ Edge บน Android';
}
function transport() {
  const u = UsbPort.supported() && UsbPort, s = SerialPort_.supported() && SerialPort_;
  if (cfg.mode === 'usb') return u;
  if (cfg.mode === 'serial') return s;
  return /Android/.test(navigator.userAgent) ? u || s : s || u;
}

/* ---------- เชื่อมต่อและอ่านค่า ---------- */
async function connect(silent) {
  if (busy) return;
  const T = transport();
  if (!T) { if (!silent) hint('bad', noSupport()); return; }
  busy = true; $('connect').disabled = true;
  let next;
  try {
    const dev = silent ? await T.known() : await T.pick();
    if (!dev) return idle();
    status('', 'กำลังเชื่อมต่อ…');
    next = new T(dev);
    await next.open(cfg.baud);
    if (cfg.demo) { cfg.demo = false; saveCfg(); fill(); }
    run++; port = next; recent = []; fails = 0; show(null);
    bus = new Modbus(port, log);
    port.onLost = () => { if (port === next) drop('สาย USB หลุด เสียบใหม่แล้วกดเชื่อมต่อ'); };
    log('--', 'เปิด ' + port.label + ' @' + cfg.baud);
    $('connect').textContent = 'หยุดเชื่อมต่อ';
    status('on', port.label);
    hint('', 'เชื่อมต่อแล้ว กำลังอ่านค่า…');
    wake(); loop(run);
  } catch (e) {
    log('!!', e.name + ': ' + e.message);
    if (!port && !cfg.demo) idle();
    if (e.name === 'NotFoundError' && !next) { if (!cfg.demo) hint('', 'ยังไม่ได้เลือกอุปกรณ์ ถ้าไม่มีรายชื่อขึ้น ให้ตรวจสายและเมนู OTG'); }
    else if (!silent) hint('bad', explain(e, T));
  } finally { busy = false; $('connect').disabled = false; }
}
function explain(e, T) {
  if (e.code === 'chip') return e.message + ' ส่งรหัสนี้ให้ผู้พัฒนาเพื่อเพิ่มไดรเวอร์';
  if (T === UsbPort && /claim|access|denied|open/i.test(e.message + e.name))
    return 'ช่อง USB ถูกใช้อยู่ ปิดแอพวัดดินตัวเดิม ถอดเสียบสายใหม่ ถ้ายังไม่ได้ เปลี่ยนช่องทางเป็น Web Serial ในหน้าตั้งค่า';
  return 'เชื่อมต่อไม่สำเร็จ: ' + e.message;
}
async function drop(msg) {
  run++;
  const p = port; port = bus = null;
  if (p) { log('--', 'ปิดการเชื่อมต่อ'); await p.close(); }
  if (lock) { lock.release().catch(() => {}); lock = null; }
  if (cfg.demo) return;
  idle();
  if (msg) hint('bad', msg);
}
/* เวลารอคำตอบ: ส่ง 8 ไบต์ + รับ 21 ไบต์ + เวลาประมวลผล */
const wait = (baud, extra) => 29 * 10000 / baud + extra;

async function loop(id) {
  while (id === run && port) {
    const t = Date.now();
    try {
      const v = decode(await bus.read(cfg.addr, 0, 8, wait(cfg.baud, 600)));
      if (id !== run) return;
      if (fails) status('on', port.label);
      fails = 0; push(v);
    } catch (e) {
      if (id !== run) return;
      fails++;
      if (e.code !== 'timeout') log('!!', e.message);
      if (fails >= 3) {
        show(null); recent = [];
        status('bad', e.message);
        hint('bad', 'ต่อ USB ได้ แต่ไม่ได้ค่าจากหัววัด ไปที่ตั้งค่าแล้วกดค้นหา address');
      }
    }
    await sleep(Math.max(100, cfg.poll - (Date.now() - t)));
  }
}
function push(v) {
  recent.push(v); if (recent.length > 6) recent.shift();
  show(v);
  if (cfg.auto && Date.now() - lastAuto >= cfg.auto * 60000) {
    if (v.moist < 1 && v.ec === 0) return;
    lastAuto = Date.now();
    add(v, load('soil.place', ''), 'บันทึกอัตโนมัติ');
  }
}
async function demo() {
  const id = ++run;
  $('connect').textContent = 'เชื่อมต่อหัววัด';
  status('demo', 'โหมดสาธิต ค่าจำลอง'); recent = [];
  for (let n = 0; id === run && cfg.demo; n++) {
    const w = Math.exp(-n / 3), j = a => (Math.random() - .5) * a;
    push({ temp: 27.3 + w * 2 + j(.1), moist: 35 - w * 9 + j(.4), ec: Math.round(412 - w * 160 + j(6)), ph: Math.round((6.4 + w * .6) * 10) / 10,
      n: Math.round(38 - w * 15), p: Math.round(52 - w * 20), k: Math.round(118 - w * 45), fert: Math.round(226 - w * 88) });
    await sleep(cfg.poll);
  }
}
async function wake() {
  if (!cfg.wake || !navigator.wakeLock || !port) return;
  try { lock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
$('connect').onclick = () => port ? drop() : connect();
$('status').onclick = () => port || busy ? go('settings') : connect();
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
if (navigator.usb) {
  navigator.usb.addEventListener('disconnect', e => { if (port && port.d === e.device) port.lost(e); });
  navigator.usb.addEventListener('connect', () => { if (!port && !cfg.demo && transport() === UsbPort) connect(true); });
}
if (navigator.serial) navigator.serial.addEventListener('disconnect', e => { if (port && port.p === e.target) port.lost(e); });

/* ---------- ค้นหา address / baud ---------- */
$('scan').onclick = async () => {
  if (!port) return $('scanMsg').textContent = 'เชื่อมต่อช่อง USB ที่หน้าหลักก่อน แล้วค่อยค้นหา';
  const id = ++run, p = port, b = bus, msg = $('scanMsg');
  $('scan').disabled = true;
  await sleep(wait(cfg.baud, 700));              // รอคำสั่งที่ค้างอยู่ให้จบ
  let hit = null;
  try {
    outer: for (const baud of [9600, 4800, 19200, 2400, 1200]) {
      await p.setBaud(baud);
      for (let a = 1; a <= 10; a++) {
        if (id !== run) break outer;
        msg.textContent = `กำลังลอง baud ${baud}, address ${a}`;
        try { await b.read(a, 0, 8, wait(baud, 150)); hit = { baud, addr: a }; break outer; } catch (e) { if (e.code !== 'timeout') throw e; }
      }
    }
    if (id === run) {
      if (hit) { Object.assign(cfg, hit); saveCfg(); fill(); msg.textContent = `พบหัววัดที่ baud ${hit.baud}, address ${hit.addr} บันทึกแล้ว`; }
      else { await p.setBaud(cfg.baud); msg.textContent = 'ไม่พบหัววัดที่ address 1–10 ตรวจสาย A/B และไฟเลี้ยง'; }
    }
  } catch (e) { msg.textContent = 'ค้นหาไม่สำเร็จ: ' + e.message; }
  $('scan').disabled = false;
  if (id === run && port === p) { fails = 0; loop(++run); }
};

/* ---------- พิกัดและเวลา ---------- */
function gps() {
  const s = $('gps').querySelector('span');
  if (!navigator.geolocation) return s.textContent = 'ไม่มีพิกัด';
  s.textContent = 'กำลังหาพิกัด…';
  navigator.geolocation.watchPosition(g => {
    pos = { lat: +g.coords.latitude.toFixed(6), lon: +g.coords.longitude.toFixed(6), acc: Math.round(g.coords.accuracy), t: Date.now() };
    s.textContent = `Lat ${pos.lat.toFixed(4)}, Lon ${pos.lon.toFixed(4)}`;
    if (!cfg.gps) { cfg.gps = true; saveCfg(); }
  }, e => { if (e.code === 1) { pos = null; cfg.gps = false; saveCfg(); s.textContent = 'ไม่ได้รับอนุญาตใช้พิกัด'; } else if (!pos) s.textContent = 'ยังหาพิกัดไม่ได้'; },
  { enableHighAccuracy: true, maximumAge: 10000 });
}
let gpsOn = false;
$('gps').onclick = () => { if (!gpsOn || !cfg.gps) { gpsOn = true; gps(); } };
const tick = () => $('clock').textContent = `${day(Date.now())} ${hm(Date.now())}`;
tick(); setInterval(tick, 5000);

/* ---------- บันทึก ---------- */
let held = null;
function add(v, place, memo) {
  const r = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: Date.now(), place, memo };
  for (const p of P) r[p.k] = +v[p.k].toFixed(p.d);
  if (pos && Date.now() - pos.t < 300000) Object.assign(r, { lat: pos.lat, lon: pos.lon, acc: pos.acc });
  if (cfg.demo) r.demo = 1;
  recs.unshift(r);
  if (!store('soil.recs', recs)) { recs.shift(); toast('พื้นที่เก็บข้อมูลเต็ม ส่งออก CSV แล้วลบรายการเก่า'); return false; }
  if (!$('history').hidden) history_();
  return true;
}
$('save').onclick = () => {
  held = now; if (!held) return;
  $('saveSum').textContent = `pH ${held.ph.toFixed(1)}, ชื้น ${held.moist.toFixed(1)}%, N ${held.n} P ${held.p} K ${held.k}` + (held.moist < 20 ? ' (ดินแห้ง ค่าธาตุอาหารและ pH ยังใช้ไม่ได้)' : steady() ? '' : ' (ค่ายังไม่นิ่ง)');
  $('place').value = load('soil.place', ''); $('memo').value = '';
  $('places').innerHTML = places().map(x => `<option value="${esc(x)}">`).join('');
  $('saveDlg').returnValue = ''; $('saveDlg').showModal();
};
/* Enter ในช่องกรอก = บันทึก (ปุ่มแรกในฟอร์มคือยกเลิก) */
for (const id of ['place', 'memo']) $(id).onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('saveOk').click(); } };
$('saveDlg').onclose = () => {
  if ($('saveDlg').returnValue !== 'ok' || !held) return;
  const pl = $('place').value.trim();
  store('soil.place', pl);
  if (add(held, pl, $('memo').value.trim())) toast('บันทึกแล้ว' + (pos ? ' พร้อมพิกัด' : ''), 'ดูประวัติ', () => go('history'));
};

/* ---------- ประวัติ ---------- */
const places = () => [...new Set(recs.map(r => r.place).filter(Boolean))];
const chosen = () => { const f = $('fPlace').value; return f ? recs.filter(r => r.place === f) : recs; };
$('fParam').innerHTML = P.map(p => `<option value="${p.k}">${p.k === 'ph' ? 'pH' : p.th}</option>`).join('');
$('fParam').value = 'ph';
function history_() {
  const keep = $('fPlace').value, all = places();
  $('fPlace').innerHTML = '<option value="">ทุกจุด</option>' + all.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
  $('fPlace').value = all.includes(keep) ? keep : '';
  const rs = chosen();
  $('csv').disabled = !rs.length;
  $('list').innerHTML = rs.length ? rs.slice(0, shown).map(r => `<article><div class="top"><div><h3>${esc(r.place || 'ไม่ระบุจุด')}${r.demo ? ' (สาธิต)' : ''}</h3><p>${day(r.t)} ${hm(r.t)}${r.lat != null ? ` · <a href="https://www.google.com/maps?q=${+r.lat},${+r.lon}" target="_blank" rel="noopener">แผนที่</a>` : ''}</p></div><button class="del" type="button" data-id="${esc(r.id)}">ลบ</button></div><dl>${P.map(p => `<div><dt>${{ temp: '°C', moist: 'ชื้น %', ec: 'EC', ph: 'pH', n: 'N', p: 'P', k: 'K', fert: 'Fertility' }[p.k]}</dt><dd>${(+r[p.k]).toFixed(p.d)}</dd></div>`).join('')}</dl>${r.memo ? `<p class="memo">${esc(r.memo)}</p>` : ''}</article>`).join('')
    : '<p class="empty">ยังไม่มีข้อมูล กด “บันทึกค่า” ที่หน้าหลักขณะวัด แล้วรายการจะมาอยู่ที่นี่</p>';
  $('more').hidden = rs.length <= shown;
  chart(rs);
}
function chart(all) {
  const box = $('chart'), p = P.find(x => x.k === $('fParam').value), rs = all.slice(0, 60).reverse();
  box.hidden = rs.length < 2; if (box.hidden) return;
  const W = box.clientWidth, H = 190, L = 46, R = 14, T = 16, B = 28, v = rs.map(r => r[p.k]);
  let lo = Math.min(...v), hi = Math.max(...v);
  const pad = Math.max((hi - lo) * .15, p.d ? .5 : 5); lo = Math.max(p.k === 'temp' ? -20 : 0, lo - pad); hi += pad;
  const x = i => L + i * (W - L - R) / (rs.length - 1), y = n => T + (hi - n) * (H - T - B) / (hi - lo);
  const g = [lo, (lo + hi) / 2, hi].map(n => `<line x1="${L}" x2="${W - R}" y1="${y(n)}" y2="${y(n)}" stroke="#2c3549"/><text x="${L - 8}" y="${y(n) + 4}" text-anchor="end">${n.toFixed(p.d)}</text>`).join('');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟ${p.th} ${rs.length} ครั้งล่าสุด">${g}<polyline points="${v.map((n, i) => x(i) + ',' + y(n)).join(' ')}" fill="none" stroke="#7dea1c" stroke-width="2.5"/>${v.map((n, i) => `<circle cx="${x(i)}" cy="${y(n)}" r="${rs.length > 30 ? 2 : 4}" fill="#7dea1c"/>`).join('')}<text x="${L}" y="${H - 6}">${day(rs[0].t)} ${hm(rs[0].t)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${day(rs.at(-1).t)} ${hm(rs.at(-1).t)}</text></svg>`;
}
$('fPlace').onchange = () => { shown = 50; history_(); };
$('fParam').onchange = () => chart(chosen());
$('more').onclick = () => { shown += 50; history_(); };
addEventListener('resize', () => { if (!$('history').hidden) chart(chosen()); });
$('list').onclick = e => {
  const b = e.target.closest('.del'); if (!b) return;
  const i = recs.findIndex(r => r.id === b.dataset.id); if (i < 0) return;
  const [r] = recs.splice(i, 1);
  store('soil.recs', recs); history_();
  toast('ลบแล้ว', 'เลิกทำ', () => { recs.push(r); recs.sort((a, b) => b.t - a.t); store('soil.recs', recs); history_(); });
};
$('csv').onclick = () => {
  /* กันข้อความที่ขึ้นต้นด้วย = + - @ ไม่ให้ Excel ตีความเป็นสูตร */
  const q = s => { s = String(s ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const head = ['วันที่', 'เวลา', 'จุดวัด', ...P.map(p => p.k === 'ph' ? 'pH' : `${p.th} (${p.u})`), 'ละติจูด', 'ลองจิจูด', 'ความแม่นยำ (ม.)', 'หมายเหตุ', 'ชนิดข้อมูล'];
  const rows = chosen().map(r => [q(day(r.t)), q(hm(r.t)), q(r.place), ...P.map(p => r[p.k]), r.lat ?? '', r.lon ?? '', r.acc ?? '', q(r.memo), r.demo ? 'สาธิต' : 'วัดจริง'].join(','));
  const a = document.createElement('a'), d = new Date();
  a.href = URL.createObjectURL(new Blob(['\ufeff' + [head.map(q).join(','), ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `soil_${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

/* ---------- ตั้งค่า ---------- */
function fill() {
  $('sMode').value = cfg.mode; $('sBaud').value = cfg.baud; $('sAddr').value = cfg.addr; $('sPoll').value = cfg.poll;
  $('sAuto').value = cfg.auto; $('sWake').checked = cfg.wake; $('sDemo').checked = cfg.demo;
  $('log').textContent = lines.join('\n');
}
const on = (id, fn) => $(id).onchange = async e => { await fn(e.target); saveCfg(); };
on('sMode', async t => { cfg.mode = t.value; if (port) await drop(); else if (!cfg.demo) idle(); });
on('sBaud', async t => { cfg.baud = +t.value; if (port) { try { await port.setBaud(cfg.baud); } catch (e) { drop('เปลี่ยน baud ไม่สำเร็จ เชื่อมต่อใหม่'); } } });
on('sAddr', t => { cfg.addr = Math.min(254, Math.max(1, Math.round(+t.value) || 1)); t.value = cfg.addr; });
on('sPoll', t => { cfg.poll = +t.value; recent = []; });
on('sAuto', t => { cfg.auto = +t.value; lastAuto = Date.now(); });
on('sWake', t => { cfg.wake = t.checked; if (cfg.wake) wake(); else if (lock) { lock.release().catch(() => {}); lock = null; } });
on('sDemo', async t => { cfg.demo = t.checked; if (cfg.demo) { if (port) await drop(); demo(); } else { run++; idle(); } });
$('copyLog').onclick = () => navigator.clipboard.writeText(lines.join('\n')).then(() => toast('คัดลอกแล้ว'), () => toast('คัดลอกไม่ได้'));
$('about').textContent = 'ข้อมูลเก็บในเบราว์เซอร์ของเครื่องนี้เท่านั้น ส่งออก CSV เก็บไว้ก่อนล้างข้อมูลเบราว์เซอร์ ช่อง Fertility คือรีจิสเตอร์ที่ 7 ซึ่งคู่มือเรียกว่า salinity';

function go(v) {
  for (const m of document.querySelectorAll('.view')) m.hidden = m.id !== v;
  for (const b of document.querySelectorAll('nav button')) b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  if (v === 'history') history_();
  if (v === 'settings') fill();
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) go(b.dataset.v); };

fill();
lastAuto = Date.now();
if (cfg.gps) { gpsOn = true; gps(); }
if (cfg.demo) demo(); else { idle(); connect(true); }
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}
