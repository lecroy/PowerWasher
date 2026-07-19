// Locate a subject model's baked-in eyes so the animated eye kit can sit
// EXACTLY on top of them — the owner's standing rule for every animal.
//
// Method: decode the base color texture, find dark low-saturation pixel
// clusters in the head region (cartoon eye dots are near-black and grey;
// beaks/noses are saturated), map each cluster back to 3D through the shared
// UV rasterizer, and pair the two largest mirrored clusters. Prints a
// manifest-ready `placements` snippet (positions + outward normals, meters).
//
//   node tools/find-eyes.mjs assets/models/subjects/seagull/seagull.glb
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import process from 'node:process';
import { parseGLB, readAccessor, collectMeshInstances, imageBytes } from './validate-glb.mjs';
import { rasterizeUV } from './uvRaster.mjs';

// ── Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced — what our
// normalize pass emits via sips) ─────────────────────────────────────────────
function decodePNG(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8; // signature
  let width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat = [];
  while (offset < bytes.length) {
    const len = dv.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const data = bytes.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(offset + 8, false);
      height = dv.getUint32(offset + 12, false);
      bitDepth = bytes[offset + 16];
      colorType = bytes[offset + 17];
      if (bytes[offset + 20] !== 0) throw new Error('interlaced PNG unsupported');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
    offset += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG (bitDepth ${bitDepth}, colorType ${colorType})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat.map((d) => Buffer.from(d))));
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);

  // Undo per-scanline filters.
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

// ── Load geometry (world space = meters for a normalized GLB) ────────────────
const file = process.argv[2];
if (!file) throw new Error('usage: find-eyes.mjs <subject.glb> [--dark 80] [--head 0.5]');
const darkMax = Number(process.argv[process.argv.indexOf('--dark') + 1]) || 80;
const headFrac = Number(process.argv[process.argv.indexOf('--head') + 1]) || 0.5;

const bytes = readFileSync(file);
const { json, bin } = parseGLB(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
const instances = collectMeshInstances(json);

const positionsAll = [];
const uvsAll = [];
const indicesAll = [];
let vertexBase = 0;
const tp = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];
for (const inst of instances) {
  for (const prim of json.meshes[inst.meshIndex].primitives ?? []) {
    if (prim.attributes?.TEXCOORD_0 === undefined) continue;
    const pos = readAccessor(json, bin, prim.attributes.POSITION);
    const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
    for (let v = 0; v < pos.length / 3; v++) {
      const [wx, wy, wz] = tp(inst.worldMatrix, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      positionsAll.push(wx, wy, wz);
      uvsAll.push(uv[v * 2], uv[v * 2 + 1]);
    }
    const idx = prim.indices !== undefined
      ? readAccessor(json, bin, prim.indices)
      : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
    for (let i = 0; i < idx.length; i++) indicesAll.push(idx[i] + vertexBase);
    vertexBase += pos.length / 3;
  }
}

const image = decodePNG(imageBytes(json, bin, json.textures[0].source));
const SIZE = 512;
const raster = rasterizeUV({
  uvs: new Float32Array(uvsAll),
  positions: new Float32Array(positionsAll),
  indices: indicesAll,
  size: SIZE,
});

// Model bounds → head region.
let minY = Infinity, maxY = -Infinity;
for (let v = 0; v < positionsAll.length / 3; v++) {
  minY = Math.min(minY, positionsAll[v * 3 + 1]);
  maxY = Math.max(maxY, positionsAll[v * 3 + 1]);
}
const headMinY = minY + (maxY - minY) * headFrac;

// Candidate texels: on the head, dark, and unsaturated (grey/black — beaks
// and markings are saturated or bright).
const candidate = new Uint8Array(SIZE * SIZE);
for (let t = 0; t < SIZE * SIZE; t++) {
  if (!raster.covered[t]) continue;
  const py = raster.texelPositions[t * 3 + 1];
  if (py < headMinY) continue;
  const ix = Math.min(image.width - 1, Math.floor(((t % SIZE) + 0.5) / SIZE * image.width));
  const iy = Math.min(image.height - 1, Math.floor((Math.floor(t / SIZE) + 0.5) / SIZE * image.height));
  const p = (iy * image.width + ix) * image.channels;
  const r = image.data[p], g = image.data[p + 1], b = image.data[p + 2];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  if (lum < darkMax && chroma < 55) candidate[t] = 1;
}

// Cluster candidates (8-connected flood fill on the texel grid).
const visited = new Uint8Array(SIZE * SIZE);
const clusters = [];
for (let start = 0; start < SIZE * SIZE; start++) {
  if (!candidate[start] || visited[start]) continue;
  const queue = [start];
  visited[start] = 1;
  const texels = [];
  while (queue.length) {
    const t = queue.pop();
    texels.push(t);
    const x = t % SIZE, y = Math.floor(t / SIZE);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
        const n = ny * SIZE + nx;
        if (candidate[n] && !visited[n]) { visited[n] = 1; queue.push(n); }
      }
    }
  }
  if (texels.length < 25) continue;
  const c = [0, 0, 0];
  for (const t of texels) {
    c[0] += raster.texelPositions[t * 3];
    c[1] += raster.texelPositions[t * 3 + 1];
    c[2] += raster.texelPositions[t * 3 + 2];
  }
  clusters.push({
    size: texels.length,
    center: c.map((v) => v / texels.length),
  });
}
clusters.sort((a, b) => b.size - a.size);

