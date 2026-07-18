// Normalize a generated GLB to the subject spec's conventions — the
// automated version of the "wrong scale/origin/naming" fixes in
// docs/SUBJECT_SPEC.md. Tripo (and most generators) emit arbitrary node
// names, a centered origin, and ~1-unit scale; the game wants:
//   - one root node named `subject_root`
//   - the paintable mesh node named `body` (largest mesh; extras -> detail_N)
//   - real-world meters, origin at bottom-center
//
// Rather than rewriting vertex data, everything is baked into a wrapper node's
// TRS — byte-identical BIN chunk, so UVs, textures, and accessors are
// untouched and the validator re-checks the result honestly.
//
// The texture pass (`--max-texture`, default 1024) enforces the spec's
// material rules too: strips normal/metallic-roughness/occlusion/emissive
// maps (stylized flat-lit look), keeps only the base color, downscales it
// with macOS `sips`, converts to PNG, and rebuilds the BIN chunk without the
// orphaned data.
//
//   node tools/normalize-glb.mjs <file.glb> --height 0.35 [--yaw 180] [--max-texture 1024] [--out file]
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseGLB, readAccessor, collectMeshInstances, sniffImageDims } from './validate-glb.mjs';

function parseArgs(argv) {
  const opts = { file: null, height: null, yaw: 0, out: null, maxTexture: 1024 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--height') opts.height = Number(argv[++i]);
    else if (arg === '--yaw') opts.yaw = Number(argv[++i]);
    else if (arg === '--out') opts.out = argv[++i];
    else if (arg === '--max-texture') opts.maxTexture = Number(argv[++i]);
    else if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
    else opts.file = arg;
  }
  if (!opts.file || !Number.isFinite(opts.height) || opts.height <= 0) {
    throw new Error('usage: normalize-glb.mjs <file.glb> --height <meters> [--yaw <degrees>] [--max-texture 1024] [--out <file>]');
  }
  return opts;
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function buildGLBBytes(json, bin) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.byteLength + binPad;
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
  dv.setUint32(binStart, bin.byteLength + binPad, true);
  dv.setUint32(binStart + 4, 0x004e4942, true);
  out.set(bin, binStart + 8);
  return out;
}

const opts = parseArgs(process.argv.slice(2));
const bytes = readFileSync(opts.file);
const { json, bin } = parseGLB(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));

