// Zero-dependency GLB validator enforcing docs/SUBJECT_SPEC.md.
//
// Every generated subject model (Tripo or Blender MCP) must pass this gate
// before it enters src/subjects/manifest.js. The paint-mask cleaning system
// depends on the UV guarantees checked here; a model that slips through with
// overlapping or missing UVs breaks cleaning in ways that are miserable to
// debug in-game. Exit codes: 0 = all pass, 1 = failures, 2 = usage/parse error.
//
//   node tools/validate-glb.mjs <file.glb ...> [--archetype bird|animal|object|staging]
//        [--subject <id>] [--dims WxHxD] [--grid 512] [--json]
//
// With no files, scans assets/models/subjects/*/*.glb and assets/models/staging/**.
// --subject reads archetype/targetDims from src/subjects/manifest.js when present.

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { rasterizeUV, erodeMask, countMask } from './uvRaster.mjs';

// ── Budgets & contract tables (mirror docs/SUBJECT_SPEC.md) ─────────────────

export const BUDGETS = {
  hero: { min: 8000, max: 25000 },     // hero animal subjects
  prop: { min: 3000, max: 15000 },     // buoy/boat prop subjects
  staging: { min: 0, max: 5000 },      // table, bucket, towel
};

export const ARCHETYPE_BUDGET = {
  bird: 'hero',
  animal: 'hero',
  object: 'prop',
  staging: 'staging',
};

// Extensions the runtime loader cannot handle without new dependencies, plus
// content categories the spec forbids outright.
const FORBIDDEN_EXTENSIONS = [
  'KHR_draco_mesh_compression',
  'KHR_mesh_quantization',
  'KHR_texture_basisu',
  'KHR_lights_punctual',
];

const MAX_TEXTURE_DIM = 1024;
const MAX_UV_OVERLAP_FRACTION = 0.02;
const MIN_UV_COVERAGE_FRACTION = 0.5;
const MAX_TEXEL_DENSITY_RATIO = 4;
const DIMS_TOLERANCE = 0.2;
const WARN_UV_STACKED_FRACTION = 0.05;
const MAX_UV_STACKED_FRACTION = 0.35;

// ── GLB container ────────────────────────────────────────────────────────────

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function parseGLB(bytes) {
  if (bytes.byteLength < 12) throw new Error('file too small to be a GLB');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('bad magic — not a GLB (glTF binary) file');
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`unsupported GLB container version ${version} (need 2)`);
  const declaredLength = dv.getUint32(8, true);
  if (declaredLength > bytes.byteLength) throw new Error('GLB declared length exceeds file size');

  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= declaredLength) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    if (offset + 8 + chunkLen > bytes.byteLength) throw new Error('GLB chunk overruns file');
    const chunk = new Uint8Array(bytes.buffer, bytes.byteOffset + offset + 8, chunkLen);
    if (chunkType === CHUNK_JSON && !json) {
      json = JSON.parse(new TextDecoder().decode(chunk));
    } else if (chunkType === CHUNK_BIN && !bin) {
      bin = chunk;
    }
    // Chunks are 4-byte aligned; tolerate writers that omit padding from length.
    offset += 8 + chunkLen + ((4 - (chunkLen % 4)) % 4);
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  return { json, bin };
}

// ── Accessors ────────────────────────────────────────────────────────────────

const COMPONENT_TYPES = {
  5120: { size: 1, get: (dv, o) => dv.getInt8(o), normalize: (x) => Math.max(x / 127, -1) },
  5121: { size: 1, get: (dv, o) => dv.getUint8(o), normalize: (x) => x / 255 },
  5122: { size: 2, get: (dv, o) => dv.getInt16(o, true), normalize: (x) => Math.max(x / 32767, -1) },
  5123: { size: 2, get: (dv, o) => dv.getUint16(o, true), normalize: (x) => x / 65535 },
  5125: { size: 4, get: (dv, o) => dv.getUint32(o, true), normalize: (x) => x },
  5126: { size: 4, get: (dv, o) => dv.getFloat32(o, true), normalize: (x) => x },
};

const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