// Head center (for outward normals).
let hc = [0, 0, 0], hn = 0;
for (let v = 0; v < positionsAll.length / 3; v++) {
  if (positionsAll[v * 3 + 1] < headMinY) continue;
  hc[0] += positionsAll[v * 3];
  hc[1] += positionsAll[v * 3 + 1];
  hc[2] += positionsAll[v * 3 + 2];
  hn++;
}
hc = hc.map((v) => v / hn);

// Pick the best mirrored pair — generated models face arbitrary directions,
// so test both horizontal mirror axes. The facing direction falls out of it.
const height = maxY - minY;
let pair = null;
let facing = null;
for (let i = 0; i < clusters.length && !pair; i++) {
  for (let j = i + 1; j < clusters.length; j++) {
    const a = clusters[i].center, b = clusters[j].center;
    if (Math.abs(a[1] - b[1]) > 0.12 * height) continue; // same height
    const mirroredX = Math.abs(a[0] + b[0] - 2 * hc[0]) < 0.2 * height
      && Math.abs(a[0] - b[0]) > 0.02
      && Math.abs(a[2] - b[2]) < 0.06 * height;
    const mirroredZ = Math.abs(a[2] + b[2] - 2 * hc[2]) < 0.2 * height
      && Math.abs(a[2] - b[2]) > 0.02
      && Math.abs(a[0] - b[0]) < 0.06 * height;
    if (!mirroredX && !mirroredZ) continue;
    // Face forward = from head center toward the eyes' midpoint (horizontal).
    const mid = [(a[0] + b[0]) / 2 - hc[0], 0, (a[2] + b[2]) / 2 - hc[2]];
    const len = Math.hypot(mid[0], mid[2]) || 1;
    facing = [mid[0] / len, 0, mid[2] / len];
    pair = mirroredX
      ? [a, b].sort((p, q) => p[0] - q[0])
      : [a, b].sort((p, q) => p[2] - q[2]);
    break;
  }
}

console.log(`clusters found: ${clusters.length}`);
clusters.slice(0, 8).forEach((c, i) =>
  console.log(`  #${i}: ${c.size} texels at [${c.center.map((v) => v.toFixed(3)).join(', ')}]`));

// On feature-dense faces (otter: eyes + nose + ears + paws) the largest
// mirrored pair may be the nose or ears, so list EVERY viable mirrored pair
// with a manifest-ready snippet. The auto-pick is a starting guess; always
// verify in-game and choose the pair whose eyes land right.
const emit = (a, b) => [a, b].map((center) => {
  const out = [center[0] - hc[0], 0, center[2] - hc[2]];
  const len = Math.hypot(...out) || 1;
  return { position: center.map((v) => +v.toFixed(4)), out: out.map((v) => +(v / len).toFixed(4)) };
});
const candidatePairs = [];
for (let i = 0; i < clusters.length; i++) {
  for (let j = i + 1; j < clusters.length; j++) {
    const a = clusters[i].center, b = clusters[j].center;
    if (Math.abs(a[1] - b[1]) > 0.12 * height) continue;
    const mX = Math.abs(a[0] + b[0] - 2 * hc[0]) < 0.2 * height && Math.abs(a[0] - b[0]) > 0.03 && Math.abs(a[2] - b[2]) < 0.06 * height;
    const mZ = Math.abs(a[2] + b[2] - 2 * hc[2]) < 0.2 * height && Math.abs(a[2] - b[2]) > 0.03 && Math.abs(a[0] - b[0]) < 0.06 * height;
    if (!mX && !mZ) continue;
    const ordered = mX ? [a, b].sort((p, q) => p[0] - q[0]) : [a, b].sort((p, q) => p[2] - q[2]);
    candidatePairs.push({ i, j, yFrac: ((a[1] + b[1]) / 2 - minY) / height, ordered });
  }
}
if (candidatePairs.length > 1) {
  // Widest, most-separated pairs first — eyes are wider-set than nose splits.
  candidatePairs.sort((a, b) => {
    const sep = (cp) => Math.hypot(cp.ordered[0][0] - cp.ordered[1][0], cp.ordered[0][2] - cp.ordered[1][2]);
    return sep(b) - sep(a);
  });
  console.log(`\n${candidatePairs.length} mirrored candidate pairs (verify in-game; widest first — eyes are wider than a nose-split):`);
  candidatePairs.slice(0, 12).forEach((cp) => {
    const sep = Math.hypot(cp.ordered[0][0] - cp.ordered[1][0], cp.ordered[0][2] - cp.ordered[1][2]);
    console.log(`  #${cp.i}+#${cp.j} @ ${(cp.yFrac * 100).toFixed(0)}% height, sep ${sep.toFixed(3)}: ${JSON.stringify(emit(cp.ordered[0], cp.ordered[1]))}`);
  });
}
if (!pair) {
  console.log('NO mirrored eye pair found — try --dark 100 or --head 0.4, or place manually.');
  process.exit(1);
}
const placements = pair.map((center) => {
  const out = [center[0] - hc[0], 0, center[2] - hc[2]];
  const len = Math.hypot(...out) || 1;
  return {
    position: center.map((v) => +v.toFixed(4)),
    out: out.map((v) => +(v / len).toFixed(4)),
  };
});
const yawToPlusZ = Math.round(Math.atan2(facing[0], facing[2]) * 180 / Math.PI);
console.log(`\nfacing: [${facing.map((v) => v.toFixed(2)).join(', ')}]`);
if (Math.abs(yawToPlusZ) > 10) {
  console.log(`MODEL DOES NOT FACE +Z — re-normalize with:  --yaw ${-yawToPlusZ}`);
}
console.log('\nmanifest snippet:');
console.log(JSON.stringify({ placements }, null, 2));
