import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSeededRng,
  deriveSeed,
  generateLevel,
  regionContains,
} from '../src/levels.js';
import {
  NOZZLE_SHAPES,
  composeTierShape,
  tierForRank,
} from '../src/progression.js';
import {
  advanceStreak,
  computeParForWave,
} from '../src/streak.js';

const CAMPAIGN_SEED = 0x12345678;

function connectedCellCount(region) {
  const first = region.playableCells[0];
  const visited = new Uint8Array(region.data.length);
  const queue = new Uint32Array(region.playableCells.length);
  let read = 0;
  let write = 1;
  queue[0] = first;
  visited[first] = 1;

  while (read < write) {
    const index = queue[read++];
    const x = index % region.width;
    const neighbors = [
      x > 0 ? index - 1 : -1,
      x + 1 < region.width ? index + 1 : -1,
      index >= region.width ? index - region.width : -1,
      index + region.width < region.data.length ? index + region.width : -1,
    ];
    for (const neighbor of neighbors) {
      if (neighbor < 0 || visited[neighbor] || region.data[neighbor] === 0) continue;
      visited[neighbor] = 1;
      queue[write++] = neighbor;
    }
  }
  return write;
}

test('authored onboarding stays simple before the procedural transition', () => {
  const levels = [1, 2, 3, 4].map((wave) => generateLevel(wave, CAMPAIGN_SEED));
  assert.deepEqual(levels.map((level) => level.archetype), [
    'circle',
    'rectangle',
    'rectangle',
    'rectangle',
  ]);
  assert.deepEqual(levels.map((level) => level.debris.targetPieces), [14, 22, 30, 40]);
  assert.equal(levels[3].dirtyAssetKey, 'concrete-grime');
  assert.equal(levels[3].cleanAssetKey, 'wood-siding');
});

test('late jobs are deterministic, connected, bounded endless mazes', () => {
  const levelSix = generateLevel(6, CAMPAIGN_SEED);
  for (const wave of [7, 25, 10_000]) {
    const level = generateLevel(wave, CAMPAIGN_SEED);
    assert.equal(level.archetype, 'maze');
    assert.equal(level.topology.connected, true);
    assert.ok(level.region.playableCells.length > 0);
    assert.equal(connectedCellCount(level.region), level.region.playableCells.length);
    assert.ok(level.region.bounds.minX >= -80 && level.region.bounds.maxX <= 80);
    assert.ok(level.region.bounds.minY >= -60 && level.region.bounds.maxY <= 60);

    const original = level;
    for (let eviction = 1; eviction <= 5; eviction++) {
      generateLevel(wave, CAMPAIGN_SEED + eviction * 97);
    }
    const regenerated = generateLevel(wave, CAMPAIGN_SEED);
    assert.notStrictEqual(regenerated, original);
    assert.equal(regenerated.region.signature, level.region.signature);
    assert.deepEqual(regenerated.debris, level.debris);

    const rng = createSeededRng(level.seed);
    for (let sample = 0; sample < 40; sample++) {
      const [x, y] = level.shape.sample(rng);
      assert.equal(regionContains(level.region, x, y), true);
    }
  }
  assert.ok(generateLevel(7, CAMPAIGN_SEED).region.playableArea > levelSix.region.playableArea);
  assert.notEqual(
    generateLevel(25, CAMPAIGN_SEED).region.signature,
    generateLevel(25, CAMPAIGN_SEED + 1).region.signature,
  );
  assert.notEqual(
    deriveSeed(CAMPAIGN_SEED, 50),
    deriveSeed(CAMPAIGN_SEED, 50 + 0x100000000),
  );
});

test('surface material roles never treat wood as removable grime', () => {
  const dirtyKeys = new Set(['concrete-grime', 'ground-grime']);
  const cleanKeys = new Set(['white-polystyrene', 'wood-siding']);
  for (const wave of [1, 4, 5, 6, 7, 25, 100, 10_000]) {
    const level = generateLevel(wave, CAMPAIGN_SEED);
    assert.equal(dirtyKeys.has(level.dirtyAssetKey), true);
    assert.equal(cleanKeys.has(level.cleanAssetKey), true);
    assert.notEqual(level.dirtyAssetKey, 'wood-siding');
  }
});

test('pressure is gated, hard-earned, replay-safe, and losable', () => {
  let progress = {
    version: 2,
    generatorVersion: 1,
    campaignSeed: CAMPAIGN_SEED,
    levelIndex: 1,
    streakCount: 0,
    shapeRank: 0,
    shields: 0,
    pressureRating: 0,
    pressureTier: 0,
    lastRatedLevel: 0,
    pendingResult: null,
  };
  const perfect = { stars: 3, ratingDelta: 3 };
  for (let level = 1; level <= 14; level++) {
    progress = advanceStreak(progress, perfect, level).progress;
    if (level < 4) assert.equal(progress.pressureTier, 0);
    if (level === 4) assert.equal(progress.pressureTier, 1);
    if (level === 8) assert.equal(progress.pressureTier, 2);
  }
  assert.equal(progress.pressureTier, 3);
  assert.equal(progress.pressureRating, 28);

  const beforeReplay = structuredClone(progress);
  const replay = advanceStreak(progress, perfect, 14);
  assert.equal(replay.event.type, 'replay-no-reward');
  assert.deepEqual(replay.progress, beforeReplay);

  const poor = { stars: 1, ratingDelta: -4 };
  progress = advanceStreak(progress, poor, 15).progress;
  progress = advanceStreak(progress, poor, 16).progress;
  assert.equal(progress.pressureTier, 3);
  progress = advanceStreak(progress, poor, 17).progress;
  assert.equal(progress.pressureTier, 2);
});

test('late par remains normalized to the equipped loadout after clamping', () => {
  const level = generateLevel(1_000, CAMPAIGN_SEED);
  const base = composeTierShape(tierForRank(0), NOZZLE_SHAPES[0]);
  const max = composeTierShape(tierForRank(3), NOZZLE_SHAPES[3]);
  const basePar = computeParForWave(1_000, level.debris.targetPieces, level.difficulty, base);
  const maxPar = computeParForWave(1_000, level.debris.targetPieces, level.difficulty, max);
  assert.ok(maxPar.throughput > basePar.throughput);
  assert.ok(maxPar.parTime < basePar.parTime);
  assert.equal(max.armorDamage, 3);
});
