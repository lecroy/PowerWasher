import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSeededRng,
  deriveSeed,
  generateLevel,
  LEVEL_GENERATOR_VERSION,
  REGION_MASK_W,
  REGION_WORLD_W,
  regionContains,
} from '../src/levels.js';
import {
  NOZZLE_SHAPES,
  NOZZLE_TIERS,
  cleaningThroughput,
  composeTierShape,
  pressureProgressState,
  tierForRank,
} from '../src/progression.js';
import {
  advanceStreak,
  computeParForWave,
  loadProgress,
} from '../src/streak.js';
import {
  generateVegetationLayout,
  regionIntersectsDisk,
  VEGETATION_CAPACITY,
  VEGETATION_CLEARANCE,
  VEGETATION_EDGE_BELT,
  vegetationPlacementIsClear,
} from '../src/vegetationLayout.js';

const CAMPAIGN_SEED = 0x12345678;

function freshProgress() {
  return {
    version: 2,
    generatorVersion: LEVEL_GENERATOR_VERSION,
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
}

function perfectProgressBefore(wave) {
  let progress = freshProgress();
  const perfect = { stars: 3, ratingDelta: 3 };
  for (let completed = 1; completed < wave; completed++) {
    progress = advanceStreak(progress, perfect, completed).progress;
  }
  return progress;
}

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
  assert.equal(levels[3].dirtyAssetKey, 'green-mildew-grime');
  assert.equal(levels[3].cleanAssetKey, 'wood-siding');
});

test('persisted generator versions keep representative campaign layouts stable', () => {
  assert.equal(LEVEL_GENERATOR_VERSION, 2);
  const legacyFixtures = new Map([
    [1, ['g1-1-e8cd0a0b', '0fcdf731']],
    [4, ['g1-4-d69fd8c6', '539bbe55']],
    [5, ['g1-5-b0b33f20', '09f94fd1']],
    [6, ['g1-6-d2fc19f4', '796c40a4']],
    [7, ['g1-7-e00755f1', '62e6f30d']],
    [8, ['g1-8-e3028efd', 'ce5ad269']],
    [14, ['g1-14-5eb46e67', '958d1981']],
    [25, ['g1-25-ad57ec6f', '5a67a66c']],
    [50, ['g1-50-7d071da0', 'f9b9598e']],
  ]);
  for (const [wave, [id, signature]] of legacyFixtures) {
    const level = generateLevel(wave, CAMPAIGN_SEED, 1);
    assert.equal(level.id, id);
    assert.equal(level.region.signature, signature);
  }

  const walkwayFixtures = new Map([
    [1, ['g2-1-e8cd0a0b', '0fcdf731']],
    [4, ['g2-4-d69fd8c6', '539bbe55']],
    [5, ['g2-5-b0b33f20', '09f94fd1']],
    [6, ['g2-6-d2fc19f4', '796c40a4']],
    [7, ['g2-7-bf331b80', '85fed0bc']],
    [8, ['g2-8-0df4e7ea', 'da458b42']],
    [14, ['g2-14-be43dc21', 'c08b178d']],
    [25, ['g2-25-7d40dbd1', 'dd1e6d77']],
    [50, ['g2-50-966fc82c', 'ea62a575']],
  ]);
  for (const [wave, [id, signature]] of walkwayFixtures) {
    const level = generateLevel(wave, CAMPAIGN_SEED, 2);
    assert.equal(level.id, id);
    assert.equal(level.region.signature, signature);
  }
});

test('authored transitions and procedural walkways survive a fixed-seed connectivity matrix', () => {
  const seeds = [1, CAMPAIGN_SEED, 0xdeadbeef, 0xffffffff];
  const waves = [5, 6, 7, 8, 14, 25, 50, 1_000, 10_000];
  for (const seed of seeds) {
    for (const wave of waves) {
      const level = generateLevel(wave, seed);
      assert.equal(connectedCellCount(level.region), level.region.playableCells.length);
      assert.ok(level.shape.panLimits.minX <= level.shape.startPan.x);
      assert.ok(level.shape.startPan.x <= level.shape.panLimits.maxX);
      assert.ok(level.shape.panLimits.minY <= level.shape.startPan.y);
      assert.ok(level.shape.startPan.y <= level.shape.panLimits.maxY);
    }
  }
});

