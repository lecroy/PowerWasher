// Performance-owned career state. Spray pattern streaks and Pressure Rating
// are both losable; score remains a record and never unlocks gameplay power.
import {
  MAX_PRESSURE_RATING,
  NOZZLE_SHAPES,
  NOZZLE_TIERS,
  cleaningThroughput,
  demoteShape,
  resolvePressureTier,
  shapeForStreak,
  tierForRank,
} from './progression.js';
import { deriveSeed } from './rng.js';

// Legacy save metadata from the flat-surface era. Kept so v1/v2 migrations
// stay byte-stable; the level generator itself is gone.
const LEVEL_GENERATOR_VERSION = 2;

const STORAGE_KEY = 'pw_progress';
const LEGACY_PRESSURE_KEY = 'pw_pressureUnlockScore';
const PROGRESS_VERSION = 3;
const MAX_SHIELDS = 2;
// The Release Wall can only ever grow so far before localStorage bloats.
const MAX_RESCUED_ENTRIES = 500;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function campaignSeed() {
  try {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] || 1;
  } catch {
    return ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0) || 1;
  }
}

function defaultProgress() {
  return {
    version: PROGRESS_VERSION,
    generatorVersion: LEVEL_GENERATOR_VERSION,
    campaignSeed: campaignSeed(),
    levelIndex: 0,
    streakCount: 0,
    shapeRank: 0,
    shields: 0,
    pressureRating: 0,
    pressureTier: 0,
    lastRatedLevel: 0,
    pendingResult: null,
    // v3: subject ids in release order — the Release Wall's source of truth.
    rescued: [],
  };
}

function sanitizeRescued(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 64)
    .slice(-MAX_RESCUED_ENTRIES);
}

