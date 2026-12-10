'use strict';

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const path = require('node:path');
const __dirname = path.dirname(__filename);
const fs = require('node:fs');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const ENGINE_OUT = path.join(EXT_DIR, 'engine');
const ICONS_OUT = path.join(EXT_DIR, 'icons');

function findLiteSingleFiles() {
  const stockfishPkg = require('stockfish');
  const mainJs = stockfishPkg.findEngine('lite-single');
  if (!mainJs || !fs.existsSync(mainJs)) {
    throw new Error('Could not locate Stockfish lite-single engine JS via require("stockfish").findEngine("lite-single")');
  }
  const dir = path.dirname(mainJs);
  const basePrefix = path.basename(mainJs, '.js');
  const allEntries = fs.readdirSync(dir);
  const matched = allEntries.filter((name) => name === basePrefix + '.js' || (name.startsWith(basePrefix) && name.endsWith('.wasm')));
  if (!matched.some((name) => name.endsWith('.wasm'))) {
    throw new Error(`No .wasm file found next to ${mainJs}`);
  }
  return matched.map((name) => path.join(dir, name));
}

function copyEngineFiles() {
  fs.mkdirSync(ENGINE_OUT, { recursive: true });
  const files = findLiteSingleFiles();
  for (const src of files) {
    const dest = path.join(ENGINE_OUT, path.basename(src));
    fs.copyFileSync(src, dest);
  }
  return files.map((f) => path.basename(f));
}

// Pure-Node PNG generator (RGBA)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    const alpha = a / 255;
    const inv = 1 - alpha;
    rgba[idx] = Math.round(r * alpha + rgba[idx] * inv);
    rgba[idx + 1] = Math.round(g * alpha + rgba[idx + 1] * inv);
    rgba[idx + 2] = Math.round(b * alpha + rgba[idx + 2] * inv);
    rgba[idx + 3] = Math.min(255, Math.round(a + rgba[idx + 3] * inv));
  };

  const radius = size * 0.22;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Rounded square mask
      const dx = Math.max(0, Math.abs(x - (size - 1) / 2) - ((size - 1) / 2 - radius));
      const dy = Math.max(0, Math.abs(y - (size - 1) / 2) - ((size - 1) / 2 - radius));
      const dist = Math.hypot(dx, dy);
      if (dist <= radius + 0.6) {
        const edgeAlpha = dist > radius - 0.5 ? Math.max(0, Math.min(1, radius + 0.6 - dist)) : 1;
        const grad = (x + y) / (2 * size);
        const bgR = Math.round(11 + grad * 10);
        const bgG = Math.round(16 + grad * 18);
        const bgB = Math.round(24 + grad * 22);
        setPixel(x, y, bgR, bgG, bgB, Math.round(255 * edgeAlpha));
      }
    }
  }

  // Draw stylized crown/arrow emblem in neon green (#00e676) & cyan (#00b0ff)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      // Subtle neon border ring
      const bx = Math.min(nx, 1 - nx);
      const by = Math.min(ny, 1 - ny);
      const border = Math.min(bx, by);
      if (border >= 0.04 && border <= 0.085) {
        setPixel(x, y, 0, 230, 118, 120);
      }

      // Base pedestal
      if (ny >= 0.72 && ny <= 0.81 && nx >= 0.24 && nx <= 0.76) {
        setPixel(x, y, 0, 230, 118, 255);
      }

      // Three-peak chess crown / arrow
      const leftPeak = nx >= 0.24 && nx <= 0.44 && ny <= 0.70 && ny >= 0.36 + Math.abs(nx - 0.30) * 1.4;
      const midPeak = nx >= 0.37 && nx <= 0.63 && ny <= 0.70 && ny >= 0.21 + Math.abs(nx - 0.50) * 2.1;
      const rightPeak = nx >= 0.56 && nx <= 0.76 && ny <= 0.70 && ny >= 0.36 + Math.abs(nx - 0.70) * 1.4;

      if (midPeak) {
        setPixel(x, y, 0, 230, 118, 255);
      } else if (leftPeak || rightPeak) {
        setPixel(x, y, 0, 176, 255, 245);
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function generateIcons() {
  fs.mkdirSync(ICONS_OUT, { recursive: true });
  const sizes = [16, 48, 128];
  const created = [];
  for (const s of sizes) {
    const outPath = path.join(ICONS_OUT, `icon${s}.png`);
    fs.writeFileSync(outPath, drawIcon(s));
    created.push(`icon${s}.png`);
  }
  return created;
}

function validateManifest() {
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);

  const refs = [];
  if (manifest.background && manifest.background.service_worker) {
    refs.push(manifest.background.service_worker);
  }
  if (manifest.action && manifest.action.default_popup) {
    refs.push(manifest.action.default_popup);
  }
  if (manifest.side_panel && manifest.side_panel.default_path) {
    refs.push(manifest.side_panel.default_path);
  }
  if (manifest.action && manifest.action.default_icon) {
    refs.push(...Object.values(manifest.action.default_icon));
  }
  if (manifest.icons) {
    refs.push(...Object.values(manifest.icons));
  }
  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (Array.isArray(cs.js)) refs.push(...cs.js);
      if (Array.isArray(cs.css)) refs.push(...cs.css);
    }
  }

  const missing = [];
  for (const rel of refs) {
    const full = path.join(EXT_DIR, rel);
    if (!fs.existsSync(full)) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    throw new Error('Manifest references missing files:\n - ' + missing.join('\n - '));
  }
  return { manifest, checkedCount: refs.length };
}

function main() {
  const engineFiles = copyEngineFiles();
  const icons = generateIcons();
  const { checkedCount } = validateManifest();
  console.log('[build] Engine copied:', engineFiles.join(', '));
  console.log('[build] Icons generated:', icons.join(', '));
  console.log(`[build] Manifest validated (${checkedCount} referenced files verified).`);
}

main();
