/* การสื่อสารกับตัวแปลง USB–RS485
   - UsbPort    : WebUSB + ไดรเวอร์ชิป CH34x / CP210x / FTDI / PL2303 / CDC (ใช้บน Android)
   - SerialPort_: Web Serial (ใช้บนคอมพิวเตอร์ หรือ Android รุ่นใหม่กับชิป CDC)
   ลำดับคำสั่งตั้งชิปอ้างอิงโครงการ usb-serial-for-android (MIT) */

class BasePort {
  constructor() { this.onData = null; this.onLost = null; this.closed = false; }
  lost(e) { if (!this.closed) { this.closed = true; this.onLost && this.onLost(e); } }
}

/* ---------- ไดรเวอร์แต่ละชิป ---------- */
const vOut = (d, request, value, index = 0, data, recipient = 'device', requestType = 'vendor') =>
  d.controlTransferOut({ requestType, recipient, request, value: value & 0xffff, index: index & 0xffff }, data)
    .then(r => { if (r.status !== 'ok') throw new Error('USB control ' + r.status); });
const vIn = (d, request, value, index, length) =>
  d.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value, index }, length)
    .then(r => { if (r.status !== 'ok') throw new Error('USB control ' + r.status); return r.data; });

function lineCoding(baud) {           // 8 data bits, no parity, 1 stop bit
  const b = new Uint8Array(7);
  new DataView(b.buffer).setUint32(0, baud, true);
  b[6] = 8;
  return b;
}
function ch34xBaud(baud) {
  let factor = Math.floor(1532620800 / baud), divisor = 3;
  while (factor > 0xfff0 && divisor > 0) { factor >>= 3; divisor--; }
  factor = 0x10000 - factor;
  divisor |= 0x80;
  return [(factor & 0xff00) | divisor, factor & 0xff];
}
function ftdiBaud(baud) {
  let div = (Math.floor(48000000 / baud) + 1) >> 1;
  const sub = div & 7; div >>= 3;
  const [hi, idx] = [[0, 0], [0xc000, 0], [0x8000, 0], [0, 1], [0x4000, 0], [0x4000, 1], [0x8000, 1], [0xc000, 1]][sub];
  return [div | hi, idx];
}

const CHIPS = {
  ch34x: {
    name: 'CH340/CH341',
    async open(d) {
      await vIn(d, 0x5f, 0, 0, 2);
      await vOut(d, 0xa1, 0, 0);
      await this.baud(d, 9600);
      await vIn(d, 0x95, 0x2518, 0, 2);
      await vOut(d, 0x9a, 0x2518, 0xc3);          // เปิด RX+TX, 8N1
      await vIn(d, 0x95, 0x0706, 0, 2);
      await vOut(d, 0xa1, 0x501f, 0xd90a);
      await this.baud(d, 9600);
      await vOut(d, 0xa4, ~0x60, 0);              // DTR, RTS
    },
    async baud(d, b) {
      const [v1, v2] = ch34xBaud(b);
      await vOut(d, 0x9a, 0x1312, v1);
      await vOut(d, 0x9a, 0x0f2c, v2);
    }
  },
  cp210x: {
    name: 'CP210x',
    async open(d, i) {
      await vOut(d, 0x00, 1, i, undefined, 'interface');
      await vOut(d, 0x03, 0x0800, i, undefined, 'interface');
      await vOut(d, 0x07, 0x0303, i, undefined, 'interface');
    },
    async baud(d, b, i) {
      const x = new Uint8Array(4);
      new DataView(x.buffer).setUint32(0, b, true);
      await vOut(d, 0x1e, 0, i, x, 'interface');
    }
  },
  ftdi: {
    name: 'FTDI',
    header: 2,                                    // ทุกแพ็กเก็ตมีไบต์สถานะนำหน้า 2 ไบต์
    async open(d, i) {
      const p = i + 1;
      await vOut(d, 0, 0, p);
      await vOut(d, 4, 8, p);
      await vOut(d, 2, 0, p);
      await vOut(d, 1, 0x0303, p);
      await vOut(d, 9, 16, p);
    },
    async baud(d, b, i) {
      const [v, x] = ftdiBaud(b);
      const multi = d.configuration.interfaces.length > 1 || d.deviceVersionMajor >= 7;
      await vOut(d, 3, v, multi ? (x << 8) | (i + 1) : x);
    }
  },
  pl2303: {
    name: 'PL2303',
    async open(d) {
      let hxn = false;
      if (d.usbVersionMajor >= 2) { try { await vIn(d, 1, 0x8080, 0, 1); } catch (e) { hxn = true; } }
      if (!hxn) {
        const r = v => vIn(d, 1, v, 0, 1), w = (v, x) => vOut(d, 1, v, x);
        await r(0x8484); await w(0x0404, 0); await r(0x8484); await r(0x8383);
        await r(0x8484); await w(0x0404, 1); await r(0x8484); await r(0x8383);
        await w(0, 1); await w(1, 0); await w(2, 0x44);
      }
      await vOut(d, 0x22, 3, 0, undefined, 'interface', 'class');
    },
    baud: (d, b) => vOut(d, 0x20, 0, 0, lineCoding(b), 'interface', 'class')
  },
  cdc: {
    name: 'USB CDC',
    open: (d, i, c) => vOut(d, 0x22, 3, c, undefined, 'interface', 'class'),
    baud: (d, b, i, c) => vOut(d, 0x20, 0, c, lineCoding(b), 'interface', 'class')
  }
};

