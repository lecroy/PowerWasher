import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rasterizeUV, erodeMask, dilateMask, countMask } from '../tools/uvRaster.mjs';
import { quadGeo, mergeGeo, sphereGeo } from './helpers/fixtures.mjs';

const SIZE = 64;

test('full-atlas quad covers every texel with no conflicts', () => {
  const geo = quadGeo();
  const r = rasterizeUV({ ...geo, size: SIZE });
  assert.equal(r.coveredCount, SIZE * SIZE);
  assert.equal(r.conflictCount, 0);
  assert.equal(r.degenerateUV, 0);
  assert.equal(r.uvOutOfBounds, 0);
  assert.equal(r.triangleCount, 2);
});

test('separated islands leave the seam gutter uncovered', () => {
  const size = 100;
  const a = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.45, vMax: 0.45 });
  const b = quadGeo({ uMin: 0.55, vMin: 0.55, uMax: 0.95, vMax: 0.95, offset: [2, 0, 0] });
  const r = rasterizeUV({ ...mergeGeo(a, b), size });

  // Two 40×40-texel islands.
  assert.ok(Math.abs(r.coveredCount - 3200) < 200, `coveredCount ${r.coveredCount}`);
  assert.equal(r.conflictCount, 0);

  // The gutter band between the islands (u in [0.46, 0.54]) must stay empty —
  // it is exactly what erosion is protecting the completion fraction from.
  let gutterHits = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 46; x <= 54; x++) gutterHits += r.covered[y * size + x];
  }
  assert.equal(gutterHits, 0);
});

test('mirrored UVs (two islands sharing texels) are flagged as conflicts', () => {
  // Same UV rectangle, two far-apart surface patches — the classic mirrored
  // unwrap that would make cleaning one wing clean the other.
  const a = quadGeo({ uMin: 0.1, vMin: 0.1, uMax: 0.9, vMax: 0.9, offset: [-1, 0, 0] });
  const b = quadGeo({ uMin: 0.1, vMin: 0.1, uMax: 0.9, vMax: 0.9, offset: [1, 0, 0] });
  const r = rasterizeUV({ ...mergeGeo(a, b), size: SIZE });
  assert.ok(r.conflictCount > 0.5 * r.coveredCount,
    `expected most covered texels in conflict, got ${r.conflictCount}/${r.coveredCount}`);
});

test('flipped UV winding is reported but is not a conflict on its own', () => {
  const geo = quadGeo({ uMin: 0.1, vMin: 0.1, uMax: 0.9, vMax: 0.9, flipU: true });
  const r = rasterizeUV({ ...geo, size: SIZE });
  assert.equal(r.invertedUV, 2);
  assert.equal(r.conflictCount, 0);
  assert.ok(r.coveredCount > 0);
});

test('degenerate UV triangles are counted and skipped', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]);
  const uvs = new Float32Array([0.1, 0.1, 0.1, 0.1, 0.5, 0.5]);
  const r = rasterizeUV({ positions, uvs, indices: new Uint32Array([0, 1, 2]), size: SIZE });
  assert.equal(r.degenerateUV, 1);
  assert.equal(r.coveredCount, 0);
});

test('referenced vertices with UVs outside [0,1] are counted', () => {
  const geo = quadGeo({ uMin: 0.5, vMin: 0.2, uMax: 1.5, vMax: 0.8 });
  const r = rasterizeUV({ ...geo, size: SIZE });
  assert.equal(r.uvOutOfBounds, 2);
});

test('erosion removes exactly the 1-texel border ring of a full mask', () => {
  const geo = quadGeo();
  const r = rasterizeUV({ ...geo, size: SIZE });
  const eroded = erodeMask(r.covered, SIZE);
  assert.equal(countMask(eroded), (SIZE - 2) * (SIZE - 2));
  const eroded2 = erodeMask(r.covered, SIZE, 2);
  assert.equal(countMask(eroded2), (SIZE - 4) * (SIZE - 4));
});

test('dilation is a superset of the source mask and grows it', () => {
  const geo = quadGeo({ uMin: 0.3, vMin: 0.3, uMax: 0.6, vMax: 0.6 });
  const r = rasterizeUV({ ...geo, size: SIZE });
  const dilated = dilateMask(r.covered, SIZE);
  for (let i = 0; i < r.covered.length; i++) {
    if (r.covered[i]) assert.equal(dilated[i], 1);
  }
  assert.ok(countMask(dilated) > r.coveredCount);
});

test('flood-painting all covered texels reaches 100% of the eroded denominator', () => {
  // The completion invariant: if the brush can reach every rasterized texel,
  // the eroded coverage mask (the win-condition denominator) must be fully
  // satisfiable — otherwise a level can never complete.
  const a = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.45, vMax: 0.45 });
  const b = quadGeo({ uMin: 0.55, vMin: 0.55, uMax: 0.95, vMax: 0.95, offset: [2, 0, 0] });
  const r = rasterizeUV({ ...mergeGeo(a, b), size: SIZE });
  const eroded = erodeMask(r.covered, SIZE);
  const erodedCount = countMask(eroded);
  assert.ok(erodedCount > 0);
  let painted = 0;
  for (let i = 0; i < eroded.length; i++) {
    if (eroded[i] && r.covered[i]) painted++;
  }
  assert.equal(painted / erodedCount, 1);
});

