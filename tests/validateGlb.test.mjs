import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGLB, parseGLB, sniffImageDims } from '../tools/validate-glb.mjs';
import { buildGLB, planeGeo, quadGeo, mergeGeo, fakePng, fakeJpeg } from './helpers/fixtures.mjs';

const hasFailure = (report, code) => report.failures.some((f) => f.code === code);
const hasWarning = (report, code) => report.warnings.some((w) => w.code === code);

function bodyGLB(geo, options = {}) {
  return buildGLB({
    nodes: [{ name: 'body', ...geo }],
    texture: fakePng(512, 512),
    ...options,
  });
}

test('a spec-conforming staging prop passes', () => {
  const glb = bodyGLB(planeGeo({ n: 20 }));
  const report = validateGLB(glb, { archetype: 'staging' });
  assert.deepEqual(report.failures, []);
  assert.equal(report.pass, true);
  assert.equal(report.stats.triTotal, 800);
  assert.ok(report.stats.uv.coverage > 0.95);
});

test('GLB container roundtrips through parseGLB', () => {
  const { json, bin } = parseGLB(bodyGLB(planeGeo({ n: 2 })));
  assert.equal(json.asset.version, '2.0');
  assert.ok(bin.byteLength > 0);
});

test('missing TEXCOORD_0 is a hard failure', () => {
  const geo = planeGeo({ n: 2 });
  const glb = bodyGLB({ ...geo, uvs: null });
  const report = validateGLB(glb, { archetype: 'staging' });
  assert.ok(hasFailure(report, 'UV_MISSING'));
});

test('baked animations are rejected', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }), { animations: true });
  assert.ok(hasFailure(validateGLB(glb), 'ANIMATIONS'));
});

test('skins are rejected', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }), { skins: true });
  assert.ok(hasFailure(validateGLB(glb), 'SKINS'));
});

test('wrong root node name is rejected', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }), { root: 'Scene' });
  assert.ok(hasFailure(validateGLB(glb), 'NODE_ROOT'));
});

test('a paintable mesh named "body" is required', () => {
  const glb = buildGLB({ nodes: [{ name: 'mesh0', ...planeGeo({ n: 2 }) }] });
  assert.ok(hasFailure(validateGLB(glb), 'NODE_BODY'));
});

test('multiple materials on the paintable mesh are rejected', () => {
  const geo = planeGeo({ n: 2 });
  const half = geo.indices.length / 2;
  const glb = buildGLB({
    nodes: [{
      name: 'body',
      positions: geo.positions,
      uvs: geo.uvs,
      primitives: [
        { indices: geo.indices.slice(0, half), material: 0 },
        { indices: geo.indices.slice(half), material: 1 },
      ],
    }],
    materialCount: 2,
  });
  assert.ok(hasFailure(validateGLB(glb), 'MATERIAL_COUNT'));
});

test('mirrored UV islands fail the overlap gate', () => {
  const a = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [-1, 0, 0] });
  const b = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [1, 0, 0] });
  const glb = bodyGLB(mergeGeo(a, b));
  assert.ok(hasFailure(validateGLB(glb), 'UV_OVERLAP'));
});

test('low atlas coverage fails', () => {
  const glb = bodyGLB(planeGeo({ n: 4, uMax: 0.4, vMax: 0.4 }));
  assert.ok(hasFailure(validateGLB(glb), 'UV_COVERAGE'));
});

test('origin must sit at the bottom of the model', () => {
  const glb = bodyGLB(planeGeo({ n: 2, yBase: -0.5 }));
  assert.ok(hasFailure(validateGLB(glb), 'ORIGIN_Y'));
});

test('forbidden compression extensions are rejected', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }), {
    extensionsRequired: ['KHR_draco_mesh_compression'],
    extensionsUsed: ['KHR_draco_mesh_compression'],
  });
  const report = validateGLB(glb);
  assert.ok(hasFailure(report, 'EXT_REQUIRED'));
  assert.ok(hasFailure(report, 'EXT_FORBIDDEN'));
});

test('triangle budget is enforced per archetype', () => {
  const glb = bodyGLB(planeGeo({ n: 51 })); // 5202 tris > staging max 5000
  const report = validateGLB(glb, { archetype: 'staging' });
  assert.ok(hasFailure(report, 'TRI_MAX'));
});

