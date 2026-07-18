import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bakeCoverage } from '../src/subjects/uvCoverage.js';
import { quadGeo } from './helpers/fixtures.mjs';

test('minY excludes unreachable texels from the completion denominator', () => {
  // A unit quad standing from y=0 to y=1 with a full-atlas island.
  const geo = quadGeo();
  const all = bakeCoverage({ ...geo, size: 128 });
  const above = bakeCoverage({ ...geo, size: 128, minY: 0.5 });

  assert.ok(all.erodedCount > 0);
  const ratio = above.erodedCount / all.erodedCount;
  assert.ok(ratio > 0.4 && ratio < 0.6, `expected ~half the texels, got ${ratio.toFixed(3)}`);

  // Excluded texels also leave the zone map, so no zone demands them.
  let submergedZoned = 0;
  for (let i = 0; i < above.zoneMap.length; i++) {
    if (above.zoneMap[i] !== 0 && above.texelPositions[i * 3 + 1] < 0.5) submergedZoned++;
  }
  assert.equal(submergedZoned, 0);
});

test('without minY the full surface counts', () => {
  const geo = quadGeo();
  const bake = bakeCoverage({ ...geo, size: 128 });
  assert.equal(bake.erodedCount, 126 * 126);
});
