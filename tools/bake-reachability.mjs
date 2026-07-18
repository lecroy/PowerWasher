// Bake which triangles the pressure washer can actually reach — the general
// fix for uncompletable levels (submerged hulls, body flank under folded
// wings, cavity interiors, undersides pressed against the table).
//
// A triangle is UNREACHABLE when either:
//   - its outward normal ray is blocked by nearby geometry (occlusion:
//     under-wing gaps, cage interiors), or
//   - it faces too steeply downward for the turntable's pitch envelope to
//     ever expose it to the camera.
// Deliberately conservative: wrongly excluding a reachable spot makes the
// job slightly easier; wrongly including an unreachable one bricks the level.
//
// Emits <subject>.reach.json: { unreachable: [triIdx...] }, consumed by
// bakeCoverage(excludeTriangles) via the manifest's `reachability` entry.
//
//   node tools/bake-reachability.mjs <subject.glb> [--block 0.2] [--down -0.55]
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseGLB, readAccessor, collectMeshInstances } from './validate-glb.mjs';

const file = process.argv[2];
if (!file) throw new Error('usage: bake-reachability.mjs <subject.glb> [--block 0.2] [--down -0.55]');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
// Blockers beyond this fraction of the subject height usually leave angular
// access; closer ones (a folded wing plate ~2cm off the flank) do not.
const BLOCK_FRACTION = arg('--block', 0.2);
// Turntable pitch (±0.55) plus perspective margin: surfaces facing further
// down than this can never see the camera.
const DOWN_LIMIT = arg('--down', -0.55);

const bytes = readFileSync(file);
const { json, bin } = parseGLB(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
const instances = collectMeshInstances(json);
const inst = instances[0];
const prim = json.meshes[inst.meshIndex].primitives[0];
const pos = readAccessor(json, bin, prim.attributes.POSITION);
const indices = prim.indices !== undefined
  ? readAccessor(json, bin, prim.indices)
  : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
const m = inst.worldMatrix;

// World-space vertex buffer.
const vertexCount = pos.length / 3;
const world = new Float32Array(vertexCount * 3);
for (let v = 0; v < vertexCount; v++) {
  const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
  world[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
  world[v * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  world[v * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
}

let minX = Infinity, minY = Infinity, minZ = Infinity;
let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
for (let v = 0; v < vertexCount; v++) {
  minX = Math.min(minX, world[v * 3]); maxX = Math.max(maxX, world[v * 3]);
  minY = Math.min(minY, world[v * 3 + 1]); maxY = Math.max(maxY, world[v * 3 + 1]);
  minZ = Math.min(minZ, world[v * 3 + 2]); maxZ = Math.max(maxZ, world[v * 3 + 2]);
}
const height = maxY - minY;
const blockDistance = height * BLOCK_FRACTION;

// ── Uniform grid over triangle AABBs ─────────────────────────────────────────
const GRID = 40;
const pad = height * 0.01;
const gMin = [minX - pad, minY - pad, minZ - pad];
const gSize = [maxX - minX + 2 * pad, maxY - minY + 2 * pad, maxZ - minZ + 2 * pad];
const cellOf = (x, y, z) => [
  Math.max(0, Math.min(GRID - 1, Math.floor((x - gMin[0]) / gSize[0] * GRID))),
  Math.max(0, Math.min(GRID - 1, Math.floor((y - gMin[1]) / gSize[1] * GRID))),
  Math.max(0, Math.min(GRID - 1, Math.floor((z - gMin[2]) / gSize[2] * GRID))),
];
const cells = new Map();
const triCount = Math.floor(indices.length / 3);
const centroid = new Float32Array(triCount * 3);
const normal = new Float32Array(triCount * 3);
for (let t = 0; t < triCount; t++) {
  const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
  let tMinX = Infinity, tMinY = Infinity, tMinZ = Infinity;
  let tMaxX = -Infinity, tMaxY = -Infinity, tMaxZ = -Infinity;
  for (const vi of [i0, i1, i2]) {
    tMinX = Math.min(tMinX, world[vi * 3]); tMaxX = Math.max(tMaxX, world[vi * 3]);
    tMinY = Math.min(tMinY, world[vi * 3 + 1]); tMaxY = Math.max(tMaxY, world[vi * 3 + 1]);
    tMinZ = Math.min(tMinZ, world[vi * 3 + 2]); tMaxZ = Math.max(tMaxZ, world[vi * 3 + 2]);
  }
  const [cx0, cy0, cz0] = cellOf(tMinX, tMinY, tMinZ);
  const [cx1, cy1, cz1] = cellOf(tMaxX, tMaxY, tMaxZ);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = (cx * GRID + cy) * GRID + cz;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(t);
      }
    }
  }
  centroid[t * 3] = (tMinX + tMaxX) / 2;
  // (Refined below with the true centroid/normal.)
  const ax = world[i1 * 3] - world[i0 * 3];
  const ay = world[i1 * 3 + 1] - world[i0 * 3 + 1];
  const az = world[i1 * 3 + 2] - world[i0 * 3 + 2];
  const bx = world[i2 * 3] - world[i0 * 3];
  const by = world[i2 * 3 + 1] - world[i0 * 3 + 1];
  const bz = world[i2 * 3 + 2] - world[i0 * 3 + 2];
  const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz) || 1;
  normal[t * 3] = nx / len; normal[t * 3 + 1] = ny / len; normal[t * 3 + 2] = nz / len;
  centroid[t * 3] = (world[i0 * 3] + world[i1 * 3] + world[i2 * 3]) / 3;
  centroid[t * 3 + 1] = (world[i0 * 3 + 1] + world[i1 * 3 + 1] + world[i2 * 3 + 1]) / 3;
  centroid[t * 3 + 2] = (world[i0 * 3 + 2] + world[i1 * 3 + 2] + world[i2 * 3 + 2]) / 3;
}