test('target dimensions gate at ±20%', () => {
  const glb = bodyGLB(planeGeo({ n: 2 })); // 1×1×0 m plane
  const report = validateGLB(glb, { archetype: 'staging', targetDims: [0.3, 0.35, 0] });
  assert.ok(hasFailure(report, 'DIMS'));
});

test('bird archetype requires named wing nodes', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }));
  const report = validateGLB(glb, { archetype: 'bird' });
  assert.ok(hasFailure(report, 'WINGS'));
});

test('oversized textures fail, JPEG only warns', () => {
  const big = bodyGLB(planeGeo({ n: 2 }), { texture: fakePng(2048, 2048) });
  assert.ok(hasFailure(validateGLB(big), 'TEX_SIZE'));

  const jpeg = bodyGLB(planeGeo({ n: 2 }), { texture: fakeJpeg(512, 512), textureMime: 'image/jpeg' });
  const report = validateGLB(jpeg);
  assert.ok(!hasFailure(report, 'TEX_SIZE'));
  assert.ok(hasWarning(report, 'TEX_FORMAT'));
});

test('image dimension sniffing reads PNG and JPEG headers', () => {
  assert.deepEqual(sniffImageDims(fakePng(1024, 512)), { format: 'png', width: 1024, height: 512 });
  assert.deepEqual(sniffImageDims(fakeJpeg(640, 480)), { format: 'jpeg', width: 640, height: 480 });
});

test('node transforms are applied to bounds checks', () => {
  // Same plane, but shifted up via the node transform instead of the
  // geometry — the validator must see world-space positions.
  const glb = buildGLB({
    nodes: [{ name: 'body', ...planeGeo({ n: 2 }), translation: [0, 0.5, 0] }],
    texture: fakePng(512, 512),
  });
  assert.ok(hasFailure(validateGLB(glb), 'ORIGIN_Y'));
});

// ── Regression tests from the adversarial verification pass ─────────────────

test('NaN vertex positions are a hard failure (uncompletable-level guard)', () => {
  const good = planeGeo({ n: 2, uMax: 0.45, vMax: 0.95 });
  const bad = quadGeo({ uMin: 0.55, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [2, 0, 0] });
  bad.positions.fill(NaN);
  const report = validateGLB(bodyGLB(mergeGeo(good, bad)));
  assert.ok(hasFailure(report, 'POS_NONFINITE'));
});

test('stacked shells inside the conflict epsilon fail the stacked gate', () => {
  // Thin double-sided shells 5mm apart share every texel; the overlap gate's
  // epsilon absorbs them, so the multi-claim backstop must catch it.
  const a = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [0, 0, 0] });
  const b = quadGeo({ uMin: 0.05, vMin: 0.05, uMax: 0.95, vMax: 0.95, offset: [0, 0, 0.005] });
  const report = validateGLB(bodyGLB(mergeGeo(a, b)));
  assert.ok(
    hasFailure(report, 'UV_STACKED') || hasFailure(report, 'UV_OVERLAP'),
    `expected a stacking failure, got ${JSON.stringify(report.failures)}`,
  );
});

test('corrupt indices are a hard failure', () => {
  const geo = planeGeo({ n: 2 });
  const indices = Uint32Array.from(geo.indices);
  indices[indices.length - 1] = 9999;
  const report = validateGLB(bodyGLB({ ...geo, indices }));
  assert.ok(hasFailure(report, 'INDEX_RANGE'));
});

test('interleaved vertex layout decodes identically to packed', () => {
  const geo = planeGeo({ n: 4 });
  const packed = validateGLB(bodyGLB(geo), { archetype: 'staging' });
  const interleaved = validateGLB(
    buildGLB({ nodes: [{ name: 'body', ...geo }], texture: fakePng(512, 512), interleave: true }),
    { archetype: 'staging' },
  );
  assert.equal(interleaved.pass, true);
  assert.deepEqual(interleaved.stats.uv, packed.stats.uv);
});