// Reads an accessor into a tight Float32Array (floats/normalized ints) or
// Uint32Array (raw integers, e.g. indices), honoring bufferView byteStride.
export function readAccessor(gltf, bin, accessorIndex) {
  const acc = gltf.accessors?.[accessorIndex];
  if (!acc) throw new Error(`accessor ${accessorIndex} missing`);
  if (acc.sparse) throw new Error(`accessor ${accessorIndex} is sparse (unsupported by the loader)`);
  const comps = TYPE_COMPONENTS[acc.type];
  const ct = COMPONENT_TYPES[acc.componentType];
  if (!comps || !ct) throw new Error(`accessor ${accessorIndex} has unsupported type ${acc.type}/${acc.componentType}`);

  const wantFloat = acc.componentType === 5126 || acc.normalized;
  const out = wantFloat
    ? new Float32Array(acc.count * comps)
    : new Uint32Array(acc.count * comps);

  if (acc.bufferView === undefined) return out; // spec: zero-filled

  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`accessor ${accessorIndex} references missing bufferView`);
  if ((bv.buffer ?? 0) !== 0) throw new Error(`accessor ${accessorIndex} reads buffer ${bv.buffer} — only the GLB BIN buffer (0) is supported`);
  if (!bin) throw new Error('accessor data requires a BIN chunk');
  const stride = bv.byteStride || comps * ct.size;
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  // Bounds per glTF §3.6.2.1: the view must fit the BIN chunk and the
  // accessor must fit its view — otherwise we would silently validate
  // neighboring bytes as geometry.
  if ((bv.byteOffset || 0) + bv.byteLength > bin.byteLength) {
    throw new Error(`accessor ${accessorIndex}: bufferView overruns BIN chunk`);
  }
  const elemSize = comps * ct.size;
  const need = (acc.byteOffset || 0) + (acc.count > 0 ? (acc.count - 1) * stride + elemSize : 0);
  if (need > bv.byteLength) {
    throw new Error(`accessor ${accessorIndex}: data overruns its bufferView (needs ${need} of ${bv.byteLength} bytes)`);
  }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  for (let i = 0; i < acc.count; i++) {
    const elemBase = base + i * stride;
    for (let c = 0; c < comps; c++) {
      const raw = ct.get(dv, elemBase + c * ct.size);
      out[i * comps + c] = acc.normalized ? ct.normalize(raw) : raw;
    }
  }
  return out;
}

// ── Node transforms (column-major, glTF convention) ─────────────────────────

function mat4Identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

function mat4Multiply(a, b) {
  const out = new Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b[col * 4]
        + a[4 + row] * b[col * 4 + 1]
        + a[8 + row] * b[col * 4 + 2]
        + a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function nodeLocalMatrix(node) {
  if (node.matrix) return node.matrix.slice();
  return mat4FromTRS(node.translation, node.rotation, node.scale);
}

// Flattens the scene graph into [{ nodeIndex, name, worldMatrix, meshIndex }].
export function collectMeshInstances(gltf) {
  const scene = gltf.scenes?.[gltf.scene ?? 0];
  const instances = [];
  const visit = (nodeIndex, parentMatrix) => {
    const node = gltf.nodes?.[nodeIndex];
    if (!node) return;
    const world = mat4Multiply(parentMatrix, nodeLocalMatrix(node));
    if (node.mesh !== undefined) {
      instances.push({ nodeIndex, name: node.name || `node_${nodeIndex}`, worldMatrix: world, meshIndex: node.mesh });
    }
    for (const child of node.children || []) visit(child, world);
  };
  for (const root of scene?.nodes || []) visit(root, mat4Identity());
  return instances;
}

// ── Image dimension sniffing (header-only; no decode, no deps) ──────────────

export function sniffImageDims(bytes) {
  // PNG: 8-byte signature, then IHDR length/type, then width/height big-endian.
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { format: 'png', width: dv.getUint32(16, false), height: dv.getUint32(20, false) };
  }
  // JPEG: scan markers for a start-of-frame segment.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 2;
    while (o + 9 < bytes.length) {
      if (bytes[o] !== 0xff) { o++; continue; }
      const marker = bytes[o + 1];
      // 0xFF fill bytes are legal padding before any marker (ITU T.81 B.1.1.2).
      if (marker === 0xff) { o++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
      const segLen = dv.getUint16(o + 2, false);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { format: 'jpeg', height: dv.getUint16(o + 5, false), width: dv.getUint16(o + 7, false) };
      }
      o += 2 + segLen;
    }
    return { format: 'jpeg', width: 0, height: 0 };
  }
  return { format: 'unknown', width: 0, height: 0 };
}

