// Rasterises the Vellum icon to PNG without native deps: node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function crc32(buf) {
  let c, crc = ~0;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
function render(size, { full = false } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4; // supersampling
  const c1 = [0x8b, 0x7c, 0xf6], c2 = [0x4f, 0x46, 0xe5];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const u = ((x + (sx + .5) / S) / size) * 64, v = ((y + (sy + .5) / S) / size) * 64;
      const rad = full ? 0 : 15;
      const qx = Math.max(rad - u, 0, u - (64 - rad)), qy = Math.max(rad - v, 0, v - (64 - rad));
      if (Math.hypot(qx, qy) > rad) continue;
      const t = (u + v) / 128;
      let col = c1.map((c, i) => c + (c2[i] - c) * t);
      // the V is scaled down for maskable safe zone when full-bleed
      const k = full ? 0.78 : 1, o = 32 * (1 - k);
      const d = Math.min(segDist(u, v, o + 20 * k, o + 20 * k, o + 32 * k, o + 46 * k), segDist(u, v, o + 32 * k, o + 46 * k, o + 44 * k, o + 20 * k));
      if (d < 3 * k) col = [255, 255, 255];
      r += col[0]; g += col[1]; b += col[2]; a += 255;
    }
    const n = S * S, i = (y * size + x) * 4, cov = a / n / 255;
    buf[i] = cov ? r / (a / 255) : 0; buf[i + 1] = cov ? g / (a / 255) : 0; buf[i + 2] = cov ? b / (a / 255) : 0; buf[i + 3] = a / n;
  }
  return png(size, size, buf);
}
writeFileSync('web/public/icon-192.png', render(192));
writeFileSync('web/public/icon-512.png', render(512, { full: true }));
console.log('icons written');