test('normalized integer UVs decode within quantization error', () => {
  const geo = planeGeo({ n: 4 });
  for (const kind of ['u8', 'u16']) {
    const report = validateGLB(
      buildGLB({ nodes: [{ name: 'body', ...geo }], texture: fakePng(512, 512), quantizedUVs: kind }),
      { archetype: 'staging' },
    );
    assert.equal(report.pass, true, `${kind}: ${JSON.stringify(report.failures)}`);
    assert.ok(report.stats.uv.coverage > 0.9, `${kind} coverage ${report.stats.uv.coverage}`);
  }
});

test('accessors overrunning their bufferView are rejected', () => {
  const glb = bodyGLB(planeGeo({ n: 2 }));
  // Corrupt the first accessor's count in the JSON chunk.
  const { json } = parseGLB(glb);
  json.accessors[0].count *= 64;
  const rebuilt = buildFromJson(glb, json);
  assert.ok(hasFailure(validateGLB(rebuilt), 'ACCESSOR'));
});

// ── Table-driven coverage of the remaining failure codes ─────────────────────

const FAILURE_CASES = [
  ['PARSE', () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])],
  ['NO_MESH', () => buildGLB({ nodes: [] })],
  ['CAMERAS', () => bodyGLB(planeGeo({ n: 2 }), { cameras: true })],
  ['PRIM_MODE', () => bodyGLB({ ...planeGeo({ n: 2 }), mode: 1 })],
  ['ACCESSOR_SPARSE', () => bodyGLB({ ...planeGeo({ n: 2 }), sparse: true })],
  ['UV_BOUNDS', () => bodyGLB(quadGeo({ uMin: 0.5, vMin: 0.2, uMax: 1.5, vMax: 0.8 }))],
  ['UV_DEGENERATE', () => bodyGLB({
    positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]),
    uvs: new Float32Array([0.1, 0.1, 0.1, 0.1, 0.9, 0.9, 0.1, 0.9]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  })],
  ['UV_DENSITY', () => bodyGLB(mergeGeo(
    quadGeo({ uMin: 0.0, vMin: 0.0, uMax: 0.7, vMax: 0.7, offset: [-1, 0, 0] }),
    quadGeo({ uMin: 0.8, vMin: 0.8, uMax: 0.9, vMax: 0.9, offset: [1, 0, 0] }),
  ))],
  ['UV_ERODED_EMPTY', () => bodyGLB(quadGeo({ uMin: 0, vMin: 0.5, uMax: 1, vMax: 0.502 }))],
  ['ORIGIN_CENTER', () => buildGLB({
    nodes: [{ name: 'body', ...planeGeo({ n: 2 }), translation: [2, 0, 0] }],
    texture: fakePng(512, 512),
  })],
  ['TEX_EXTERNAL', () => buildGLB({
    nodes: [{ name: 'body', ...planeGeo({ n: 2 }) }],
    imageUri: 'textures/albedo.png',
  })],
  ['TEX_UNDECODABLE', () => bodyGLB(planeGeo({ n: 2 }), { texture: new Uint8Array(64).fill(7) })],
  ['BUFFER_UNSUPPORTED', () => bodyGLB(planeGeo({ n: 2 }), { bufferUri: 'data.bin' })],
  ['SCENES', () => bodyGLB(planeGeo({ n: 2 }), { extraScene: true })],
  ['NODE_BODY_DUP', () => buildGLB({
    nodes: [
      { name: 'body', ...planeGeo({ n: 2 }) },
      { name: 'body', ...quadGeo({ offset: [3, 0, 0] }) },
    ],
    texture: fakePng(512, 512),
  })],
  ['NODE_UNEXPECTED', () => buildGLB({
    nodes: [
      { name: 'body', ...planeGeo({ n: 2 }) },
      { name: 'leftover_junk', ...quadGeo({ offset: [3, 0, 0] }) },
    ],
    texture: fakePng(512, 512),
  })],
];

for (const [code, make] of FAILURE_CASES) {
  test(`failure code ${code} fires`, () => {
    const report = validateGLB(make());
    assert.ok(
      hasFailure(report, code),
      `expected ${code}, got ${JSON.stringify(report.failures.map((f) => f.code))}`,
    );
  });
}

// Rebuild a GLB with a mutated JSON chunk, preserving the BIN chunk.
function buildFromJson(originalGlb, json) {
  const { bin } = parseGLB(originalGlb);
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
