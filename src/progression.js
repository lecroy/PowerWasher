// Pressure Rating progression. Score is record-only: pressure is promoted by
// level performance, uses hysteresis to avoid rank flicker, and can be lost.
export const MAX_PRESSURE_RATING = 28;

export const NOZZLE_TIERS = [
  {
    id: 0,
    name: 'Trickle',
    icon: '💧',
    promoteRating: 0,
    retainRating: 0,
    unlockLevel: 1,
    hitHalfL: 0.85,
    hitHalfH: 0.12,
    // The starter footprint stays just inside the level-one patio instead of
    // washing across its full diameter in a single stationary hold.
    stampHalfL_px: 16,
    stampHalfH_px: 4,
    stampFraction: 0.18,
    jetRadiusTop: 0.04,
    jetRadiusBottom: 0.12,
    jetColor: [0.02, 0.18, 0.75],
    mistPerFrame: 4,
    mistSpread: 0.08,
    impactPressure: 0.82,
    armorDamage: 1,
  },
  {
    id: 1,
    name: 'Jet Stream',
    icon: '🌊',
    promoteRating: 4,
    retainRating: 2,
    unlockLevel: 6,
    hitHalfL: 1.0,
    hitHalfH: 0.14,
    stampHalfL_px: 18,
    stampHalfH_px: 4,
    stampFraction: 0.19,
    jetRadiusTop: 0.05,
    jetRadiusBottom: 0.14,
    jetColor: [0.05, 0.35, 0.85],
    mistPerFrame: 5,
    mistSpread: 0.10,
    impactPressure: 1.0,
    armorDamage: 1,
  },
  {
    id: 2,
    name: 'Power Nozzle',
    icon: '⚡',
    promoteRating: 11,
    retainRating: 8,
    unlockLevel: 12,
    hitHalfL: 1.15,
    hitHalfH: 0.16,
    stampHalfL_px: 20,
    stampHalfH_px: 4,
    stampFraction: 0.20,
    jetRadiusTop: 0.065,
    jetRadiusBottom: 0.17,
    jetColor: [0.10, 0.55, 0.95],
    mistPerFrame: 7,
    mistSpread: 0.13,
    impactPressure: 1.22,
    armorDamage: 1,
  },
  {
    id: 3,
    name: 'Turbo Cannon',
    icon: '🔱',
    promoteRating: 22,
    retainRating: 17,
    unlockLevel: 22,
    hitHalfL: 1.3,
    hitHalfH: 0.19,
    stampHalfL_px: 22,
    stampHalfH_px: 4,
    stampFraction: 0.21,
    jetRadiusTop: 0.08,
    jetRadiusBottom: 0.21,
    jetColor: [0.55, 0.85, 1.0],
    mistPerFrame: 10,
    mistSpread: 0.17,
    impactPressure: 1.45,
    armorDamage: 2,
  },
];

export function tierForRank(rank) {
  return NOZZLE_TIERS[Math.max(0, Math.min(NOZZLE_TIERS.length - 1, Math.floor(rank || 0)))];
}

// Surface throughput is proportional to lens area times cleaning rate. Keeping
// this in one helper prevents par calculation and balance tests from retaining
// stale copies of the old starter constants.
export function cleaningThroughput(loadout) {
  return Math.max(
    0,
    (loadout?.stampHalfL_px || 0)
      * (loadout?.stampHalfH_px || 0)
      * (loadout?.stampFraction || 0),
  );
}

// Next locked tier after the given tier, or null if already maxed.
export function nextTier(currentTier) {
  const idx = NOZZLE_TIERS.findIndex(t => t.id === currentTier.id);
  return idx >= 0 && idx < NOZZLE_TIERS.length - 1 ? NOZZLE_TIERS[idx + 1] : null;
}

// At most one tier changes per result. Promotion is gated by both rating and
// campaign depth; demotion uses a lower retention threshold.
export function resolvePressureTier(currentRank, rating, completedLevel) {
  const rank = tierForRank(currentRank).id;
  const current = NOZZLE_TIERS[rank];
  if (rank > 0 && rating < current.retainRating) return rank - 1;
  const next = NOZZLE_TIERS[rank + 1];
  if (
    next
    && rating >= next.promoteRating
    && completedLevel >= next.unlockLevel
  ) return rank + 1;
  return rank;
}