function safeLevel(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function migrateV1(parsed) {
  const oldShapeMilestones = [0, 2, 4, 7];
  const ratingEntries = [0, 4, 11, 22];
  const rank = clamp(Math.floor(parsed.shapeRank || 0), 0, 3);
  const streak = Math.max(0, Math.floor(parsed.streakCount || 0));
  const shields = clamp(Math.floor(parsed.shields || 0), 0, MAX_SHIELDS);
  const earned = Math.max(0, streak - oldShapeMilestones[rank]) + shields;
  const nextGate = ratingEntries[rank + 1] ?? (MAX_PRESSURE_RATING + 1);
  const pressureRating = rank === 3
    ? MAX_PRESSURE_RATING
    : Math.min(nextGate - 1, ratingEntries[rank] + earned);
  const levelIndex = safeLevel(parsed.levelIndex);
  // A v1 save had no campaign seed. Derive one from its durable fields so the
  // same legacy save cannot produce a different campaign on every reload.
  const migratedCampaignSeed = deriveSeed(
    0x1e9ac9d5,
    levelIndex + 1,
    ((rank << 24) ^ (streak << 8) ^ shields) >>> 0,
  );
  // levelIndex was the currently playable job in v1. A pressure tier earned by
  // migration may therefore only use gates from already-cleared jobs.
  const eligiblePressureTier = NOZZLE_TIERS.reduce((eligible, tier) => {
    return levelIndex > tier.unlockLevel ? tier.id : eligible;
  }, 0);
  return {
    ...defaultProgress(),
    campaignSeed: migratedCampaignSeed,
    levelIndex,
    streakCount: streak,
    shapeRank: rank,
    shields,
    pressureRating,
    pressureTier: Math.min(rank, eligiblePressureTier),
  };
}

function reconcilePendingResult(result, pressureTier, pressureRating, shapeRank, streakCount) {
  if (!result) return null;
  const currentTier = tierForRank(pressureTier);
  const pressureEvent = result.pressureEvent && typeof result.pressureEvent === 'object'
    ? { ...result.pressureEvent, rating: pressureRating }
    : null;
  if (
    pressureEvent
    && (pressureEvent.type === 'pressure-promoted' || pressureEvent.type === 'pressure-demoted')
  ) {
    if (Number(pressureEvent.toTierId) !== currentTier.id) {
      pressureEvent.type = Number(pressureEvent.delta) < 0 ? 'pressure-lost' : 'pressure-gained';
    }
    pressureEvent.toTierId = currentTier.id;
    pressureEvent.toTierName = currentTier.name;
  }

  const currentShape = NOZZLE_SHAPES[shapeRank] || NOZZLE_SHAPES[0];
  let streakEvent = result.streakEvent && typeof result.streakEvent === 'object'
    ? { ...result.streakEvent, streakCount }
    : null;
  if (streakEvent?.type === 'shape-gained') {
    streakEvent = Number(streakEvent.shape?.id) === currentShape.id
      ? { ...streakEvent, shape: currentShape }
      : {
        type: 'streak-continued',
        shape: currentShape,
        streakCount,
        shieldGained: !!streakEvent.shieldGained,
      };
  } else if (streakEvent?.type === 'demoted') {
    streakEvent = currentShape.id > 0
      ? { ...streakEvent, shape: currentShape }
      : { type: 'streak-lost-no-change', shape: currentShape, streakCount };
  } else if (streakEvent?.shape) {
    streakEvent.shape = currentShape;
  }

  return {
    ...result,
    streakEvent,
    pressureEvent,
  };
}

function sanitizeV2(parsed) {
  const base = defaultProgress();
  const levelIndex = safeLevel(parsed.levelIndex);
  const streakCount = Math.max(0, Math.floor(parsed.streakCount || 0));
  const rawLastRatedLevel = safeLevel(parsed.lastRatedLevel);
  const rawPendingResult = parsed.pendingResult && typeof parsed.pendingResult === 'object'
    ? parsed.pendingResult
    : null;
  // A banked result is only valid for the current job and its immediate next
  // job. Stale/corrupt metadata must not count as proof of deeper progression.
  const validPendingResult = rawPendingResult
    && rawLastRatedLevel === levelIndex
    && safeLevel(rawPendingResult.completedLevel) === levelIndex
    && levelIndex < Number.MAX_SAFE_INTEGER
    && safeLevel(rawPendingResult.nextLevel) === levelIndex + 1
    ? rawPendingResult
    : null;
  const maxRatedLevel = validPendingResult ? levelIndex : Math.max(0, levelIndex - 1);
  const lastRatedLevel = Math.min(rawLastRatedLevel, maxRatedLevel);
  const completedLevel = validPendingResult ? levelIndex : Math.max(0, levelIndex - 1);
  const eligiblePressureTier = NOZZLE_TIERS.reduce((eligible, tier) => {
    return completedLevel >= tier.unlockLevel ? tier.id : eligible;
  }, 0);
  const earnedShapeRank = shapeForStreak(streakCount).id;
  const shapeRank = Math.min(
    clamp(Math.floor(parsed.shapeRank || 0), 0, NOZZLE_SHAPES.length - 1),
    earnedShapeRank,
  );
  const pressureRating = clamp(Math.floor(parsed.pressureRating || 0), 0, MAX_PRESSURE_RATING);
  const pressureTier = Math.min(tierForRank(parsed.pressureTier).id, eligiblePressureTier);
  const pendingResult = reconcilePendingResult(
    validPendingResult,
    pressureTier,
    pressureRating,
    shapeRank,
    streakCount,
  );
  return {
    ...base,
    generatorVersion: Number.isSafeInteger(parsed.generatorVersion)
      ? parsed.generatorVersion
      : LEVEL_GENERATOR_VERSION,
    campaignSeed: Number.isFinite(parsed.campaignSeed)
      ? (parsed.campaignSeed >>> 0) || base.campaignSeed
      : base.campaignSeed,
    levelIndex,
    streakCount,
    shapeRank,
    shields: clamp(Math.floor(parsed.shields || 0), 0, MAX_SHIELDS),
    pressureRating,
    pressureTier,
    lastRatedLevel,
    pendingResult,
    rescued: sanitizeRescued(parsed.rescued),
  };
}

// Version dispatch, exported so migrations are testable without localStorage.
// v2 saves (the flat-surface era) keep their whole career — score, tiers,
// streaks, banked results — and gain an empty Release Wall.
export function normalizeStoredProgress(parsed) {
  if (!parsed || typeof parsed !== 'object') return defaultProgress();
  if (parsed.version === 1) return migrateV1(parsed);
  if (parsed.version === 2 || parsed.version === PROGRESS_VERSION) {
    return sanitizeV2(parsed);
  }
  return defaultProgress();
}

export function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultProgress();
    const parsed = JSON.parse(raw);
    const normalized = normalizeStoredProgress(parsed);
    if (parsed.version !== PROGRESS_VERSION) saveProgress(normalized);
    return normalized;
  } catch {
    return defaultProgress();
  }
}

export function saveProgress(progress) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    // Remove the permanent score unlock only after the v2 state is durable.
    localStorage.removeItem(LEGACY_PRESSURE_KEY);
  } catch {
    // Storage unavailable/quota exceeded — non-fatal, progress stays in memory.
  }
}

// Par is derived from actual generated area, topology, grime resistance, target
// count, and the equipped loadout. Better gear therefore receives a tighter par
// instead of making its own rating trivial to retain.
export function computeParForWave(wave, pieceCount, difficulty = {}, loadout = null) {
  const area = Math.max(1, difficulty.playableArea || pieceCount * 2.5 || 1);
  const topology = Math.max(1, difficulty.topologyComplexity || 1);
  const resistance = Math.max(1, difficulty.grimeResistance || 1);
  const throughput = loadout
    ? Math.max(
      0.25,
      cleaningThroughput(loadout) / cleaningThroughput(NOZZLE_TIERS[0]),
    )
    : 1;
  const baseSeconds = 12 + 0.9 * Math.pow(area, 0.6) + 0.08 * pieceCount;
  const complexityFactor = 1 + Math.max(0, topology - 1) * 0.12;
  const throughputRoot = Math.sqrt(throughput);
  const parTime = clamp(
    baseSeconds * complexityFactor * Math.sqrt(resistance) / throughputRoot,
    15 / throughputRoot,
    240 / throughputRoot,
  );
  return {
    parScore: Math.round(pieceCount * (18 + (difficulty.recommendedPressureRank || 0) * 2)),
    parTime,
    throughput,
  };
}