test('late jobs are deterministic, connected, bounded winding walkways', () => {
  const levelSix = generateLevel(6, CAMPAIGN_SEED);
  for (const wave of [7, 25, 10_000]) {
    const level = generateLevel(wave, CAMPAIGN_SEED);
    assert.equal(level.archetype, 'walkway');
    assert.equal(level.topology.connected, true);
    assert.equal(level.topology.kind, 'monotonic-walkway');
    assert.equal(level.topology.nonAdjacentBranches, 0);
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
  assert.ok(generateLevel(7, CAMPAIGN_SEED).region.playableArea < levelSix.region.playableArea * 1.6);
  assert.notEqual(
    generateLevel(25, CAMPAIGN_SEED).region.signature,
    generateLevel(25, CAMPAIGN_SEED + 1).region.signature,
  );
  assert.notEqual(
    deriveSeed(CAMPAIGN_SEED, 50),
    deriveSeed(CAMPAIGN_SEED, 50 + 0x100000000),
  );
});

test('walkways stay wider than the available sprayer and grow into meaningful pan jobs', () => {
  const cellWidth = REGION_WORLD_W / REGION_MASK_W;
  for (const wave of [7, 10, 11, 13, 19, 23, 50, 10_000]) {
    const level = generateLevel(wave, CAMPAIGN_SEED);
    const progress = perfectProgressBefore(wave);
    const loadout = composeTierShape(
      tierForRank(progress.pressureTier),
      NOZZLE_SHAPES[progress.shapeRank],
    );
    const cleaningWidth = loadout.stampHalfL_px * 2 * cellWidth;
    assert.ok(level.topology.pathWidth >= cleaningWidth * 1.099);
    assert.ok(level.topology.widthToSprayRatio >= 1.099);

    const halfWidthInside = level.topology.pathWidth / 2 - cellWidth * 2;
    let previousMajor = -Infinity;
    for (const checkpoint of level.topology.checkpoints) {
      const major = level.topology.orientation === 'horizontal' ? checkpoint.x : checkpoint.y;
      assert.ok(major > previousMajor);
      previousMajor = major;
      for (const sign of [-1, 1]) {
        assert.equal(regionContains(
          level.region,
          checkpoint.x + checkpoint.normalX * halfWidthInside * sign,
          checkpoint.y + checkpoint.normalY * halfWidthInside * sign,
        ), true);
      }
    }
  }

  const firstWalkway = generateLevel(7, CAMPAIGN_SEED);
  const firstTravel = firstWalkway.shape.panLimits;
  assert.ok(firstTravel.maxX > firstTravel.minX || firstTravel.maxY > firstTravel.minY);
  const lateWalkway = generateLevel(25, CAMPAIGN_SEED);
  assert.ok(lateWalkway.shape.panLimits.maxX > lateWalkway.shape.panLimits.minX);
  assert.ok(lateWalkway.shape.panLimits.maxY > lateWalkway.shape.panLimits.minY);
});

test('surface material roles keep wood clean and cover it with contrasting mildew', () => {
  const dirtyKeys = new Set(['concrete-grime', 'ground-grime', 'green-mildew-grime']);
  const cleanKeys = new Set(['white-polystyrene', 'wood-siding']);
  let woodThemes = 0;
  for (const version of [1, LEVEL_GENERATOR_VERSION]) {
    for (const seed of [1, CAMPAIGN_SEED, 0xdeadbeef]) {
      for (const wave of [1, 4, 5, 6, 7, 8, 14, 25, 50, 100]) {
        const level = generateLevel(wave, seed, version);
        assert.equal(dirtyKeys.has(level.dirtyAssetKey), true);
        assert.equal(cleanKeys.has(level.cleanAssetKey), true);
        assert.notEqual(level.dirtyAssetKey, 'wood-siding');
        if (level.cleanAssetKey === 'wood-siding') {
          assert.equal(level.cleanSparkleStrength, 0);
          assert.ok(level.cleanGlossStrength >= 0.18);
        } else {
          assert.ok(level.cleanSparkleStrength >= 0.14);
          assert.equal(level.cleanGlossStrength, 0);
        }
        if (level.cleanAssetKey !== 'wood-siding') continue;
        woodThemes++;
        assert.equal(level.dirtyAssetKey, 'green-mildew-grime');
        assert.ok(level.dirtyTintBase[1] > level.dirtyTintBase[0] + 0.15);
        assert.ok(level.dirtyTintBase[1] > level.dirtyTintBase[2] + 0.25);
        assert.ok(level.dirtyLift < 0.7);
        assert.equal(level.dirtyTileScale, level.cleanTileScale);
        assert.ok(Math.hypot(
          level.dirtyTintBase[0] - level.cleanTintBase[0],
          level.dirtyTintBase[1] - level.cleanTintBase[1],
          level.dirtyTintBase[2] - level.cleanTintBase[2],
        ) >= 0.3);
      }
    }
  }
  assert.ok(woodThemes > 0);

  const representativeWoodLevels = [
    generateLevel(4, CAMPAIGN_SEED, LEVEL_GENERATOR_VERSION),
    generateLevel(6, CAMPAIGN_SEED, LEVEL_GENERATOR_VERSION),
    generateLevel(11, CAMPAIGN_SEED, 1),
    generateLevel(7, CAMPAIGN_SEED, LEVEL_GENERATOR_VERSION),
  ];
  for (const level of representativeWoodLevels) {
    assert.equal(level.cleanAssetKey, 'wood-siding');
    assert.equal(level.dirtyAssetKey, 'green-mildew-grime');
  }
  for (const wave of [1, 2, 3, 5]) {
    assert.notEqual(
      generateLevel(wave, CAMPAIGN_SEED).dirtyAssetKey,
      'green-mildew-grime',
    );
  }
});

test('pressure is gated, hard-earned, replay-safe, and losable', () => {
  let progress = freshProgress();
  const perfect = { stars: 3, ratingDelta: 3 };
  for (let level = 1; level <= 22; level++) {
    progress = advanceStreak(progress, perfect, level).progress;
    const expectedTier = level < 6 ? 0 : level < 12 ? 1 : level < 22 ? 2 : 3;
    const expectedShape = level < 4 ? 0 : level < 10 ? 1 : level < 18 ? 2 : 3;
    assert.equal(progress.pressureTier, expectedTier);
    assert.equal(progress.shapeRank, expectedShape);
  }
  assert.equal(progress.pressureTier, 3);
  assert.equal(progress.pressureRating, 28);

  const beforeReplay = structuredClone(progress);
  const replay = advanceStreak(progress, perfect, 22);
  assert.equal(replay.event.type, 'replay-no-reward');
  assert.deepEqual(replay.progress, beforeReplay);

  const poor = { stars: 1, ratingDelta: -4 };
  progress = advanceStreak(progress, poor, 23).progress;
  progress = advanceStreak(progress, poor, 24).progress;
  assert.equal(progress.pressureTier, 3);
  progress = advanceStreak(progress, poor, 25).progress;
  assert.equal(progress.pressureTier, 2);

  const gated = pressureProgressState({ pressureTier: 0, pressureRating: 12 }, 5);
  assert.equal(gated.label, 'CLEAR LEVEL 06');
  assert.equal(gated.value, 'READY');
});

test('banked results are reconciled when balance gates move', () => {
  const saved = {
    ...freshProgress(),
    generatorVersion: 1,
    levelIndex: 4,
    streakCount: 3,
    shapeRank: 1,
    shields: 1,
    pressureRating: 12,
    pressureTier: 1,
    lastRatedLevel: 4,
    pendingResult: {
      completedLevel: 4,
      nextLevel: 5,
      streakEvent: {
        type: 'shape-gained',
        shape: NOZZLE_SHAPES[1],
        streakCount: 3,
        shieldGained: true,
      },
      pressureEvent: {
        type: 'pressure-promoted',
        fromTierId: 0,
        fromTierName: NOZZLE_TIERS[0].name,
        toTierId: 1,
        toTierName: NOZZLE_TIERS[1].name,
        rating: 12,
        delta: 3,
      },
    },
  };
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => key === 'pw_progress' ? JSON.stringify(saved) : null,
      setItem() {},
      removeItem() {},
    },
  });
  try {
    const loaded = loadProgress();
    assert.equal(loaded.pressureTier, 0);
    assert.equal(loaded.shapeRank, 0);
    assert.equal(loaded.pendingResult.pressureEvent.type, 'pressure-gained');
    assert.equal(loaded.pendingResult.pressureEvent.toTierName, NOZZLE_TIERS[0].name);
    assert.equal(loaded.pendingResult.streakEvent.type, 'streak-continued');
    assert.equal(loaded.pendingResult.streakEvent.shape.id, 0);
  } finally {
    if (previousDescriptor) Object.defineProperty(globalThis, 'localStorage', previousDescriptor);
    else delete globalThis.localStorage;
  }
});