test('texel density spread reflects UV-area imbalance between islands', () => {
  // Same 1m² world quads, one given 4× the UV area of the other →
  // texels-per-meter differs by √4 = 2×.
  const a = quadGeo({ uMin: 0.0, vMin: 0.0, uMax: 0.4, vMax: 0.4, offset: [-1, 0, 0] });
  const b = quadGeo({ uMin: 0.6, vMin: 0.6, uMax: 0.8, vMax: 0.8, offset: [1, 0, 0] });
  const r = rasterizeUV({ ...mergeGeo(a, b), size: 512 });
  assert.ok(r.density, 'density stats require positions');
  assert.ok(Math.abs(r.density.ratio - 2) < 0.05, `ratio ${r.density.ratio}`);
});

test('UV sphere rasterizes cleanly; zero-area pole triangles are excluded', () => {
  const geo = sphereGeo({ lonSegs: 16, latSegs: 8 });
  const r = rasterizeUV({ ...geo, size: 128 });
  // 16 degenerate triangles per pole (two identical pole vertices). A raycast
  // can never hit them, so their UV texels must stay out of coverage.
  assert.equal(r.degenerateWorld, 32);
  assert.ok(r.coveredCount > 0.8 * 128 * 128, `coverage ${r.coveredCount}`);
  assert.equal(r.conflictCount, 0);
  assert.equal(r.degenerateUV, 0);
  assert.equal(r.uvOutOfBounds, 0);
});

test('triangles with non-finite positions are excluded from coverage', () => {
  const good = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.45, vMax: 0.45 });
  const bad = quadGeo({ uMin: 0.55, vMin: 0.55, uMax: 0.95, vMax: 0.95, offset: [2, 0, 0] });
  bad.positions.fill(NaN);
  const merged = mergeGeo(good, bad);
  const r = rasterizeUV({ ...merged, size: SIZE });
  assert.equal(r.nonFinitePositions, 2);
  // Only the good island may be covered — NaN texels can never be painted at
  // runtime, so letting them into the denominator makes levels uncompletable.
  const goodAlone = rasterizeUV({ ...good, size: SIZE });
  assert.equal(r.coveredCount, goodAlone.coveredCount);
});

test('non-finite UVs cannot poison the density gate', () => {
  // A genuine 5× density violation must still be reported when a NaN-UV
  // triangle is appended (NaN once turned the ratio into NaN, disabling the gate).
  const dense = quadGeo({ uMin: 0.0, vMin: 0.0, uMax: 0.5, vMax: 0.5, offset: [-1, 0, 0] });
  const sparsE = quadGeo({ uMin: 0.6, vMin: 0.6, uMax: 0.7, vMax: 0.7, offset: [1, 0, 0] });
  const nanTri = {
    positions: new Float32Array([5, 0, 0, 6, 0, 0, 6, 1, 0]),
    uvs: new Float32Array([NaN, 0.1, 0.2, NaN, 0.3, 0.3]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const r = rasterizeUV({ ...mergeGeo(dense, sparsE, nanTri), size: 512 });
  assert.equal(r.nonFiniteUV, 1);
  assert.ok(Number.isFinite(r.density.ratio), `ratio ${r.density.ratio}`);
  assert.ok(r.density.ratio > 4, `ratio ${r.density.ratio}`);
});

test('stacked-shell conflicts are independent of triangle order', () => {
  // Three shells sharing one UV island, 0.027 apart — the outer pair is ~2×
  // the epsilon apart. First-claimant-only comparison used to pass the
  // middle-shell-first ordering.
  const shells = (order) => mergeGeo(...order.map((x) =>
    quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [x, 0, 0] })));
  const middleFirst = rasterizeUV({ ...shells([0, -0.027, 0.027]), size: SIZE, conflictEpsilon: 0.028 });
  const edgeFirst = rasterizeUV({ ...shells([-0.027, 0, 0.027]), size: SIZE, conflictEpsilon: 0.028 });
  assert.ok(middleFirst.conflictCount > 0, 'middle-first ordering must flag conflicts');
  assert.equal(middleFirst.conflictCount, edgeFirst.conflictCount);
});

test('out-of-range indices are counted and skipped', () => {
  const geo = quadGeo();
  const indices = new Uint32Array([0, 1, 2, 0, 2, 99]); // second triangle corrupt
  const r = rasterizeUV({ positions: geo.positions, uvs: geo.uvs, indices, size: SIZE });
  assert.equal(r.badIndexTriangles, 1);
  assert.ok(r.coveredCount > 0); // first triangle still rasterizes
});
