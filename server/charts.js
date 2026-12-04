// Pie charts as PNG pictures, drawn here without any library or browser (the Excel library cannot draw native charts).
// The circle is drawn at 3x size and averaged down, which gives smooth edges. Labels are not drawn: the Excel sheet carries
// the legend (name, count, share) in cells next to each picture.
'use strict';
const zlib = require('zlib');

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

// rgb: Buffer of width * height * 3 bytes
function encodePng(width, height, rgb) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) { raw[y * stride] = 0; rgb.copy(raw, y * stride + 1, y * width * 3, (y + 1) * width * 3); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2; // 8 bits, RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// segments: [{ value, color: [r, g, b] }]; the first slice starts at 12 o'clock and they run clockwise.
function pie(segments, { width = 330, height = 230, scale = 3, hole = 0 } = {}) {
  const total = segments.reduce((a, s) => a + Math.max(0, s.value), 0);
  const TAU = Math.PI * 2;
  const slices = [];
  let acc = 0;
  for (const s of segments) { const v = Math.max(0, s.value); if (v > 0) slices.push({ from: (acc / total) * TAU, to: ((acc + v) / total) * TAU, color: s.color }); acc += v; }
  const R = Math.min(width, height) / 2 - 8;
  const cx = width / 2; const cy = height / 2;
  const rgb = Buffer.alloc(width * height * 3, 255);
  const gap = slices.length > 1 ? 1.1 : 0; // white line between slices, in pixels
  const SAMPLES = scale * scale;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      let r = 0; let g = 0; let b = 0;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const dx = px + (sx + 0.5) / scale - cx; const dy = py + (sy + 0.5) / scale - cy;
          const rad = Math.hypot(dx, dy);
          let c = [255, 255, 255];
          if (rad <= R && rad >= hole) {
            if (!total) c = [226, 232, 240];
            else {
              const a = (Math.atan2(dx, -dy) + TAU) % TAU;
              const sl = slices.find((x) => a >= x.from && a < x.to) || slices[slices.length - 1];
              c = sl.color;
              if (gap) { const dEdge = Math.min(...slices.map((x) => Math.min(Math.abs(a - x.from), TAU - Math.abs(a - x.from)))) * rad; if (dEdge < gap / 2) c = [255, 255, 255]; }
            }
          }
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      const o = (py * width + px) * 3;
      rgb[o] = Math.round(r / SAMPLES); rgb[o + 1] = Math.round(g / SAMPLES); rgb[o + 2] = Math.round(b / SAMPLES);
    }
  }
  return encodePng(width, height, rgb);
}

module.exports = { pie, encodePng };