test('sprayer output stays below the level curve without abrupt gear spikes', () => {
  const base = composeTierShape(NOZZLE_TIERS[0], NOZZLE_SHAPES[0]);
  const baseThroughput = cleaningThroughput(base);
  const levelOne = generateLevel(1, CAMPAIGN_SEED);
  const starterWidth = base.stampHalfL_px * 2 * REGION_WORLD_W / REGION_MASK_W;
  const levelOneWidth = levelOne.region.bounds.maxX - levelOne.region.bounds.minX;
  assert.ok(starterWidth < levelOneWidth);

  const standardRatios = NOZZLE_TIERS.map((tier) => (
    cleaningThroughput(composeTierShape(tier, NOZZLE_SHAPES[0])) / baseThroughput
  ));
  for (let i = 1; i < standardRatios.length; i++) {
    assert.ok(standardRatios[i] > standardRatios[i - 1]);
    assert.ok(standardRatios[i] / standardRatios[i - 1] <= 1.25);
  }

  let maxRatio = 0;
  for (const tier of NOZZLE_TIERS) {
    for (const shape of NOZZLE_SHAPES) {
      const loadout = composeTierShape(tier, shape);
      maxRatio = Math.max(maxRatio, cleaningThroughput(loadout) / baseThroughput);
      assert.ok(loadout.armorDamage <= 2);
    }
  }
  assert.ok(maxRatio <= 1.9);

  let progress = freshProgress();
  let previousWorkload = null;
  const perfect = { stars: 3, ratingDelta: 3 };
  for (let wave = 1; wave <= 23; wave++) {
    const level = generateLevel(wave, CAMPAIGN_SEED);
    const loadout = composeTierShape(
      tierForRank(progress.pressureTier),
      NOZZLE_SHAPES[progress.shapeRank],
    );
    assert.ok(level.difficulty.recommendedPressureRank <= progress.pressureTier);
    const workload = level.region.playableArea
      * level.difficulty.grimeResistance
      / cleaningThroughput(loadout);
    if ([7, 13, 23].includes(wave)) {
      assert.ok(workload >= previousWorkload * 0.9);
    }
    if (wave >= 7) assert.ok(workload <= previousWorkload * 1.55);
    previousWorkload = workload;
    progress = advanceStreak(progress, perfect, wave).progress;
  }
});