function chipOf(d) {
  if (d.vendorId === 0x1a86 && [0x7523, 0x5523, 0x7522, 0xe523, 0x5512].includes(d.productId)) return 'ch34x';
  if (d.vendorId === 0x4348 && d.productId === 0x5523) return 'ch34x';
  if (d.vendorId === 0x10c4) return 'cp210x';
  if (d.vendorId === 0x0403) return 'ftdi';
  if (d.vendorId === 0x067b) return 'pl2303';
  if ((d.configurations || []).some(c => c.interfaces.some(i => i.alternates[0].interfaceClass === 10))) return 'cdc';
  return null;
}

class UsbPort extends BasePort {
  static supported() { return !!navigator.usb; }
  static pick() { return navigator.usb.requestDevice({ filters: [] }); }
  static async known() { return (await navigator.usb.getDevices()).find(chipOf); }

  constructor(device) { super(); this.d = device; }

  async open(baud) {
    const d = this.d, key = chipOf(d);
    const hex = n => n.toString(16).padStart(4, '0');
    if (!key) throw Object.assign(new Error(`ชิป USB ${hex(d.vendorId)}:${hex(d.productId)} ยังไม่รองรับ`), { code: 'chip' });
    this.chip = CHIPS[key];
    this.label = `${this.chip.name} (${hex(d.vendorId)}:${hex(d.productId)})`;
    await d.open();
    try {
      if (!d.configuration) await d.selectConfiguration(d.configurations[0].configurationValue);
      const alt = i => i.alternates[0];
      const bulk = (i, dir) => alt(i).endpoints.find(e => e.type === 'bulk' && e.direction === dir);
      const ifs = d.configuration.interfaces;
      const data = ifs.find(i => bulk(i, 'in') && bulk(i, 'out'));
      if (!data) throw new Error('ไม่พบช่องรับส่งข้อมูลในอุปกรณ์ USB');
      this.i = data.interfaceNumber;
      this.c = this.i;
      if (key === 'cdc') {
        const ctl = ifs.find(i => alt(i).interfaceClass === 2);
        if (ctl) { this.c = ctl.interfaceNumber; await d.claimInterface(this.c); }
      }
      if (key !== 'cdc' || this.c !== this.i) await d.claimInterface(this.i);
      this.in = bulk(data, 'in'); this.out = bulk(data, 'out');
      await this.chip.open(d, this.i, this.c);
      await this.setBaud(baud);
    } catch (e) {
      try { await d.close(); } catch (_) {}
      throw e;
    }
    this.loop();
  }
  setBaud(b) { return this.chip.baud(this.d, b, this.i, this.c); }

  async loop() {
    const size = this.in.packetSize, skip = this.chip.header || 0;
    let errors = 0;
    while (!this.closed) {
      try {
        const r = await this.d.transferIn(this.in.endpointNumber, size);
        if (r.status === 'stall') { await this.d.clearHalt('in', this.in.endpointNumber); continue; }
        errors = 0;
        if (r.data && r.data.byteLength > skip)
          this.onData && this.onData(new Uint8Array(r.data.buffer, r.data.byteOffset + skip, r.data.byteLength - skip));
      } catch (e) {
        if (this.closed) return;
        if (e.name === 'NotFoundError' || ++errors > 3) return this.lost(e);
        await new Promise(f => setTimeout(f, 50));
      }
    }
  }
  async write(bytes) {
    const r = await this.d.transferOut(this.out.endpointNumber, bytes);
    if (r.status !== 'ok') throw new Error('ส่งข้อมูลไม่สำเร็จ: ' + r.status);
  }
  async close() { this.closed = true; try { await this.d.close(); } catch (e) {} }
}

