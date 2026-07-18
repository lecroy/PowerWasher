// Procedural placeholder buoy: generates assets/models/subjects/buoy/buoy.glb.
//
// Stand-in for the Tripo/Blender-generated "Old Red" until an API key is
// available — but a legitimate subject in its own right: lathe geometry with a
// clean cylindrical unwrap and an embedded painted PNG atlas, built to pass
// tools/validate-glb.mjs so the whole acceptance pipeline is exercised for
// real. Regenerate with: node tools/make-buoy.mjs
import zlib from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..', 'assets', 'models', 'subjects', 'buoy',
);

// ── PNG encoder (real, decodable — zlib + CRC32, RGB8) ──────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  dv.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

function encodePNG(width, height, rgb) {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // color type: truecolor RGB
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0; // filter: none
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (1 + width * 3) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(idat)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const p of parts) { out.set(p, cursor); cursor += p.length; }
  return out;
}

// ── Profile (Catmull-Rom through control points; r, y in meters) ────────────

const CONTROL = [
  [0.00, 0.00],  // bottom pole
  [0.16, 0.00],
  [0.24, 0.06],
  [0.30, 0.16],
  [0.35, 0.34],  // hull bulge — widest point (0.7 m diameter)
  [0.345, 0.50],
  [0.28, 0.62],
  [0.20, 0.72],
  [0.155, 0.82],
  [0.14, 0.92],
  [0.15, 1.00],
  [0.105, 1.06],
  [0.12, 1.14],  // lamp housing
  [0.135, 1.22],
  [0.10, 1.30],
  [0.06, 1.36],
  [0.00, 1.40],  // top pole
];

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function sampleProfile(samplesPerSpan = 2) {
  const pts = [];
  for (let i = 0; i < CONTROL.length - 1; i++) {
    const p0 = CONTROL[Math.max(0, i - 1)];
    const p1 = CONTROL[i];
    const p2 = CONTROL[i + 1];
    const p3 = CONTROL[Math.min(CONTROL.length - 1, i + 2)];
    const spans = i === 0 || i === CONTROL.length - 2 ? 1 : samplesPerSpan;
    for (let s = 0; s < spans; s++) {
      const t = s / spans;
      pts.push([
        Math.max(0, catmullRom(p0[0], p1[0], p2[0], p3[0], t)),
        catmullRom(p0[1], p1[1], p2[1], p3[1], t),
      ]);
    }
  }
  pts.push(CONTROL[CONTROL.length - 1].slice());
  // v = normalized arc length, so texel rows spread evenly over the surface.
  const arc = [0];
  for (let i = 1; i < pts.length; i++) {
    arc.push(arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = arc[arc.length - 1];
  return pts.map(([r, y], i) => ({ r, y, v: arc[i] / total }));
}

// ── Texture: paint bands keyed to profile height ─────────────────────────────

const BANDS = [
  { yMax: 0.16, color: [46, 44, 50] },     // charcoal skirt
  { yMax: 0.34, color: [122, 66, 44] },    // rust waterline ring
  { yMax: 0.60, color: [214, 58, 48] },    // hull red
  { yMax: 0.72, color: [244, 240, 224] },  // cream band
  { yMax: 0.92, color: [214, 58, 48] },    // red
  { yMax: 1.06, color: [244, 240, 224] },  // cream band
  { yMax: 1.13, color: [52, 50, 56] },     // cage base
  { yMax: 1.23, color: [255, 194, 66] },   // amber lamp window
  { yMax: 1.31, color: [52, 50, 56] },     // cage top
  { yMax: 1.41, color: [214, 58, 48] },    // red cap
];

function hash2(x, y) {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

function paintTexture(size, profile) {
  // Invert v → profile y via the arc table so bands land on real heights.
  const yForV = (v) => {
    for (let i = 1; i < profile.length; i++) {
      if (profile[i].v >= v) {
        const a = profile[i - 1];
        const b = profile[i];
        const t = (v - a.v) / Math.max(1e-6, b.v - a.v);
        return a.y + (b.y - a.y) * t;
      }
    }
    return profile[profile.length - 1].y;
  };
  const rgb = new Uint8Array(size * size * 3);
  for (let row = 0; row < size; row++) {
    // glTF samples v=0 at the image's top row (flipY=false).
    const v = row / (size - 1);
    const y = yForV(v);
    const band = BANDS.find((b) => y <= b.yMax) ?? BANDS[BANDS.length - 1];
    for (let col = 0; col < size; col++) {
      // Subtle speckle so the clean reveal has some life to it.
      const n = (hash2(col * 0.7, row * 0.7) - 0.5) * 18;
      const idx = (row * size + col) * 3;
      rgb[idx] = Math.max(0, Math.min(255, band.color[0] + n));
      rgb[idx + 1] = Math.max(0, Math.min(255, band.color[1] + n));
      rgb[idx + 2] = Math.max(0, Math.min(255, band.color[2] + n));
    }
  }
  return encodePNG(size, size, rgb);
}

// ── Lathe geometry with duplicated seam column ───────────────────────────────

function lathe(profile, segments) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const ringSize = segments + 1;

  for (let p = 0; p < profile.length; p++) {
    const { r, y, v } = profile[p];
    // Profile tangent → surface normal (2D, rotated around Y).
    const prev = profile[Math.max(0, p - 1)];
    const next = profile[Math.min(profile.length - 1, p + 1)];
    const ty = next.y - prev.y;
    const tr = next.r - prev.r;
    const len = Math.hypot(ty, tr) || 1;
    const nr = ty / len;
    const nyC = -tr / len;
    for (let s = 0; s <= segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      positions.push(r * cos, y, r * sin);
      normals.push(nr * cos, nyC, nr * sin);
      // 1-u keeps UV-space winding aligned with the 3D winding, so the
      // validator's inverted-UV warning stays meaningful for real assets.
      uvs.push(1 - s / segments, v);
    }
  }
  for (let p = 0; p < profile.length - 1; p++) {
    for (let s = 0; s < segments; s++) {
      const a = p * ringSize + s;
      const b = a + 1;
      const c = a + ringSize;
      const d = c + 1;
      const topPole = profile[p].r === 0;
      const bottomPole = profile[p + 1].r === 0;
      if (!topPole) indices.push(a, c, b);
      if (!bottomPole && !topPole) indices.push(b, c, d);
      if (topPole) indices.push(a, c, d); // fan from the degenerate ring
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

// ── GLB assembly ──────────────────────────────────────────────────────────────

function buildGLB(geo, pngBytes) {
  const bufferViews = [];
  const accessors = [];
  const binParts = [];
  let binLen = 0;

  const addBufferView = (bytes) => {
    const pad = (4 - (binLen % 4)) % 4;
    if (pad) { binParts.push(new Uint8Array(pad)); binLen += pad; }
    bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: bytes.byteLength });
    binParts.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    binLen += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const addAccessor = (arr, type, componentType, extra = {}) => {
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    accessors.push({
      bufferView: addBufferView(arr),
      componentType,
      count: arr.length / comps,
      type,
      ...extra,
    });
    return accessors.length - 1;
  };

  let minP = [Infinity, Infinity, Infinity];
  let maxP = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < geo.positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      minP[a] = Math.min(minP[a], geo.positions[i + a]);
      maxP[a] = Math.max(maxP[a], geo.positions[i + a]);
    }
  }

  const posAcc = addAccessor(geo.positions, 'VEC3', 5126, { min: minP, max: maxP });
  const nrmAcc = addAccessor(geo.normals, 'VEC3', 5126);
  const uvAcc = addAccessor(geo.uvs, 'VEC2', 5126);
  const idxAcc = addAccessor(geo.indices, 'SCALAR', 5125);
  const imgView = addBufferView(pngBytes);

  const json = {
    asset: { version: '2.0', generator: 'powerwasher make-buoy' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'subject_root', children: [1] },
      { name: 'body', mesh: 0 },
    ],
    meshes: [{
      name: 'body',
      primitives: [{
        attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc },
        indices: idxAcc,
        material: 0,
      }],
    }],
    materials: [{
      name: 'buoy_paint',
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: 0.82,
      },
    }],
    images: [{ bufferView: imgView, mimeType: 'image/png' }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 33071 }],
    textures: [{ source: 0, sampler: 0 }],
    buffers: [{ byteLength: binLen }],
    bufferViews,
    accessors,
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (binLen % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + binLen + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binStart = 20 + jsonBytes.length + jsonPad;
  dv.setUint32(binStart, binLen + binPad, true);
  dv.setUint32(binStart + 4, 0x004e4942, true);
  let cursor = binStart + 8;
  for (const part of binParts) { out.set(part, cursor); cursor += part.byteLength; }
  return out;
}

const SEGMENTS = 112;
const profile = sampleProfile(2);
const geo = lathe(profile, SEGMENTS);
const png = paintTexture(1024, profile);
const glb = buildGLB(geo, png);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(path.join(OUT_DIR, 'buoy.glb'), glb);
writeFileSync(path.join(OUT_DIR, 'notes.md'), [
  '# Buoy "Old Red" — procedural placeholder',
  '',
  'Generated by `node tools/make-buoy.mjs` (no Tripo API key available at the',
  'time). Lathe profile, cylindrical UV atlas, painted band texture. Passes',
  '`npm run validate:assets`. Replace with a Tripo/Blender model per',
  'docs/SUBJECT_SPEC.md whenever asset generation is available — the manifest',
  'entry stays the same.',
  '',
].join('\n'));
console.log(`buoy.glb written: ${(glb.length / 1024).toFixed(0)} KiB, ${geo.indices.length / 3} tris`);