// Möller–Trumbore.
function rayTri(ox, oy, oz, dx, dy, dz, t) {
  const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
  const ax = world[i0 * 3], ay = world[i0 * 3 + 1], az = world[i0 * 3 + 2];
  const e1x = world[i1 * 3] - ax, e1y = world[i1 * 3 + 1] - ay, e1z = world[i1 * 3 + 2] - az;
  const e2x = world[i2 * 3] - ax, e2y = world[i2 * 3 + 1] - ay, e2z = world[i2 * 3 + 2] - az;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return Infinity;
  const inv = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-6 || u > 1 + 1e-6) return Infinity;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-6 || u + v > 1 + 1e-6) return Infinity;
  const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return dist > 1e-6 ? dist : Infinity;
}

// 3D DDA over the grid; returns nearest hit distance (excluding `self`).
function raycast(ox, oy, oz, dx, dy, dz, maxDist, self) {
  let [cx, cy, cz] = cellOf(ox, oy, oz);
  const cellW = [gSize[0] / GRID, gSize[1] / GRID, gSize[2] / GRID];
  const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1, stepZ = dz > 0 ? 1 : -1;
  const nextBound = (o, gmin, w, c, step) => gmin + (c + (step > 0 ? 1 : 0)) * w;
  let tMaxX = dx !== 0 ? (nextBound(ox, gMin[0], cellW[0], cx, stepX) - ox) / dx : Infinity;
  let tMaxY = dy !== 0 ? (nextBound(oy, gMin[1], cellW[1], cy, stepY) - oy) / dy : Infinity;
  let tMaxZ = dz !== 0 ? (nextBound(oz, gMin[2], cellW[2], cz, stepZ) - oz) / dz : Infinity;
  const tDeltaX = dx !== 0 ? Math.abs(cellW[0] / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(cellW[1] / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(cellW[2] / dz) : Infinity;

  let best = Infinity;
  const seen = new Set();
  for (let steps = 0; steps < GRID * 3; steps++) {
    const bucket = cells.get((cx * GRID + cy) * GRID + cz);
    if (bucket) {
      for (const t of bucket) {
        if (t === self || seen.has(t)) continue;
        seen.add(t);
        const d = rayTri(ox, oy, oz, dx, dy, dz, t);
        if (d < best) best = d;
      }
    }
    const tNext = Math.min(tMaxX, tMaxY, tMaxZ);
    if (best <= tNext || tNext > maxDist) break;
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) { cx += stepX; tMaxX += tDeltaX; }
    else if (tMaxY <= tMaxZ) { cy += stepY; tMaxY += tDeltaY; }
    else { cz += stepZ; tMaxZ += tDeltaZ; }
    if (cx < 0 || cy < 0 || cz < 0 || cx >= GRID || cy >= GRID || cz >= GRID) break;
  }
  return best;
}

const unreachable = [];
let downFacing = 0;
let occluded = 0;
for (let t = 0; t < triCount; t++) {
  const ny = normal[t * 3 + 1];
  if (ny < DOWN_LIMIT) {
    unreachable.push(t);
    downFacing++;
    continue;
  }
  const ox = centroid[t * 3] + normal[t * 3] * 1e-4;
  const oy = centroid[t * 3 + 1] + normal[t * 3 + 1] * 1e-4;
  const oz = centroid[t * 3 + 2] + normal[t * 3 + 2] * 1e-4;
  const hit = raycast(ox, oy, oz, normal[t * 3], normal[t * 3 + 1], normal[t * 3 + 2], blockDistance, t);
  if (hit < blockDistance) {
    unreachable.push(t);
    occluded++;
  }
}

console.log(`${triCount} triangles: ${unreachable.length} unreachable`
  + ` (${occluded} occluded within ${blockDistance.toFixed(3)}m, ${downFacing} facing below ${DOWN_LIMIT})`);
const outPath = file.replace(/\.glb$/, '.reach.json');
writeFileSync(outPath, JSON.stringify({ unreachable }));
console.log(`wrote ${outPath}`);