export function computeStars({
  elapsed,
  peakMultiplier = 1,
  maxCombo = peakMultiplier,
  bonusTargetsRemoved = 0,
  initialTargetCount = 1,
  parTime,
  parScore = 0,
  waveScore = 0,
}) {
  const peak = Math.max(peakMultiplier, maxCombo || 1);
  const time = clamp(parTime / Math.max(0.1, elapsed), 0, 1.25);
  // A job with no bonus targets satisfies the bonus component vacuously —
  // otherwise 3 stars would be mathematically unreachable on such jobs.
  const bonus = initialTargetCount > 0
    ? clamp(bonusTargetsRemoved / initialTargetCount, 0, 1)
    : 1;
  const chain = clamp(peak / 8, 0, 1);
  const performance = 0.7 * time + 0.2 * bonus + 0.1 * chain;
  const stars = performance >= 1.03 ? 3 : performance >= 0.82 ? 2 : 1;
  const ratingDelta = stars === 3 ? 3 : stars === 2 ? 1 : performance >= 0.68 ? -4 : -5;
  const nextTarget = stars === 1 ? 0.82 : stars === 2 ? 1.03 : null;
  return {
    stars,
    performance,
    ratingDelta,
    keepsStreak: stars >= 2,
    components: { time, bonus, chain },
    nearMiss: nextTarget ? {
      axis: 'performance',
      target: nextTarget,
      performance,
      parTime,
      elapsed,
      parScore,
      waveScore,
    } : null,
  };
}

function advancePattern(progress, stars) {
  const currentShape = NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0];
  if (stars >= 2) {
    const streakCount = progress.streakCount + 1;
    const shields = stars === 3 ? Math.min(MAX_SHIELDS, progress.shields + 1) : progress.shields;
    const shieldGained = shields > progress.shields;
    const newShape = shapeForStreak(streakCount);
    return {
      streakCount,
      shapeRank: newShape.id,
      shields,
      event: {
        type: newShape.id > currentShape.id ? 'shape-gained' : 'streak-continued',
        shape: newShape,
        streakCount,
        shieldGained,
      },
    };
  }
  if (progress.shields > 0) {
    return {
      streakCount: progress.streakCount,
      shapeRank: progress.shapeRank,
      shields: progress.shields - 1,
      event: {
        type: 'shield-saved',
        shape: currentShape,
        streakCount: progress.streakCount,
      },
    };
  }
  const demoted = demoteShape(currentShape);
  return {
    streakCount: demoted.streakMilestone,
    shapeRank: demoted.id,
    shields: 0,
    event: {
      type: demoted.id < currentShape.id ? 'demoted' : 'streak-lost-no-change',
      shape: demoted,
      previousShape: currentShape,
      streakCount: demoted.streakMilestone,
    },
  };
}

export function advanceStreak(progress, rating, completedLevel) {
  if (progress.lastRatedLevel === completedLevel) {
    return {
      progress,
      event: { type: 'replay-no-reward', streakCount: progress.streakCount },
      pressureEvent: { type: 'pressure-replay', rating: progress.pressureRating, delta: 0 },
    };
  }

  const pattern = advancePattern(progress, rating.stars);
  const pressureRating = clamp(
    progress.pressureRating + rating.ratingDelta,
    0,
    MAX_PRESSURE_RATING,
  );
  const oldTier = tierForRank(progress.pressureTier);
  const pressureTier = resolvePressureTier(oldTier.id, pressureRating, completedLevel);
  const newTier = tierForRank(pressureTier);
  const pressureEvent = {
    type: pressureTier > oldTier.id ? 'pressure-promoted'
      : pressureTier < oldTier.id ? 'pressure-demoted'
        : rating.ratingDelta >= 0 ? 'pressure-gained' : 'pressure-lost',
    fromTierId: oldTier.id,
    fromTierName: oldTier.name,
    toTierId: newTier.id,
    toTierName: newTier.name,
    rating: pressureRating,
    delta: rating.ratingDelta,
  };

  return {
    progress: {
      ...progress,
      version: PROGRESS_VERSION,
      streakCount: pattern.streakCount,
      shapeRank: pattern.shapeRank,
      shields: pattern.shields,
      pressureRating,
      pressureTier,
      lastRatedLevel: completedLevel,
      pendingResult: null,
    },
    event: pattern.event,
    pressureEvent,
  };
}
