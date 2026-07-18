// Shared UV-space triangle rasterizer for the subject asset pipeline.
//
// Two consumers must agree on exactly which texels a mesh's UV atlas claims:
// tools/validate-glb.mjs (coverage / overlap acceptance gates) and the game's
// load-time coverage bake (the denominator of the cleanliness fraction). Any
// drift between them makes 100% cleanliness unreachable, so the rasterization
// lives here once, dependency-free, and DOM-free so `node --test` can import it.
//
// Triangles that could never be painted at runtime (non-finite data,
// out-of-range indices, zero UV area, zero WORLD area — a raycast cannot hit a
// degenerate 3D triangle) are excluded from the coverage mask and surfaced in
// counters, so the completion denominator only ever contains reachable texels.

// UV triangles below this area (in UV units²) cannot be painted reliably and
// are reported as degenerate rather than rasterized.
const DEGENERATE_UV_AREA = 1e-10;

// Referenced vertices may exceed [0,1] by this much before counting as
// out-of-bounds; exporters commonly land exactly on the boundary.
const UV_BOUNDS_EPSILON = 1e-3;

function edge(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

// Weighted percentile over [{ v, w }] — used so sliver triangles cannot skew
// the texel-density gate the way a raw min/max would.
function weightedPercentile(entries, q) {
  if (entries.length === 0) return 0;
  const sorted = entries.slice().sort((a, b) => a.v - b.v);
  const total = sorted.reduce((s, e) => s + e.w, 0);
  const target = q * total;
  let acc = 0;
  for (const e of sorted) {
    acc += e.w;
    if (acc >= target) return e.v;
  }
  return sorted[sorted.length - 1].v;
}

/**
 * Rasterize a mesh's UV triangles into a size×size texel grid.
 *
 * @param {Object} opts
 * @param {Float32Array|number[]} opts.uvs      xy pairs, one per vertex
 * @param {ArrayLike<number>|null} [opts.indices]  triangle indices; null = sequential
 * @param {Float32Array|number[]|null} [opts.positions]  xyz per vertex (world/object
 *        space). Enables overlap-conflict detection, per-texel positions,
 *        texel-density stats, and world-degenerate exclusion.
 * @param {number} [opts.size=512]              grid resolution
 * @param {number|null} [opts.conflictEpsilon]  world distance treated as "same
 *        point" for overlap conflicts; default = a few texels' worth of world
 *        distance (derived from mean texel density), floored by a small
 *        fraction of the referenced bbox diagonal
 * @returns {{
 *   size: number,
 *   covered: Uint8Array, hitCount: Uint8Array, conflict: Uint8Array,
 *   texelPositions: Float32Array|null,
 *   coveredCount: number, multiCount: number, conflictCount: number,
 *   degenerateUV: number, degenerateWorld: number,
 *   nonFiniteUV: number, nonFinitePositions: number, badIndexTriangles: number,
 *   invertedUV: number, uvOutOfBounds: number,
 *   triangleCount: number,
 *   density: { p05: number, p95: number, ratio: number, mean: number }|null,
 *   conflictEpsilon: number|null,
 * }}
 */
export function rasterizeUV({ uvs, indices = null, positions = null, size = 512, conflictEpsilon = null }) {
  const vertexCount = uvs.length / 2;
  const triangleCount = Math.floor((indices ? indices.length : vertexCount) / 3);

  // ── Pass 0: validate triangles, gather stats, decide what rasterizes ──────
  const skip = new Uint8Array(triangleCount);
  const referenced = new Uint8Array(vertexCount);
  let badIndexTriangles = 0;
  let nonFiniteUV = 0;
  let nonFinitePositions = 0;
  let degenerateUV = 0;
  let degenerateWorld = 0;
  let invertedUV = 0;
  const densityEntries = [];

  for (let t = 0; t < triangleCount; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

    // Corrupt indices read undefined -> NaN downstream; exclude loudly.
    if (!(i0 >= 0 && i0 < vertexCount && i1 >= 0 && i1 < vertexCount && i2 >= 0 && i2 < vertexCount)) {
      badIndexTriangles++;
      skip[t] = 1;
      continue;
    }
    referenced[i0] = 1;
    referenced[i1] = 1;
    referenced[i2] = 1;

    const u0 = uvs[i0 * 2], v0 = uvs[i0 * 2 + 1];
    const u1 = uvs[i1 * 2], v1 = uvs[i1 * 2 + 1];
    const u2 = uvs[i2 * 2], v2 = uvs[i2 * 2 + 1];
    if (!(Number.isFinite(u0) && Number.isFinite(v0) && Number.isFinite(u1)
      && Number.isFinite(v1) && Number.isFinite(u2) && Number.isFinite(v2))) {
      nonFiniteUV++;
      skip[t] = 1;
      continue;
    }

    const areaUV2 = edge(u0, v0, u1, v1, u2, v2);
    if (Math.abs(areaUV2) * 0.5 < DEGENERATE_UV_AREA) {
      degenerateUV++;
      skip[t] = 1;
      continue;
    }
    if (areaUV2 < 0) invertedUV++;

    if (positions) {
      let finite = true;
      for (const vi of [i0, i1, i2]) {
        for (let c = 0; c < 3; c++) {
          if (!Number.isFinite(positions[vi * 3 + c])) { finite = false; break; }
        }
        if (!finite) break;
      }
      if (!finite) {
        nonFinitePositions++;
        skip[t] = 1;
        continue;
      }
      const ax = positions[i1 * 3] - positions[i0 * 3];
      const ay = positions[i1 * 3 + 1] - positions[i0 * 3 + 1];
      const az = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
      const bx = positions[i2 * 3] - positions[i0 * 3];
      const by = positions[i2 * 3 + 1] - positions[i0 * 3 + 1];
      const bz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
      const worldArea = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
      // A raycast can never hit a zero-area 3D triangle, so its UV texels are
      // unpaintable and must stay out of the completion denominator.
      if (worldArea < 1e-12) {
        degenerateWorld++;
        skip[t] = 1;
        continue;
      }
      const density = Math.sqrt((Math.abs(areaUV2) * 0.5 * size * size) / worldArea);
      if (Number.isFinite(density)) {
        densityEntries.push({ v: density, w: worldArea });
      }
    }
  }

  let uvOutOfBounds = 0;
  for (let v = 0; v < vertexCount; v++) {
    if (!referenced[v]) continue;
    const u = uvs[v * 2];
    const w = uvs[v * 2 + 1];
    // Non-finite UVs on referenced vertices count as out-of-bounds too.
    if (!(u >= -UV_BOUNDS_EPSILON && u <= 1 + UV_BOUNDS_EPSILON
      && w >= -UV_BOUNDS_EPSILON && w <= 1 + UV_BOUNDS_EPSILON)) {
      uvOutOfBounds++;
    }
  }

  let density = null;
  if (positions && densityEntries.length > 0) {
    let dSum = 0;
    let wSum = 0;
    for (const e of densityEntries) { dSum += e.v * e.w; wSum += e.w; }
    const p05 = weightedPercentile(densityEntries, 0.05);
    const p95 = weightedPercentile(densityEntries, 0.95);
    density = { p05, p95, ratio: p05 > 0 ? p95 / p05 : Infinity, mean: wSum > 0 ? dSum / wSum : 0 };
  }

  let epsSq = 0;
  if (positions) {
    if (conflictEpsilon == null) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let v = 0; v < vertexCount; v++) {
        if (!referenced[v]) continue;
        const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
        if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) continue;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const diag = Number.isFinite(maxX - minX)
        ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
        : 0;
      // Legitimate multi-claims (shared triangle edges) interpolate nearly
      // identical positions, so the epsilon only needs to absorb a few texels
      // of interpolation noise — NOT a fraction of the whole model, which
      // would let thin stacked shells through.
      const texelWorldSize = density && density.mean > 0 ? 1 / density.mean : 0;
      conflictEpsilon = Math.max(3 * texelWorldSize, 0.001 * diag);
    }
    epsSq = conflictEpsilon * conflictEpsilon;
  }

  // ── Pass 1: rasterize ──────────────────────────────────────────────────────
  const covered = new Uint8Array(size * size);
  const hitCount = new Uint8Array(size * size);
  const conflict = new Uint8Array(size * size);
  const texelPositions = positions ? new Float32Array(size * size * 3) : null;
  // First-claimant triangle per texel — lets consumers exclude texels by
  // triangle-level analysis (reachability, wing splits).
  const texelTri = positions ? new Int32Array(size * size).fill(-1) : null;
  // Per-texel AABB of ALL claimant positions makes conflict detection
  // order-independent: any two claimants further than epsilon apart flag the
  // texel, no matter which triangle rasterized first.
  const claimMin = positions ? new Float32Array(size * size * 3) : null;
  const claimMax = positions ? new Float32Array(size * size * 3) : null;
  let multiCount = 0;
  let conflictCount = 0;

  for (let t = 0; t < triangleCount; t++) {
    if (skip[t]) continue;
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

    // Texel space: vertex at uv*size, texel (ix,iy) samples its center.
    const x0 = uvs[i0 * 2] * size, y0 = uvs[i0 * 2 + 1] * size;
    const x1 = uvs[i1 * 2] * size, y1 = uvs[i1 * 2 + 1] * size;
    const x2 = uvs[i2 * 2] * size, y2 = uvs[i2 * 2 + 1] * size;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2) - 0.5));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5));
    if (maxX < minX || maxY < minY) continue;

    const area2 = edge(x0, y0, x1, y1, x2, y2);
    const sign = area2 >= 0 ? 1 : -1;
    const inclusion = Math.abs(area2) * 1e-6;

    for (let iy = minY; iy <= maxY; iy++) {
      const cyTex = iy + 0.5;
      for (let ix = minX; ix <= maxX; ix++) {
        const cxTex = ix + 0.5;
        const w0 = edge(x1, y1, x2, y2, cxTex, cyTex) * sign;
        const w1 = edge(x2, y2, x0, y0, cxTex, cyTex) * sign;
        const w2 = edge(x0, y0, x1, y1, cxTex, cyTex) * sign;
        if (w0 < -inclusion || w1 < -inclusion || w2 < -inclusion) continue;

        const idx = iy * size + ix;
        const prevHits = hitCount[idx];
        if (prevHits < 255) hitCount[idx] = prevHits + 1;
        if (prevHits === 1) multiCount++;
        covered[idx] = 1;

        if (positions) {
          const invArea = 1 / (Math.abs(area2) || 1);
          const b0 = w0 * invArea, b1 = w1 * invArea, b2 = w2 * invArea;
          const px = b0 * positions[i0 * 3] + b1 * positions[i1 * 3] + b2 * positions[i2 * 3];
          const py = b0 * positions[i0 * 3 + 1] + b1 * positions[i1 * 3 + 1] + b2 * positions[i2 * 3 + 1];
          const pz = b0 * positions[i0 * 3 + 2] + b1 * positions[i1 * 3 + 2] + b2 * positions[i2 * 3 + 2];
          const base = idx * 3;
          if (prevHits === 0) {
            texelTri[idx] = t;
            texelPositions[base] = px;
            texelPositions[base + 1] = py;
            texelPositions[base + 2] = pz;
            claimMin[base] = px; claimMin[base + 1] = py; claimMin[base + 2] = pz;
            claimMax[base] = px; claimMax[base + 1] = py; claimMax[base + 2] = pz;
          } else {
            if (px < claimMin[base]) claimMin[base] = px;
            if (py < claimMin[base + 1]) claimMin[base + 1] = py;
            if (pz < claimMin[base + 2]) claimMin[base + 2] = pz;
            if (px > claimMax[base]) claimMax[base] = px;
            if (py > claimMax[base + 1]) claimMax[base + 1] = py;
            if (pz > claimMax[base + 2]) claimMax[base + 2] = pz;
            if (!conflict[idx]) {
              const dx = claimMax[base] - claimMin[base];
              const dy = claimMax[base + 1] - claimMin[base + 1];
              const dz = claimMax[base + 2] - claimMin[base + 2];
              if (dx * dx + dy * dy + dz * dz > epsSq) {
                conflict[idx] = 1;
                conflictCount++;
              }
            }
          }
        }
      }
    }
  }

  let coveredCount = 0;
  for (let i = 0; i < covered.length; i++) coveredCount += covered[i];

  return {
    size,
    covered,
    hitCount,
    conflict,
    texelPositions,
    texelTri,
    coveredCount,
    multiCount,
    conflictCount,
    degenerateUV,
    degenerateWorld,
    nonFiniteUV,
    nonFinitePositions,
    badIndexTriangles,
    invertedUV,
    uvOutOfBounds,
    triangleCount,
    density,
    conflictEpsilon: positions ? conflictEpsilon : null,
  };
}