export function pressureProgressState(progress, currentLevel) {
  const rank = tierForRank(progress.pressureTier).id;
  const current = NOZZLE_TIERS[rank];
  const next = NOZZLE_TIERS[rank + 1];
  const rating = Math.max(0, Math.min(MAX_PRESSURE_RATING, progress.pressureRating || 0));
  if (!next) {
    return {
      fraction: rating / MAX_PRESSURE_RATING,
      label: 'PRESSURE RATING / AT RISK',
      value: `${rating}/${MAX_PRESSURE_RATING}`,
      ariaValue: `Pressure rating ${rating} of ${MAX_PRESSURE_RATING}; Turbo Cannon retained at 17`,
    };
  }
  const span = Math.max(1, next.promoteRating - current.promoteRating);
  const fraction = Math.max(0, Math.min(1, (rating - current.promoteRating) / span));
  // unlockLevel is the job that must be cleared, so the new tier is first
  // available on the following level.
  const gateLocked = currentLevel <= next.unlockLevel;
  const ratingReady = rating >= next.promoteRating;
  return {
    fraction: gateLocked ? Math.min(0.98, fraction) : fraction,
    label: gateLocked ? `CLEAR LEVEL ${String(next.unlockLevel).padStart(2, '0')}` : `RATING / ${next.name.toUpperCase()}`,
    value: gateLocked && ratingReady ? 'READY' : `${rating}/${next.promoteRating}`,
    ariaValue: gateLocked
      ? `${next.name} unlocks after clearing level ${next.unlockLevel}; ${ratingReady
        ? 'rating requirement met'
        : `pressure rating ${rating} of ${next.promoteRating}`}`
      : `Pressure rating ${rating} of ${next.promoteRating} for ${next.name}`,
  };
}

// Nozzle shapes: earned via level-streak performance, lost on a poor level
// (see streak.js). Unlike NOZZLE_TIERS, these are never permanent — but every
// rank is a STRICT improvement over the previous (wider and/or faster
// clearing, never a trade-off), so losing a shape is unambiguously a step
// back. Multipliers compose with whatever NOZZLE_TIERS entry is equipped.
export const NOZZLE_SHAPES = [
  {
    id: 0,
    name: 'Standard',
    icon: '💧',
    streakMilestone: 0,
    hitScaleL: 1.0,
    hitScaleH: 1.0,
    stampScale: 1.0,
    jetRadiusScale: 1.0,
    jetSkin: 'standard',
  },
  {
    id: 1,
    name: 'Fan Spray',
    icon: '🌫️',
    streakMilestone: 4,
    hitScaleL: 1.25,
    hitScaleH: 1.3,
    stampScale: 0.65,
    jetRadiusScale: 1.3,
    jetSkin: 'fan',
  },
  {
    id: 2,
    name: 'Twin Jet',
    icon: '💦',
    streakMilestone: 10,
    hitScaleL: 1.4,
    hitScaleH: 1.3,
    stampScale: 0.60,
    jetRadiusScale: 1.0,
    jetSkin: 'twin',
    dualLens: true,
  },
  {
    id: 3,
    name: 'Vortex',
    icon: '🌀',
    streakMilestone: 18,
    hitScaleL: 1.6,
    hitScaleH: 1.5,
    stampScale: 0.48,
    jetRadiusScale: 1.15,
    jetSkin: 'vortex',
    armorBonus: 1,
  },
];

// Highest-earned shape for a given streak count.
export function shapeForStreak(streak) {
  let result = NOZZLE_SHAPES[0];
  for (const s of NOZZLE_SHAPES) {
    if (streak >= s.streakMilestone) result = s;
  }
  return result;
}

// Next locked shape after the given shape, or null if already maxed.
export function nextShape(currentShape) {
  const idx = NOZZLE_SHAPES.findIndex(s => s.id === currentShape.id);
  return idx >= 0 && idx < NOZZLE_SHAPES.length - 1 ? NOZZLE_SHAPES[idx + 1] : null;
}

// One rank down from the given shape, or the same shape if already at 0.
export function demoteShape(currentShape) {
  const idx = NOZZLE_SHAPES.findIndex(s => s.id === currentShape.id);
  return idx > 0 ? NOZZLE_SHAPES[idx - 1] : NOZZLE_SHAPES[0];
}

// Composes a tier + shape into the effective spray/stamp parameters.
export function composeTierShape(tier, shape) {
  return {
    ...tier,
    hitHalfL: tier.hitHalfL * shape.hitScaleL,
    hitHalfH: tier.hitHalfH * shape.hitScaleH,
    stampHalfL_px: Math.round(tier.stampHalfL_px * shape.hitScaleL),
    stampHalfH_px: Math.round(tier.stampHalfH_px * shape.hitScaleH),
    stampFraction: Math.min(1, tier.stampFraction * shape.stampScale),
    jetRadiusTop: tier.jetRadiusTop * shape.jetRadiusScale,
    jetRadiusBottom: tier.jetRadiusBottom * shape.jetRadiusScale,
    jetSkin: shape.jetSkin,
    dualLens: !!shape.dualLens,
    armorBonus: shape.armorBonus || 0,
    // Even the best loadout must still read large armored chunks as resistant.
    armorDamage: Math.min(2, (tier.armorDamage || 1) + (shape.armorBonus || 0)),
  };
}