export function imageBytes(gltf, bin, imageIndex) {
  const image = gltf.images?.[imageIndex];
  if (!image) return null;
  if (image.bufferView !== undefined) {
    const bv = gltf.bufferViews?.[image.bufferView];
    if (!bv || !bin) return null;
    return new Uint8Array(bin.buffer, bin.byteOffset + (bv.byteOffset || 0), bv.byteLength);
  }
  if (image.uri?.startsWith('data:')) {
    const b64 = image.uri.slice(image.uri.indexOf(',') + 1);
    return Uint8Array.from(Buffer.from(b64, 'base64'));
  }
  return null; // external file — flagged by the caller
}

// ── Validation ───────────────────────────────────────────────────────────────

/**
 * @param {Uint8Array} bytes  raw GLB file contents
 * @param {Object} [opts]
 * @param {string|null} [opts.archetype]   'bird' | 'animal' | 'object' | 'staging'
 * @param {number[]|null} [opts.targetDims] expected [w, h, d] in meters
 * @param {number} [opts.gridSize=512]
 * @returns {{ pass: boolean, failures: Array, warnings: Array, stats: Object }}
 */
export function validateGLB(bytes, { archetype = null, targetDims = null, gridSize = 512 } = {}) {
  const failures = [];
  const warnings = [];
  const stats = {};
  const fail = (code, message) => failures.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });

  let json, bin;
  try {
    ({ json, bin } = parseGLB(bytes));
  } catch (err) {
    fail('PARSE', err.message);
    return { pass: false, failures, warnings, stats };
  }

  // — Forbidden content —
  const required = json.extensionsRequired || [];
  if (required.length > 0) {
    fail('EXT_REQUIRED', `extensionsRequired must be empty, found: ${required.join(', ')}`);
  }
  const used = json.extensionsUsed || [];
  for (const ext of used) {
    if (FORBIDDEN_EXTENSIONS.includes(ext)) fail('EXT_FORBIDDEN', `forbidden extension: ${ext}`);
    else if (!required.includes(ext)) warn('EXT_USED', `extension present (loader ignores it): ${ext}`);
  }
  if (json.skins?.length) fail('SKINS', `${json.skins.length} skin(s) present — export without skinning (save rigged variants as <id>-rigged.glb)`);
  if (json.animations?.length) fail('ANIMATIONS', `${json.animations.length} animation(s) present — motion is procedural in-game; strip animations`);
  if (json.cameras?.length) fail('CAMERAS', `${json.cameras.length} camera(s) present — remove cameras`);

  // Only the embedded GLB BIN buffer is supported; extra or external buffers
  // would be misread as BIN offsets and validate garbage.
  if ((json.buffers?.length ?? 0) > 1 || json.buffers?.[0]?.uri !== undefined) {
    fail('BUFFER_UNSUPPORTED', 'all data must live in the single embedded GLB BIN buffer (no external or extra buffers)');
  }

  // — Scene / node contract —
  if ((json.scenes?.length ?? 0) !== 1) fail('SCENES', `expected exactly 1 scene, found ${json.scenes?.length ?? 0} — extra scenes bypass every other gate`);
  const scene = json.scenes?.[json.scene ?? 0];
  const rootNodes = scene?.nodes || [];
  const rootNames = rootNodes.map((i) => json.nodes?.[i]?.name || `node_${i}`);
  if (rootNodes.length !== 1 || rootNames[0] !== 'subject_root') {
    fail('NODE_ROOT', `scene must have exactly one root node named "subject_root", found: [${rootNames.join(', ')}]`);
  }

  const instances = collectMeshInstances(json);
  if (instances.length === 0) {
    fail('NO_MESH', 'no mesh instances in scene');
    return { pass: false, failures, warnings, stats };
  }

  const matchesName = (inst, name) => inst.name === name
    || json.meshes?.[inst.meshIndex]?.name === name;
  const findInstance = (name) => instances.find((inst) => matchesName(inst, name));
  const bodies = instances.filter((inst) => matchesName(inst, 'body'));
  const body = bodies[0];
  if (!body) fail('NODE_BODY', `paintable mesh node "body" not found (mesh nodes: ${instances.map((i) => i.name).join(', ')})`);
  if (bodies.length > 1) fail('NODE_BODY_DUP', `${bodies.length} mesh nodes named "body" — exactly one paintable mesh allowed`);

  // Spec §3 allowlist: anything else renders and raycasts in-game but is
  // invisible to every UV/material gate here.
  for (const inst of instances) {
    const allowed = matchesName(inst, 'body')
      || matchesName(inst, 'wing_L')
      || matchesName(inst, 'wing_R')
      || /^detail_/.test(inst.name);
    if (!allowed) fail('NODE_UNEXPECTED', `mesh node "${inst.name}" not in the naming contract (body, wing_L, wing_R, detail_*)`);
  }

  const paintable = [body].filter(Boolean);
  if (archetype === 'bird') {
    for (const wingName of ['wing_L', 'wing_R']) {
      const wing = findInstance(wingName);
      if (!wing) fail('WINGS', `bird archetype requires a "${wingName}" mesh node`);
      else paintable.push(wing);
    }
  } else {
    for (const wingName of ['wing_L', 'wing_R']) {
      const wing = findInstance(wingName);
      if (wing) paintable.push(wing);
    }
  }

  // — Triangle counts —
  let triTotal = 0;
  const triPerNode = {};
  let primModeOk = true;
  for (const inst of instances) {
    const mesh = json.meshes?.[inst.meshIndex];
    let tris = 0;
    for (const prim of mesh?.primitives || []) {
      if (prim.mode !== undefined && prim.mode !== 4) {
        primModeOk = false;
        fail('PRIM_MODE', `${inst.name}: primitive mode ${prim.mode} — only triangles (mode 4) allowed`);
        continue;
      }
      const idxAcc = prim.indices !== undefined ? json.accessors?.[prim.indices] : null;
      const posAcc = prim.attributes?.POSITION !== undefined ? json.accessors?.[prim.attributes.POSITION] : null;
      const count = idxAcc?.count ?? posAcc?.count ?? 0;
      tris += Math.floor(count / 3);
    }
    triPerNode[inst.name] = tris;
    triTotal += tris;
  }
  stats.triTotal = triTotal;
  stats.triPerNode = triPerNode;

  const budgetKey = ARCHETYPE_BUDGET[archetype];
  if (budgetKey) {
    const budget = BUDGETS[budgetKey];
    if (triTotal > budget.max) fail('TRI_MAX', `${triTotal} tris exceeds ${archetype} budget of ${budget.max} (raycast perf gate)`);
    if (triTotal < budget.min) warn('TRI_MIN', `${triTotal} tris is under the ${archetype} floor of ${budget.min} — may look too coarse`);
  } else {
    warn('BUDGET_SKIPPED', 'archetype unknown — triangle budget not checked (pass --archetype or --subject)');
  }

  // — Materials on the paintable set —
  const paintableMaterials = new Set();
  let defaultMaterialUsed = false;
  for (const inst of paintable) {
    for (const prim of json.meshes?.[inst.meshIndex]?.primitives || []) {
      if (prim.material === undefined) defaultMaterialUsed = true;
      else paintableMaterials.add(prim.material);
    }
  }
  const materialCount = paintableMaterials.size + (defaultMaterialUsed ? 1 : 0);
  if (materialCount !== 1) {
    fail('MATERIAL_COUNT', `paintable meshes must share exactly 1 material, found ${materialCount}`);
  }
  const totalMaterials = json.materials?.length ?? 0;
  if (totalMaterials > Math.max(1, paintableMaterials.size) + (instances.length - paintable.length)) {
    warn('MATERIAL_EXTRA', `${totalMaterials} materials in file — extras are ignored at load`);
  }
  stats.materials = totalMaterials;

  // — UV attribute presence + combined paintable geometry —
  const positionsAll = [];
  const uvsAll = [];
  const indicesAll = [];
  let vertexBase = 0;
  let uvMissing = false;
  let sparse = false;

  for (const inst of paintable) {
    for (const prim of json.meshes?.[inst.meshIndex]?.primitives || []) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      if (prim.attributes?.TEXCOORD_0 === undefined) {
        uvMissing = true;
        fail('UV_MISSING', `${inst.name}: primitive has no TEXCOORD_0 — the paint mask cannot be addressed`);
        continue;
      }
      if (prim.attributes?.TEXCOORD_1 !== undefined) {
        warn('UV_EXTRA_SET', `${inst.name}: TEXCOORD_1 present — only TEXCOORD_0 is used`);
      }
      try {
        const pos = readAccessor(json, bin, prim.attributes.POSITION);
        const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
        const vertCount = pos.length / 3;
        let nonFinite = 0;
        for (let v = 0; v < vertCount; v++) {
          const [wx, wy, wz] = transformPoint(inst.worldMatrix, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
          if (!(Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz))) nonFinite++;
          positionsAll.push(wx, wy, wz);
          uvsAll.push(uv[v * 2], uv[v * 2 + 1]);
        }
        // NaN geometry can never be raycast-hit in-game; without this gate it
        // slips through every other check (NaN fails all comparisons).
        if (nonFinite > 0) {
          fail('POS_NONFINITE', `${inst.name}: ${nonFinite} vertex position(s) are NaN/Infinity`);
        }
        if (prim.indices !== undefined) {
          const idx = readAccessor(json, bin, prim.indices);
          let outOfRange = 0;
          for (let i = 0; i < idx.length; i++) {
            if (idx[i] >= vertCount) outOfRange++;
            indicesAll.push(idx[i] + vertexBase);
          }
          if (outOfRange > 0) {
            fail('INDEX_RANGE', `${inst.name}: ${outOfRange} index value(s) exceed the ${vertCount}-vertex buffer`);
          }
        } else {
          for (let i = 0; i < vertCount; i++) indicesAll.push(i + vertexBase);
        }
        vertexBase += vertCount;
      } catch (err) {
        if (/sparse/.test(err.message)) { sparse = true; fail('ACCESSOR_SPARSE', err.message); }
        else fail('ACCESSOR', `${inst.name}: ${err.message}`);
      }
    }
  }

  // — UV atlas gates —
  if (!uvMissing && !sparse && indicesAll.length >= 3) {
    const raster = rasterizeUV({
      uvs: new Float32Array(uvsAll),
      positions: new Float32Array(positionsAll),
      indices: indicesAll,
      size: gridSize,
    });
    const coverage = raster.coveredCount / (gridSize * gridSize);
    const overlap = raster.conflictCount / Math.max(1, raster.coveredCount);
    const stacked = raster.multiCount / Math.max(1, raster.coveredCount);
    const eroded = countMask(erodeMask(raster.covered, gridSize));
    stats.uv = {
      coverage: +coverage.toFixed(4),
      overlap: +overlap.toFixed(4),
      stacked: +stacked.toFixed(4),
      coveredTexels: raster.coveredCount,
      erodedTexels: eroded,
      degenerate: raster.degenerateUV,
      degenerateWorld: raster.degenerateWorld,
      inverted: raster.invertedUV,
      outOfBounds: raster.uvOutOfBounds,
      densityP05: raster.density ? +raster.density.p05.toFixed(1) : null,
      densityP95: raster.density ? +raster.density.p95.toFixed(1) : null,
      densityRatio: raster.density ? +raster.density.ratio.toFixed(2) : null,
    };

    if (raster.badIndexTriangles > 0) fail('INDEX_RANGE', `${raster.badIndexTriangles} triangle(s) reference out-of-range vertices`);
    if (raster.nonFiniteUV > 0) fail('UV_NONFINITE', `${raster.nonFiniteUV} triangle(s) have NaN/Infinity UVs`);
    if (raster.nonFinitePositions > 0) fail('POS_NONFINITE', `${raster.nonFinitePositions} triangle(s) have NaN/Infinity positions`);
    if (raster.uvOutOfBounds > 0) fail('UV_BOUNDS', `${raster.uvOutOfBounds} referenced vertices have UVs outside [0,1]`);
    if (coverage < MIN_UV_COVERAGE_FRACTION) fail('UV_COVERAGE', `atlas coverage ${(coverage * 100).toFixed(1)}% is below ${MIN_UV_COVERAGE_FRACTION * 100}% — texel density will suffer`);
    if (overlap > MAX_UV_OVERLAP_FRACTION) fail('UV_OVERLAP', `${(overlap * 100).toFixed(2)}% of covered texels are claimed by distant surface points (mirrored/stacked UVs) — limit ${MAX_UV_OVERLAP_FRACTION * 100}%`);
    // Backstop for stacked islands closer than the conflict epsilon (thin
    // double-sided shells): legitimate seam double-claims are O(perimeter).
    if (stacked > MAX_UV_STACKED_FRACTION) {
      fail('UV_STACKED', `${(stacked * 100).toFixed(1)}% of covered texels are claimed by multiple triangles — stacked/double-sided UV islands`);
    } else if (stacked > WARN_UV_STACKED_FRACTION) {
      warn('UV_STACKED', `${(stacked * 100).toFixed(1)}% of covered texels are multiply claimed — check for partially stacked islands`);
    }
    if (raster.degenerateUV > 0) fail('UV_DEGENERATE', `${raster.degenerateUV} zero-area UV triangle(s)`);
    if (raster.degenerateWorld > 0) {
      warn('UV_DEGENERATE_WORLD', `${raster.degenerateWorld} triangle(s) have zero 3D area — their texels are excluded from completion`);
    }
    if (raster.invertedUV > 0) warn('UV_INVERTED', `${raster.invertedUV} UV triangle(s) with flipped winding — fine if they are unique islands (mirror-sharing is caught by the overlap gate)`);
    if (raster.density && raster.density.ratio > MAX_TEXEL_DENSITY_RATIO) {
      fail('UV_DENSITY', `texel density p95/p05 ratio ${raster.density.ratio.toFixed(2)} exceeds ${MAX_TEXEL_DENSITY_RATIO}× — brush size would be visibly inconsistent`);
    }
    if (eroded === 0) fail('UV_ERODED_EMPTY', 'no texels survive 1-texel erosion — islands too thin to ever reach 100% clean');
  }

  // — Bounding box / origin / scale —
  if (positionsAll.length > 0 || instances.length > 0) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const inst of instances) {
      for (const prim of json.meshes?.[inst.meshIndex]?.primitives || []) {
        if (prim.attributes?.POSITION === undefined) continue;
        try {
          const pos = readAccessor(json, bin, prim.attributes.POSITION);
          for (let v = 0; v < pos.length / 3; v++) {
            const [wx, wy, wz] = transformPoint(inst.worldMatrix, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
            if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
            if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
            if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
          }
        } catch { /* accessor failures already reported above */ }
      }
    }
    if (Number.isFinite(minX)) {
      const dims = [maxX - minX, maxY - minY, maxZ - minZ];
      stats.dims = dims.map((d) => +d.toFixed(4));
      stats.bboxMin = [minX, minY, minZ].map((d) => +d.toFixed(4));
      const height = dims[1] || 1e-6;
      const maxDim = Math.max(...dims);

      if (Math.abs(minY) > Math.max(0.02, 0.05 * height)) {
        fail('ORIGIN_Y', `bbox min.y = ${minY.toFixed(3)}m — origin must sit at the bottom contact point (min.y ≈ 0)`);
      }
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      if (Math.abs(cx) > 0.1 * maxDim || Math.abs(cz) > 0.1 * maxDim) {
        fail('ORIGIN_CENTER', `bbox center (${cx.toFixed(3)}, ${cz.toFixed(3)}) is off the Y axis — origin must be bottom-center`);
      }
      if (targetDims) {
        targetDims.forEach((target, axis) => {
          const lo = target * (1 - DIMS_TOLERANCE);
          const hi = target * (1 + DIMS_TOLERANCE);
          if (dims[axis] < lo || dims[axis] > hi) {
            fail('DIMS', `${'WHD'[axis]} dimension ${dims[axis].toFixed(3)}m outside ±${DIMS_TOLERANCE * 100}% of target ${target}m`);
          }
        });
      }
      if (maxDim > 10 || maxDim < 0.05) {
        warn('SCALE_SUSPECT', `largest dimension ${maxDim.toFixed(3)}m — check the model is exported in meters`);
      }
    }
  }

  // — Textures —
  const materialIndex = paintableMaterials.size === 1 ? [...paintableMaterials][0] : null;
  const material = materialIndex !== null ? json.materials?.[materialIndex] : null;
  if (material) {
    const pbr = material.pbrMetallicRoughness || {};
    const baseTex = pbr.baseColorTexture;
    if (!baseTex) {
      warn('TEX_NONE', 'no baseColorTexture — the subject will render with its flat material color');
    } else {
      const texture = json.textures?.[baseTex.index];
      const image = json.images?.[texture?.source];
      if (!image?.uri || image.uri.startsWith('data:')) {
        const bytes2 = imageBytes(json, bin, texture?.source);
        const dims = bytes2 ? sniffImageDims(bytes2) : { format: 'unknown', width: 0, height: 0 };
        stats.texture = dims;
        if (dims.format === 'unknown' || dims.width === 0 || dims.height === 0) {
          fail('TEX_UNDECODABLE', `base color texture is not decodable PNG/JPEG (sniffed ${dims.format}, ${dims.width}×${dims.height})`);
        } else {
          if (Math.max(dims.width, dims.height) > MAX_TEXTURE_DIM) {
            fail('TEX_SIZE', `base color texture ${dims.width}×${dims.height} exceeds ${MAX_TEXTURE_DIM}px`);
          }
          if (dims.format === 'jpeg') warn('TEX_FORMAT', 'base color is JPEG — PNG preferred (no compression artifacts on the clean reveal)');
          if (dims.width !== dims.height) warn('TEX_NONSQUARE', `texture ${dims.width}×${dims.height} is not square`);
          else if ((dims.width & (dims.width - 1)) !== 0) warn('TEX_NPOT', `texture size ${dims.width} is not a power of two`);
        }
      }
    }
    // The "all textures embedded" rule applies to every image slot, not just
    // the base color.
    for (const [i, image] of (json.images ?? []).entries()) {
      if (image.uri && !image.uri.startsWith('data:')) {
        fail('TEX_EXTERNAL', `images[${i}] references external file "${image.uri}" — all textures must be embedded in the GLB`);
      }
    }
    for (const [slot, present] of [
      ['normalTexture', material.normalTexture],
      ['occlusionTexture', material.occlusionTexture],
      ['emissiveTexture', material.emissiveTexture],
      ['metallicRoughnessTexture', pbr.metallicRoughnessTexture],
    ]) {
      if (present) warn('TEX_EXTRA', `${slot} present — stripped at load (stylized flat-lit look)`);
    }
  }

  return { pass: failures.length === 0, failures, warnings, stats };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { files: [], archetype: null, subject: null, dims: null, grid: 512, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--archetype') opts.archetype = argv[++i];
    else if (arg === '--subject') opts.subject = argv[++i];
    else if (arg === '--grid') opts.grid = parseInt(argv[++i], 10);
    else if (arg === '--dims') {
      const raw = argv[++i];
      const dims = raw.split(/[x×]/i).map(Number);
      if (dims.length !== 3 || dims.some((d) => !Number.isFinite(d) || d < 0)) {
        throw new Error(`--dims must be WxHxD in meters, got "${raw}"`);
      }
      opts.dims = dims;
    }
    else if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
    else opts.files.push(arg);
  }
  return opts;
}