// 4-neighborhood erosion. The eroded coverage mask is the completion
// denominator: dropping the 1-texel island borders keeps seam-gutter texels
// (which the brush can never fully reach) out of the cleanliness fraction.
export function erodeMask(mask, size, iterations = 1) {
  let src = mask;
  for (let it = 0; it < iterations; it++) {
    const out = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        if (!src[idx]) continue;
        if (x > 0 && src[idx - 1]
          && x < size - 1 && src[idx + 1]
          && y > 0 && src[idx - size]
          && y < size - 1 && src[idx + size]) {
          out[idx] = 1;
        }
      }
    }
    src = out;
  }
  return src === mask ? mask.slice() : src;
}

// 4-neighborhood dilation. The paint clamp uses coverage dilated by 2 texels
// so brush bleed feeds the shader's seam-hiding dilation taps.
export function dilateMask(mask, size, iterations = 1) {
  let src = mask;
  for (let it = 0; it < iterations; it++) {
    const out = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        if (src[idx]
          || (x > 0 && src[idx - 1])
          || (x < size - 1 && src[idx + 1])
          || (y > 0 && src[idx - size])
          || (y < size - 1 && src[idx + size])) {
          out[idx] = 1;
        }
      }
    }
    src = out;
  }
  return src === mask ? mask.slice() : src;
}

export function countMask(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  return n;
}