test('late par remains normalized to the equipped loadout after clamping', () => {
  const level = generateLevel(1_000, CAMPAIGN_SEED);
  const base = composeTierShape(tierForRank(0), NOZZLE_SHAPES[0]);
  const max = composeTierShape(tierForRank(3), NOZZLE_SHAPES[3]);
  const basePar = computeParForWave(1_000, level.debris.targetPieces, level.difficulty, base);
  const maxPar = computeParForWave(1_000, level.debris.targetPieces, level.difficulty, max);
  assert.ok(maxPar.throughput > basePar.throughput);
  assert.ok(maxPar.parTime < basePar.parTime);
  assert.equal(max.armorDamage, 2);
});

test('edge vegetation is deterministic without changing the level generator', () => {
  const level = generateLevel(12, CAMPAIGN_SEED);
  const first = generateVegetationLayout(level);
  const second = generateVegetationLayout(level);
  assert.equal(first.signature, second.signature);
  assert.deepEqual(first.placements, second.placements);
  assert.equal(level.region.signature, generateLevel(12, CAMPAIGN_SEED).region.signature);

  const alternate = generateVegetationLayout(generateLevel(12, CAMPAIGN_SEED + 1));
  assert.notEqual(first.signature, alternate.signature);
});

test('every vegetation footprint stays in a bounded belt outside the washable mask', () => {
  for (const seed of [CAMPAIGN_SEED, 0xdecafbad, 0x50a5e21d]) {
    for (const wave of [1, 4, 7, 12, 25, 100]) {
      const level = generateLevel(wave, seed);
      const layout = generateVegetationLayout(level);
      assert.ok(layout.instanceCount > 0);
      assert.equal(layout.instanceCount, layout.placements.length);
      assert.ok(layout.instanceCount <= VEGETATION_CAPACITY);
      assert.ok(layout.minClearance >= VEGETATION_CLEARANCE - 1e-9);
      for (const placement of layout.placements) {
        assert.equal(vegetationPlacementIsClear(level.region, placement), true);
        assert.equal(regionIntersectsDisk(
          level.region,
          placement.x,
          placement.y,
          VEGETATION_EDGE_BELT,
        ), true);
      }
    }
  }
});