async function tryLoadManifest(repoRoot) {
  const manifestPath = path.join(repoRoot, 'src', 'subjects', 'manifest.js');
  if (!existsSync(manifestPath)) return null;
  try {
    // The manifest keeps Vite-specific imports inside lazy thunks precisely so
    // this Node-side import works; only the metadata is touched here.
    const mod = await import(new URL(`file://${manifestPath}`));
    return mod.SUBJECTS ?? mod.default ?? null;
  } catch {
    return null;
  }
}

function scanDefaultAssets(repoRoot) {
  const found = [];
  const subjectsDir = path.join(repoRoot, 'assets', 'models', 'subjects');
  if (existsSync(subjectsDir)) {
    for (const sub of readdirSync(subjectsDir)) {
      const dir = path.join(subjectsDir, sub);
      if (!statSync(dir).isDirectory()) continue;
      for (const f of readdirSync(dir)) {
        if (f.endsWith('.glb') && !f.endsWith('-rigged.glb')) found.push({ file: path.join(dir, f), subjectId: sub });
      }
    }
  }
  const stagingDir = path.join(repoRoot, 'assets', 'models', 'staging');
  if (existsSync(stagingDir)) {
    const walk = (dir) => {
      for (const f of readdirSync(dir)) {
        const p = path.join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith('.glb')) found.push({ file: p, archetype: 'staging' });
      }
    };
    walk(stagingDir);
  }
  return found;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = await tryLoadManifest(repoRoot);

  let targets;
  if (opts.files.length > 0) {
    targets = opts.files.map((file) => ({ file, subjectId: opts.subject }));
  } else {
    targets = scanDefaultAssets(repoRoot);
    if (targets.length === 0) {
      console.log('No subject GLBs found under assets/models/ — nothing to validate.');
      process.exit(0);
    }
  }

  const reports = [];
  for (const target of targets) {
    let archetype = target.archetype ?? opts.archetype;
    let targetDims = opts.dims;
    const entry = manifest && target.subjectId
      ? (Array.isArray(manifest) ? manifest.find((s) => s.id === target.subjectId) : manifest[target.subjectId])
      : null;
    if (entry) {
      archetype = archetype ?? entry.archetype;
      targetDims = targetDims ?? entry.targetDims;
    }

    let report;
    try {
      const bytes = readFileSync(target.file);
      report = validateGLB(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
        archetype,
        targetDims,
        gridSize: opts.grid,
      });
    } catch (err) {
      report = { pass: false, failures: [{ code: 'IO', message: err.message }], warnings: [], stats: {} };
    }
    // --subject exists to apply the budget/dims gates; silently skipping them
    // when the manifest can't resolve would accept models the gates should
    // reject. Fail closed.
    if (opts.subject && target.subjectId === opts.subject && !entry) {
      report.pass = false;
      report.failures.push({
        code: 'SUBJECT_UNRESOLVED',
        message: manifest
          ? `subject "${opts.subject}" not found in src/subjects/manifest.js — pass --archetype and --dims explicitly`
          : 'src/subjects/manifest.js missing or unreadable — pass --archetype and --dims explicitly',
      });
    }
    reports.push({ file: target.file, archetype: archetype ?? null, ...report });
  }

  if (opts.json) {
    console.log(JSON.stringify(reports, null, 2));
  } else {
    for (const r of reports) {
      console.log(`\n${r.pass ? 'PASS' : 'FAIL'}  ${r.file}${r.archetype ? `  [${r.archetype}]` : ''}`);
      for (const f of r.failures) console.log(`  ✗ ${f.code}: ${f.message}`);
      for (const w of r.warnings) console.log(`  ⚠ ${w.code}: ${w.message}`);
      if (r.stats.triTotal !== undefined) console.log(`  tris: ${r.stats.triTotal}`);
      if (r.stats.uv) {
        console.log(`  uv: coverage ${(r.stats.uv.coverage * 100).toFixed(1)}%  overlap ${(r.stats.uv.overlap * 100).toFixed(2)}%  density ratio ${r.stats.uv.densityRatio ?? 'n/a'}`);
      }
      if (r.stats.dims) console.log(`  dims: ${r.stats.dims.map((d) => d.toFixed(3)).join(' × ')} m`);
    }
    console.log('');
  }

  process.exit(reports.every((r) => r.pass) ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(2);
  });
}
