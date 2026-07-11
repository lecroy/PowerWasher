// Nozzle tier progression: unlocked permanently as the player's score climbs.
// Tier 0 matches today's default spray/stamp/jet dimensions exactly.
export const NOZZLE_TIERS = [
  {
    id: 0,
    name: 'Trickle',
    icon: '💧',
    threshold: 0,
    hitHalfL: 0.85,
    hitHalfH: 0.12,
    stampHalfL_px: 22,
    stampHalfH_px: 5,
    stampFraction: 0.22,
    jetRadiusTop: 0.04,
    jetRadiusBottom: 0.12,
    jetColor: [0.02, 0.18, 0.75],
    mistPerFrame: 4,
    mistSpread: 0.08,
    impactPressure: 0.82,
  },
  {
    id: 1,
    name: 'Jet Stream',
    icon: '🌊',
    threshold: 750,
    hitHalfL: 1.05,
    hitHalfH: 0.16,
    stampHalfL_px: 26,
    stampHalfH_px: 7,
    stampFraction: 0.35,
    jetRadiusTop: 0.055,
    jetRadiusBottom: 0.15,
    jetColor: [0.05, 0.35, 0.85],
    mistPerFrame: 6,
    mistSpread: 0.10,
    impactPressure: 1.0,
  },
  {
    id: 2,
    name: 'Power Nozzle',
    icon: '⚡',
    threshold: 2500,
    hitHalfL: 1.3,
    hitHalfH: 0.22,
    stampHalfL_px: 30,
    stampHalfH_px: 9,
    stampFraction: 0.55,
    jetRadiusTop: 0.07,
    jetRadiusBottom: 0.19,
    jetColor: [0.10, 0.55, 0.95],
    mistPerFrame: 8,
    mistSpread: 0.13,
    impactPressure: 1.22,
  },
  {
    id: 3,
    name: 'Turbo Cannon',
    icon: '🔱',
    threshold: 6000,
    hitHalfL: 1.6,
    hitHalfH: 0.30,
    stampHalfL_px: 36,
    stampHalfH_px: 12,
    stampFraction: 0.90,
    jetRadiusTop: 0.09,
    jetRadiusBottom: 0.24,
    jetColor: [0.55, 0.85, 1.0],
    mistPerFrame: 12,
    mistSpread: 0.17,
    impactPressure: 1.45,
  },
];

// Highest-unlocked tier for a given total score.
export function tierForScore(score) {
  let result = NOZZLE_TIERS[0];
  for (const t of NOZZLE_TIERS) {
    if (score >= t.threshold) result = t;
  }
  return result;
}

// Next locked tier after the given tier, or null if already maxed.
export function nextTier(currentTier) {
  const idx = NOZZLE_TIERS.findIndex(t => t.id === currentTier.id);
  return idx >= 0 && idx < NOZZLE_TIERS.length - 1 ? NOZZLE_TIERS[idx + 1] : null;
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
    streakMilestone: 2,
    hitScaleL: 1.25,
    hitScaleH: 1.3,
    stampScale: 1.15,
    jetRadiusScale: 1.3,
    jetSkin: 'fan',
  },
  {
    id: 2,
    name: 'Twin Jet',
    icon: '💦',
    streakMilestone: 4,
    hitScaleL: 1.4,
    hitScaleH: 1.3,
    stampScale: 1.3,
    jetRadiusScale: 1.0,
    jetSkin: 'twin',
    dualLens: true,
  },
  {
    id: 3,
    name: 'Vortex',
    icon: '🌀',
    streakMilestone: 7,
    hitScaleL: 1.6,
    hitScaleH: 1.5,
    stampScale: 1.5,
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
  };
}
