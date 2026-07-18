// Load-time coverage bake for a subject mesh: which mask texels count toward
// completion, which body zone each texel belongs to, and how dense the UV
// atlas is at every triangle (for brush-size compensation).
//
// Shares its rasterizer with tools/validate-glb.mjs so the acceptance gate and
// the in-game completion denominator can never disagree. Pure module — no DOM,
// no three.js — so `node --test` exercises it directly.
import { rasterizeUV, erodeMask, dilateMask, countMask } from '../../tools/uvRaster.mjs';

// Zones smaller than this many eroded texels are dropped from the per-zone
// completion minimum: a mis-authored zone volume that catches almost nothing
// must not make a subject impossible to finish.
const MIN_ZONE_TEXELS = 32;

// How far painting may bleed past the covered set, feeding the oil shader's
// seam-hiding dilation taps.
const PAINT_BLEED_TEXELS = 2;

function defaultOctantZones(positions, indices) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const referenced = new Set(indices);
  for (const v of referenced) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const midZ = (minZ + maxZ) / 2;
  const zones = [];
  for (let oy = 0; oy < 2; oy++) {
    for (let oz = 0; oz < 2; oz++) {
      for (let ox = 0; ox < 2; ox++) {
        zones.push({
          name: `octant-${zones.length + 1}`,
          box: [
            [ox ? midX : minX - 1e-3, oy ? midY : minY - 1e-3, oz ? midZ : minZ - 1e-3],
            [ox ? maxX + 1e-3 : midX, oy ? maxY + 1e-3 : midY, oz ? maxZ + 1e-3 : midZ],
          ],
        });
      }
    }
  }
  return zones;
}

function zoneIdAt(zones, x, y, z) {
  for (let i = 0; i < zones.length; i++) {
    const [lo, hi] = zones[i].box;
    if (x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2]) {
      return i + 1;
    }
  }
  return 0;
}

/**
 * @param {Object} opts
 * @param {Float32Array} opts.positions  subject-space xyz per vertex (post-scale)
 * @param {Float32Array} opts.uvs        xy per vertex
 * @param {ArrayLike<number>} opts.indices
 * @param {number} [opts.size=1024]      mask resolution
 * @param {Array|null} [opts.zones]      [{ name, box: [[x,y,z],[x,y,z]], gatedUntil? }]
 *                                       in subject space; null → 8-octant fallback
 * @param {number} [opts.minY=-Infinity] texels whose surface point sits below
 *        this height are excluded from the completion denominator AND the
 *        zone map — the spray can never reach a submerged hull or the
 *        underside pressed against the table, so counting those texels makes
 *        the job uncompletable.
 * @param {Iterable<number>|null} [opts.excludeTriangles] triangle indices the
 *        spray can never hit (tools/bake-reachability.mjs) — under folded
 *        wings, inside cavities, facing the table. Their texels leave the
 *        completion denominator; painting them stays allowed.
 */
export function bakeCoverage({ positions, uvs, indices, size = 1024, zones = null, minY = -Infinity, excludeTriangles = null }) {
  const raster = rasterizeUV({ uvs, positions, indices, size });
  let eroded = erodeMask(raster.covered, size);
  const paintable = dilateMask(raster.covered, size, PAINT_BLEED_TEXELS);

  if (minY > -Infinity) {
    for (let i = 0; i < eroded.length; i++) {
      if (eroded[i] && raster.texelPositions[i * 3 + 1] < minY) eroded[i] = 0;
    }
  }
  if (excludeTriangles) {
    const excluded = excludeTriangles instanceof Set ? excludeTriangles : new Set(excludeTriangles);
    if (excluded.size > 0) {
      for (let i = 0; i < eroded.length; i++) {
        if (eroded[i] && excluded.has(raster.texelTri[i])) eroded[i] = 0;
      }
    }
  }

  // Per-triangle texels-per-world-unit, indexed by faceIndex from the
  // raycaster — the brush radius compensation term.
  const triCount = Math.floor(indices.length / 3);
  const triDensity = new Float32Array(triCount);
  let densitySum = 0;
  let densityWeight = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    const uvArea = Math.abs(
      (uvs[i1 * 2] - uvs[i0 * 2]) * (uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1])
      - (uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1]) * (uvs[i2 * 2] - uvs[i0 * 2]),
    ) * 0.5;
    const ax = positions[i1 * 3] - positions[i0 * 3];
    const ay = positions[i1 * 3 + 1] - positions[i0 * 3 + 1];
    const az = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
    const bx = positions[i2 * 3] - positions[i0 * 3];
    const by = positions[i2 * 3 + 1] - positions[i0 * 3 + 1];
    const bz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
    const worldArea = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    if (worldArea > 1e-12 && uvArea > 1e-12) {
      triDensity[t] = Math.sqrt((uvArea * size * size) / worldArea);
      densitySum += triDensity[t] * worldArea;
      densityWeight += worldArea;
    }
  }
  const meanDensity = densityWeight > 0 ? densitySum / densityWeight : size;
  for (let t = 0; t < triCount; t++) {
    if (triDensity[t] === 0) triDensity[t] = meanDensity;
  }

  // Zone classification over the eroded set (the completion denominator).
  const resolvedZones = (zones && zones.length > 0)
    ? zones.map((z) => ({ ...z }))
    : defaultOctantZones(positions, indices);
  const zoneMap = new Uint8Array(size * size);
  const zoneCounts = new Uint32Array(resolvedZones.length + 1);
  for (let i = 0; i < eroded.length; i++) {
    if (!eroded[i]) continue;
    const id = zoneIdAt(
      resolvedZones,
      raster.texelPositions[i * 3],
      raster.texelPositions[i * 3 + 1],
      raster.texelPositions[i * 3 + 2],
    );
    zoneMap[i] = id;
    zoneCounts[id]++;
  }
  const scoredZoneIds = [];
  for (let z = 1; z <= resolvedZones.length; z++) {
    if (zoneCounts[z] >= MIN_ZONE_TEXELS) scoredZoneIds.push(z);
  }

  return {
    size,
    covered: raster.covered,
    eroded,
    paintable,
    texelPositions: raster.texelPositions,
    zoneMap,
    zones: resolvedZones,
    zoneCounts,
    scoredZoneIds,
    triDensity,
    meanDensity,
    coveredCount: raster.coveredCount,
    erodedCount: countMask(eroded),
    conflictCount: raster.conflictCount,
    degenerateUV: raster.degenerateUV,
  };
}
