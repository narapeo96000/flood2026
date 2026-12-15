// สร้างไอคอน PNG (หยดน้ำสีขาวบนพื้นน้ำเงิน) โดยไม่ต้องใช้ไลบรารีภายนอก
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      // supersample 4x4
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const p = pixel((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size);
        for (let i = 0; i < 4; i++) acc[i] += p[i];
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      for (let i = 0; i < 4; i++) raw[o + i] = Math.round(acc[i] / 16);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BLUE = [11, 79, 138, 255], WHITE = [255, 255, 255, 255], RED = [198, 40, 40, 255], NONE = [0, 0, 0, 0];
// หยดน้ำ: วงกลมด้านล่าง + สามเหลี่ยมโค้งด้านบน ; scale = สัดส่วนขนาด (maskable ต้องเล็กลงให้อยู่ใน safe zone)
function drop(u, v, scale) {
  const cx = 0.5, cy = 0.5 + 0.06 * scale, r = 0.18 * scale, top = cy - 0.4 * scale;
  const dx = u - cx, dy = v - cy;
  if (dx * dx + dy * dy <= r * r) return true;
  if (v >= top && v <= cy) { const t = (v - top) / (cy - top); const half = r * Math.pow(t, 1.4); return Math.abs(dx) <= half; }
  return false;
}
function wave(u, v, scale) {
  const y = 0.5 + 0.33 * scale + 0.02 * Math.sin(u * Math.PI * 6);
  return Math.abs(v - y) < 0.022 * scale && u > 0.5 - 0.3 * scale && u < 0.5 + 0.3 * scale;
}
function icon(maskable) {
  const scale = maskable ? 0.72 : 1;
  return (u, v) => {
    if (!maskable) { // มุมโค้ง
      const r = 0.2, qx = Math.max(Math.abs(u - 0.5) - (0.5 - r), 0), qy = Math.max(Math.abs(v - 0.5) - (0.5 - r), 0);
      if (qx * qx + qy * qy > r * r) return NONE;
    }
    if (wave(u, v, scale)) return RED;
    return drop(u, v, scale) ? WHITE : BLUE;
  };
}
writeFileSync('public/icons/icon-192.png', png(192, icon(false)));
writeFileSync('public/icons/icon-512.png', png(512, icon(false)));
writeFileSync('public/icons/maskable-512.png', png(512, icon(true)));
writeFileSync('public/icons/apple-touch-icon.png', png(180, icon(true)));
writeFileSync('public/icons/badge-96.png', png(96, (u, v) => (drop(u, v, 1.1) ? WHITE : NONE)));
console.log('icons ok');