class SerialPort_ extends BasePort {
  static supported() { return !!navigator.serial; }
  static pick() { return navigator.serial.requestPort(); }
  static async known() { return (await navigator.serial.getPorts())[0]; }

  constructor(port) { super(); this.p = port; this.label = 'Web Serial'; }
  async open(baud) {
    await this.p.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none' });
    this.gone = false;
    this.w = this.p.writable.getWriter();
    this.done = this.loop();
  }
  async loop() {
    while (this.p.readable && !this.gone) {
      this.r = this.p.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.r.read();
          if (done) break;
          this.onData && this.onData(value);
        }
      } catch (e) {
        if (!this.p.readable) { this.r.releaseLock(); return this.lost(e); }
      }
      this.r.releaseLock();
    }
  }
  async shut() {
    this.gone = true;
    try { await this.r.cancel(); } catch (e) {}
    await this.done;
    try { this.w.releaseLock(); await this.p.close(); } catch (e) {}
  }
  async setBaud(b) { await this.shut(); await this.open(b); }
  write(bytes) { return this.w.write(bytes); }
  async close() { this.closed = true; await this.shut(); }
}

/* ---------- Modbus RTU ---------- */
function crc16(b) {
  let c = 0xffff;
  for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xa001 : c >> 1; }
  return c;
}
function readFrame(addr, start, count) {
  const f = [addr, 3, start >> 8, start & 255, count >> 8, count & 255], c = crc16(f);
  return new Uint8Array([...f, c & 255, c >> 8]);
}
/* หาเฟรมตอบกลับที่ CRC ถูกต้องในบัฟเฟอร์ (ข้ามเสียงรบกวนและ echo ของตัวแปลงบางรุ่น) */
function findReply(buf, addr, count) {
  const n = count * 2, len = n + 5;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== addr) continue;
    if (buf[i + 1] === 0x83 && i + 5 <= buf.length && crc16(buf.slice(i, i + 5)) === 0) return { error: buf[i + 2] };
    if (buf[i + 1] === 3 && buf[i + 2] === n && i + len <= buf.length && crc16(buf.slice(i, i + len)) === 0)
      return { regs: Array.from({ length: count }, (_, k) => (buf[i + 3 + k * 2] << 8) | buf[i + 4 + k * 2]) };
  }
  return null;
}
/* รีจิสเตอร์ 0–7 ตามคู่มือ RS485 8-in-1 */
function decode(r) {
  return {
    moist: r[0] / 10,
    temp: (r[1] > 32767 ? r[1] - 65536 : r[1]) / 10,
    ec: r[2], ph: r[3] / 10, n: r[4], p: r[5], k: r[6], fert: r[7]
  };
}

class Modbus {
  constructor(port, log) {
    this.port = port; this.log = log || (() => {}); this.buf = []; this.wait = null;
    port.onData = d => {
      this.buf.push(...d);
      if (this.buf.length > 512) this.buf = this.buf.slice(-256);
      this.wait && this.wait();
    };
  }
  async read(addr, start, count, timeout) {
    this.buf = [];
    const tx = readFrame(addr, start, count);
    this.log('TX', tx);
    await this.port.write(tx);
    const reply = await new Promise(res => {
      const t = setTimeout(() => { this.wait = null; res(null); }, timeout);
      this.wait = () => {
        const f = findReply(this.buf, addr, count);
        if (f) { clearTimeout(t); this.wait = null; res(f); }
      };
      this.wait();
    });
    this.log('RX', this.buf);
    const echo = this.buf.length === tx.length && tx.every((x, i) => x === this.buf[i]);   // ตัวแปลงบางรุ่นสะท้อนคำสั่งกลับ
    if (!reply) throw Object.assign(new Error(this.buf.length && !echo ? 'ข้อมูลที่ได้รับไม่ถูกต้อง (CRC)' : 'หัววัดไม่ตอบ'), { code: 'timeout' });
    if (reply.error) throw Object.assign(new Error('หัววัดแจ้งข้อผิดพลาดรหัส ' + reply.error), { code: 'modbus' });
    return reply.regs;
  }
}
if (typeof module !== 'undefined') module.exports = { crc16, readFrame, findReply, decode, ch34xBaud, ftdiBaud };
