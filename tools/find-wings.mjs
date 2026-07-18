// Find a fused bird model's wings so the game can split them into flappable
// sub-meshes at load time — the believable flyaway without any Blender pass.
//
// Method: per-triangle texture color (wing feathers are mid-grey and
// unsaturated vs the white body / orange beak+feet), restricted to the body's
// SIDES, clustered by mesh connectivity. The two largest mirrored clusters
// are the wings. Emits <subject>.wings.json next to the GLB:
//   { left: [triIdx...], right: [...], pivotL: [x,y,z], pivotR: [x,y,z] }
// Pivots sit at each wing's top-inner corner (the shoulder) in meters.
//
//   node tools/find-wings.mjs assets/models/subjects/seagull/seagull.glb
import { readFileSync, writeFileSync } from 'node:fs';
import zlib from 'node:zlib';
import process from 'node:process';
import { parseGLB, readAccessor, collectMeshInstances, imageBytes } from './validate-glb.mjs';

// Same minimal PNG decoder as find-eyes (8-bit RGB/RGBA, non-interlaced).
function decodePNG(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat = [];
  while (offset < bytes.length) {
    const len = dv.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    if (type === 'IHDR') {
      width = dv.getUint32(offset + 8, false);
      height = dv.getUint32(offset + 12, false);
      bitDepth = bytes[offset + 16];
      colorType = bytes[offset + 17];
    } else if (type === 'IDAT') idat.push(bytes.subarray(offset + 8, offset + 8 + len));
    else if (type === 'IEND') break;
    offset += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG (bitDepth ${bitDepth}, colorType ${colorType})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat.map((d) => Buffer.from(d))));
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const outRow = y * stride;
    const prevRow = outRow - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[outRow + x - channels] : 0;
      const b = y > 0 ? out[prevRow + x] : 0;
      const c = (x >= channels && y > 0) ? out[prevRow + x - channels] : 0;
      let value = row[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      out[outRow + x] = value & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

const file = process.argv[2];
if (!file) throw new Error('usage: find-wings.mjs <subject.glb>');

const bytes = readFileSync(file);
const { json, bin } = parseGLB(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
const instances = collectMeshInstances(json);

// Single-primitive body assumption (our normalized subjects).
const inst = instances[0];
const prim = json.meshes[inst.meshIndex].primitives[0];
const pos = readAccessor(json, bin, prim.attributes.POSITION);
const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
const indices = prim.indices !== undefined
  ? readAccessor(json, bin, prim.indices)
  : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
const m = inst.worldMatrix;
const world = (i) => [
  m[0] * pos[i * 3] + m[4] * pos[i * 3 + 1] + m[8] * pos[i * 3 + 2] + m[12],
  m[1] * pos[i * 3] + m[5] * pos[i * 3 + 1] + m[9] * pos[i * 3 + 2] + m[13],
  m[2] * pos[i * 3] + m[6] * pos[i * 3 + 1] + m[10] * pos[i * 3 + 2] + m[14],
];

const image = decodePNG(imageBytes(json, bin, json.textures[0].source));
const sample = (u, v) => {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
  const p = (y * image.width + x) * image.channels;
  return [image.data[p], image.data[p + 1], image.data[p + 2]];
};

// Bounds for side/height gating.
let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
for (let v = 0; v < pos.length / 3; v++) {
  const [wx, wy] = world(v);
  minX = Math.min(minX, wx); maxX = Math.max(maxX, wx);
  minY = Math.min(minY, wy); maxY = Math.max(maxY, wy);
}
const width = maxX - minX;
const height = maxY - minY;
const midX = (minX + maxX) / 2;

// Wing candidate triangles: mid-grey unsaturated texture, on the sides,
// below the head.
const triCount = Math.floor(indices.length / 3);
const isWing = new Uint8Array(triCount);
for (let t = 0; t < triCount; t++) {
  let cx = 0, cy = 0, r = 0, g = 0, b = 0;
  for (let k = 0; k < 3; k++) {
    const vi = indices[t * 3 + k];
    const [wx, wy] = world(vi);
    cx += wx / 3; cy += wy / 3;
    const [sr, sg, sb] = sample(uv[vi * 2], uv[vi * 2 + 1]);
    r += sr / 3; g += sg / 3; b += sb / 3;
  }
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  if (lum > 78 && lum < 198 && chroma < 42
    && Math.abs(cx - midX) > width * 0.14
    && cy < minY + height * 0.66) {
    isWing[t] = 1;
  }
}

// Connectivity clustering over shared vertices.
const vertexOwner = new Map(); // vertex -> cluster representative
const parent = new Int32Array(triCount).fill(-1);
const find = (a) => { while (parent[a] >= 0) a = parent[a]; return a; };
const union = (a, b) => {
  a = find(a); b = find(b);
  if (a !== b) parent[b] = a;
};
for (let t = 0; t < triCount; t++) {
  if (!isWing[t]) continue;
  for (let k = 0; k < 3; k++) {
    const vi = indices[t * 3 + k];
    if (vertexOwner.has(vi)) union(vertexOwner.get(vi), t);
    else vertexOwner.set(vi, t);
  }
}
const clusters = new Map();
for (let t = 0; t < triCount; t++) {
  if (!isWing[t]) continue;
  const root = find(t);
  if (!clusters.has(root)) clusters.set(root, []);
  clusters.get(root).push(t);
}
const sorted = [...clusters.values()].sort((a, b) => b.length - a.length);
sorted.slice(0, 6).forEach((tris, i) => {
  let cx = 0, cy = 0, cz = 0;
  const verts = new Set();
  for (const t of tris) for (let k = 0; k < 3; k++) verts.add(indices[t * 3 + k]);
  for (const vi of verts) {
    const [wx, wy, wz] = world(vi);
    cx += wx / verts.size; cy += wy / verts.size; cz += wz / verts.size;
  }
  console.log(`cluster #${i}: ${tris.length} tris at [${cx.toFixed(3)}, ${cy.toFixed(3)}, ${cz.toFixed(3)}]`);
});
if (sorted.length < 2) {
  console.error(`only ${sorted.length} wing cluster(s) found — tune thresholds`);
  process.exit(1);
}

// Feathered wings are LAYERED PLATES — connectivity fragments them, so merge
// every cluster by body side. (This is also why splitting works at all: the
// plates sit proud of a closed body underneath.)
function sideOf(tris) {
  let cx = 0, n = 0;
  for (const t of tris) {
    for (let k = 0; k < 3; k++) { cx += world(indices[t * 3 + k])[0]; n++; }
  }
  return cx / n < midX ? 'left' : 'right';
}
const merged = { left: [], right: [] };
for (const tris of sorted) merged[sideOf(tris)].push(...tris);

function describe(tris) {
  let cx = 0, top = -Infinity, innerX = null, topY = -Infinity, sumZ = 0;
  const verts = new Set();
  for (const t of tris) for (let k = 0; k < 3; k++) verts.add(indices[t * 3 + k]);
  for (const vi of verts) {
    const [wx, wy, wz] = world(vi);
    cx += wx / verts.size;
    sumZ += wz / verts.size;
    if (wy > topY) { topY = wy; innerX = wx; }
    top = Math.max(top, wy);
  }
  return { tris, cx, top, pivot: [innerX, top, sumZ], count: tris.length };
}

const left = describe(merged.left);
const right = describe(merged.right);
console.log(`left wing: ${left.count} tris, pivot ~[${left.pivot.map((v) => v.toFixed(3)).join(', ')}]`);
console.log(`right wing: ${right.count} tris, pivot ~[${right.pivot.map((v) => v.toFixed(3)).join(', ')}]`);

// Pivot refinement: shoulder = top-inner corner (closest vertex to body
// midline among the top 15% of the wing).
function shoulder(wing) {
  const verts = new Set();
  for (const t of wing.tris) for (let k = 0; k < 3; k++) verts.add(indices[t * 3 + k]);
  const yCut = wing.top - height * 0.08;
  let best = null, bestDx = Infinity;
  for (const vi of verts) {
    const [wx, wy, wz] = world(vi);
    if (wy < yCut) continue;
    const dx = Math.abs(wx - midX);
    if (dx < bestDx) { bestDx = dx; best = [wx, wy, wz]; }
  }
  return best.map((v) => +v.toFixed(4));
}

const out = {
  left: left.tris,
  right: right.tris,
  pivotL: shoulder(left),
  pivotR: shoulder(right),
};
const outPath = file.replace(/\.glb$/, '.wings.json');
writeFileSync(outPath, JSON.stringify(out));
console.log(`wrote ${outPath} (${out.left.length}+${out.right.length} tris, pivots ${JSON.stringify(out.pivotL)} / ${JSON.stringify(out.pivotR)})`);
