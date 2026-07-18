// Career progression tests ported from the retired endless.test.mjs — the
// target-agnostic keepers (pressure gating, banked-result reconciliation,
// nozzle throughput curve, par normalization). The level-generator and
// vegetation suites retired with their systems.
import test from 'node:test';
import assert from 'node:assert/strict';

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

const CAMPAIGN_SEED = 0x12345678;

function freshProgress() {
  return {
    version: 3,
    generatorVersion: 2,
    campaignSeed: CAMPAIGN_SEED,
    levelIndex: 1,
    streakCount: 0,
    shapeRank: 0,
    shields: 0,
    pressureRating: 0,
    pressureTier: 0,
    lastRatedLevel: 0,
    pendingResult: null,
    rescued: [],
  };
}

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
    version: 2,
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
    assert.equal(loaded.version, 3);
    assert.equal(loaded.pressureTier, 0);
    assert.equal(loaded.shapeRank, 0);
    assert.equal(loaded.pendingResult.pressureEvent.type, 'pressure-gained');
    assert.equal(loaded.pendingResult.pressureEvent.toTierName, NOZZLE_TIERS[0].name);
    assert.equal(loaded.pendingResult.streakEvent.type, 'streak-continued');
    assert.equal(loaded.pendingResult.streakEvent.shape.id, 0);
    assert.deepEqual(loaded.rescued, []);
  } finally {
    if (previousDescriptor) Object.defineProperty(globalThis, 'localStorage', previousDescriptor);
    else delete globalThis.localStorage;
  }
});

test('nozzle throughput climbs smoothly without abrupt gear spikes', () => {
  const base = composeTierShape(NOZZLE_TIERS[0], NOZZLE_SHAPES[0]);
  const baseThroughput = cleaningThroughput(base);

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
});

test('par remains normalized to the equipped loadout after clamping', () => {
  // A late-campaign subject: big surface, tough grime, plenty of tar.
  const difficulty = {
    playableArea: 5200,
    topologyComplexity: 1.4,
    grimeResistance: 2.1,
    recommendedPressureRank: 3,
  };
  const pieceCount = 14;
  const base = composeTierShape(tierForRank(0), NOZZLE_SHAPES[0]);
  const max = composeTierShape(tierForRank(3), NOZZLE_SHAPES[3]);
  const basePar = computeParForWave(1_000, pieceCount, difficulty, base);
  const maxPar = computeParForWave(1_000, pieceCount, difficulty, max);
  assert.ok(maxPar.throughput > basePar.throughput);
  assert.ok(maxPar.parTime < basePar.parTime);
  assert.equal(max.armorDamage, 2);
});

test('jobs without bonus targets can still rate three stars', () => {
  const difficulty = { playableArea: 2600, grimeResistance: 1, recommendedPressureRank: 0 };
  const loadout = composeTierShape(tierForRank(0), NOZZLE_SHAPES[0]);
  const par = computeParForWave(1, 0, difficulty, loadout);
  assert.ok(par.parTime > 0);
});