// World bounds + per-instance triangle counts (before any renaming).
const instances = collectMeshInstances(json);
if (instances.length === 0) throw new Error('no mesh instances in scene');
let minX = Infinity, minY = Infinity, minZ = Infinity;
let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
const triCounts = new Map();
for (const inst of instances) {
  let tris = 0;
  for (const prim of json.meshes?.[inst.meshIndex]?.primitives || []) {
    if (prim.attributes?.POSITION === undefined) continue;
    const pos = readAccessor(json, bin, prim.attributes.POSITION);
    tris += Math.floor((prim.indices !== undefined
      ? json.accessors[prim.indices].count
      : pos.length / 3) / 3);
    for (let v = 0; v < pos.length / 3; v++) {
      const [wx, wy, wz] = transformPoint(inst.worldMatrix, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
    }
  }
  triCounts.set(inst.nodeIndex, tris);
}

// Rename: biggest mesh node becomes `body`, the rest detail_N.
const byTris = [...instances].sort((a, b) => (triCounts.get(b.nodeIndex) ?? 0) - (triCounts.get(a.nodeIndex) ?? 0));
byTris.forEach((inst, i) => {
  json.nodes[inst.nodeIndex].name = i === 0 ? 'body' : `detail_${i}`;
});

// Wrapper root: uniform scale to the target height, optional yaw for facing
// fixes, bottom-center to origin. Node TRS applies T after R*S, so the
// centering translation is computed from the ROTATED bounds.
const height = maxY - minY;
if (!(height > 0)) throw new Error('degenerate bounds — cannot normalize');
const s = opts.height / height;
const theta = (opts.yaw || 0) * Math.PI / 180;
const cosT = Math.cos(theta);
const sinT = Math.sin(theta);
let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity;
let rMaxX = -Infinity, rMaxZ = -Infinity;
for (const x of [minX, maxX]) {
  for (const y of [minY, maxY]) {
    for (const z of [minZ, maxZ]) {
      const rx = (x * cosT + z * sinT) * s;
      const rz = (-x * sinT + z * cosT) * s;
      rMinX = Math.min(rMinX, rx); rMaxX = Math.max(rMaxX, rx);
      rMinZ = Math.min(rMinZ, rz); rMaxZ = Math.max(rMaxZ, rz);
      rMinY = Math.min(rMinY, y * s);
    }
  }
}
const wrapper = {
  name: 'subject_root',
  children: [...(json.scenes[json.scene ?? 0].nodes ?? [])],
  translation: [-(rMinX + rMaxX) / 2, -rMinY, -(rMinZ + rMaxZ) / 2],
  scale: [s, s, s],
};
if (opts.yaw) {
  const half = theta / 2;
  wrapper.rotation = [0, Math.sin(half), 0, Math.cos(half)];
}
json.nodes.push(wrapper);
json.scenes[json.scene ?? 0].nodes = [json.nodes.length - 1];

// ── Texture pass: base color only, capped size, PNG ──────────────────────────
let outBin = bin;
if (opts.maxTexture > 0 && (json.materials?.length ?? 0) > 0) {
  // 1. Strip every non-base-color texture slot.
  for (const material of json.materials) {
    delete material.normalTexture;
    delete material.occlusionTexture;
    delete material.emissiveTexture;
    if (material.pbrMetallicRoughness) {
      delete material.pbrMetallicRoughness.metallicRoughnessTexture;
      // Without the texture, glTF defaults metallicFactor to 1.0 — dark
      // chrome. Pin the stylized matte look explicitly.
      material.pbrMetallicRoughness.metallicFactor = 0;
      material.pbrMetallicRoughness.roughnessFactor = 0.85;
    }
  }

  // 2. Keep only textures still referenced; remap material refs.
  const keptTextures = new Set();
  for (const material of json.materials) {
    const ref = material.pbrMetallicRoughness?.baseColorTexture;
    if (ref) keptTextures.add(ref.index);
  }
  const textureMap = new Map();
  json.textures = (json.textures ?? []).filter((texture, i) => {
    if (!keptTextures.has(i)) return false;
    textureMap.set(i, textureMap.size);
    return true;
  });
  for (const material of json.materials) {
    const ref = material.pbrMetallicRoughness?.baseColorTexture;
    if (ref) ref.index = textureMap.get(ref.index);
  }
  const keptImages = new Set(json.textures.map((t) => t.source));
  const imageMap = new Map();
  json.images = (json.images ?? []).filter((image, i) => {
    if (!keptImages.has(i)) return false;
    imageMap.set(i, imageMap.size);
    return true;
  });
  for (const texture of json.textures) texture.source = imageMap.get(texture.source);

  // 3. Downscale/convert kept images via sips.
  const tempDir = mkdtempSync(path.join(tmpdir(), 'glb-tex-'));
  const replacements = new Map(); // bufferView index -> new bytes
  try {
    for (const image of json.images) {
      if (image.bufferView === undefined) continue;
      const view = json.bufferViews[image.bufferView];
      const bytes2 = new Uint8Array(outBin.buffer, outBin.byteOffset + (view.byteOffset || 0), view.byteLength);
      const dims = sniffImageDims(bytes2);
      const inPath = path.join(tempDir, `in.${dims.format === 'png' ? 'png' : 'jpg'}`);
      const outPath2 = path.join(tempDir, 'out.png');
      writeFileSync(inPath, bytes2);
      execFileSync('sips', ['-Z', String(opts.maxTexture), '-s', 'format', 'png', inPath, '--out', outPath2], { stdio: 'ignore' });
      replacements.set(image.bufferView, new Uint8Array(readFileSync(outPath2)));
      image.mimeType = 'image/png';
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  // 4. Rebuild the BIN chunk keeping only referenced views, applying
  // replacements, and remapping every bufferView index.
  const viewRefs = new Set();
  for (const acc of json.accessors ?? []) {
    if (acc.bufferView !== undefined) viewRefs.add(acc.bufferView);
  }
  for (const image of json.images) {
    if (image.bufferView !== undefined) viewRefs.add(image.bufferView);
  }
  const viewMap = new Map();
  const newViews = [];
  const parts = [];
  let cursor = 0;
  json.bufferViews.forEach((view, i) => {
    if (!viewRefs.has(i)) return;
    const pad = (4 - (cursor % 4)) % 4;
    if (pad) { parts.push(new Uint8Array(pad)); cursor += pad; }
    const bytes2 = replacements.get(i)
      ?? new Uint8Array(outBin.buffer, outBin.byteOffset + (view.byteOffset || 0), view.byteLength);
    const newView = { ...view, byteOffset: cursor, byteLength: bytes2.byteLength };
    viewMap.set(i, newViews.length);
    newViews.push(newView);
    parts.push(bytes2);
    cursor += bytes2.byteLength;
  });
  json.bufferViews = newViews;
  for (const acc of json.accessors ?? []) {
    if (acc.bufferView !== undefined) acc.bufferView = viewMap.get(acc.bufferView);
  }
  for (const image of json.images) {
    if (image.bufferView !== undefined) image.bufferView = viewMap.get(image.bufferView);
  }
  json.buffers = [{ byteLength: cursor }];
  const rebuilt = new Uint8Array(cursor);
  let writeAt = 0;
  for (const part of parts) { rebuilt.set(part, writeAt); writeAt += part.byteLength; }
  outBin = rebuilt;
}

const outPath = opts.out ?? opts.file;
writeFileSync(outPath, buildGLBBytes(json, outBin));
console.log(`normalized ${outPath}: scale ×${s.toFixed(4)}, dims ${((maxX - minX) * s).toFixed(3)} × ${opts.height} × ${((maxZ - minZ) * s).toFixed(3)} m, body=${json.nodes[byTris[0].nodeIndex].name === 'body' ? byTris[0].nodeIndex : '?'} (${triCounts.get(byTris[0].nodeIndex)} tris)`);
