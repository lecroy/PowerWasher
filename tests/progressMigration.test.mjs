import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStoredProgress } from '../src/streak.js';

// A realistic flat-surface-era save: mid-campaign, an earned tier and shape,
// a live streak, and a banked result waiting on its modal.
function v2Save() {
  return {
    version: 2,
    generatorVersion: 2,
    campaignSeed: 123456789,
    levelIndex: 7,
    streakCount: 5,
    shapeRank: 1,
    shields: 1,
    pressureRating: 6,
    pressureTier: 1,
    lastRatedLevel: 7,
    pendingResult: {
      completedLevel: 7,
      nextLevel: 8,
      levelName: 'Front Sidewalk',
      rating: { stars: 3 },
    },
  };
}

test('v2 saves migrate to v3 keeping the whole career', () => {
  const migrated = normalizeStoredProgress(v2Save());
  assert.equal(migrated.version, 3);
  assert.equal(migrated.levelIndex, 7);
  assert.equal(migrated.streakCount, 5);
  assert.equal(migrated.shapeRank, 1);
  assert.equal(migrated.shields, 1);
  assert.equal(migrated.pressureRating, 6);
  assert.equal(migrated.pressureTier, 1);
  assert.equal(migrated.campaignSeed, 123456789);
  // The banked result survives so the reload-restore modal still works.
  assert.equal(migrated.pendingResult?.completedLevel, 7);
  // ...and the Release Wall starts empty.
  assert.deepEqual(migrated.rescued, []);
});

test('v3 saves keep their rescued roster, sanitized', () => {
  const progress = normalizeStoredProgress({
    ...v2Save(),
    version: 3,
    rescued: ['buoy', 'buoy', 42, '', 'seagull', 'x'.repeat(200)],
  });
  assert.equal(progress.version, 3);
  assert.deepEqual(progress.rescued, ['buoy', 'buoy', 'seagull']);
});

test('unknown versions and garbage fall back to a fresh default', () => {
  for (const junk of [null, 'nope', { version: 99 }, { version: '2' }]) {
    const progress = normalizeStoredProgress(junk);
    assert.equal(progress.version, 3);
    assert.equal(progress.levelIndex, 0);
    assert.deepEqual(progress.rescued, []);
  }
});

test('v1 saves still migrate through to v3', () => {
  const progress = normalizeStoredProgress({
    version: 1,
    levelIndex: 4,
    streakCount: 3,
    shapeRank: 1,
    shields: 0,
  });
  assert.equal(progress.version, 3);
  assert.equal(progress.levelIndex, 4);
  assert.equal(progress.streakCount, 3);
  assert.deepEqual(progress.rescued, []);
});
