// Level themes (surface texture reskins) and level shapes (procedural dirt
// spawn-region patterns). Levels are wave-indexed reskins/structural variety —
// difficulty itself stays driven by dirtSystem's existing wave-indexed formulas.

const FIELD_HALF_W = 40; // matches dirtSystem.spawn()'s existing randFloat(-40, 40)
const FIELD_HALF_H = 30; // matches dirtSystem.spawn()'s existing randFloat(-30, 30)

function randFloat(min, max) {
  return min + Math.random() * (max - min);
}

// ── Level themes ──────────────────────────────────────────────────────────
export const LEVEL_THEMES = [
  {
    id: 0,
    name: 'Backyard Patio',
    dirtyTexUrl: () => import('../assets/textures/concrete_floor_02_diff_4k.jpg?url').then(m => m.default),
    cleanTexUrl: () => import('../assets/textures/polystyrene_diff_4k.jpg?url').then(m => m.default),
    tileScale: 18.0,
    dirtyLift: 0.5,
    cleanLift: 0.8,
    dirtyTintBase: [0.70, 0.92, 0.42],
    dirtyTintLine: [0.88, 1.10, 0.56],
    cleanTintBase: [0.95, 0.90, 0.80],
    cleanTintLine: [0.80, 0.76, 0.68],
    chunkColors: null, // null = keep DirtSystem's default palette
  },
  {
    id: 1,
    name: 'Gravel Driveway',
    // Only one diffuse image exists for this pack — used for both dirty/clean
    // states, differentiated purely by tint/lift below ("same surface, pressure-washed").
    dirtyTexUrl: () => import('../assets/textures/driveway/ground_grey_diff_4k.jpg?url').then(m => m.default),
    cleanTexUrl: () => import('../assets/textures/driveway/ground_grey_diff_4k.jpg?url').then(m => m.default),
    tileScale: 14.0,
    dirtyLift: 0.4,
    cleanLift: 0.9,
    dirtyTintBase: [0.42, 0.40, 0.36],
    dirtyTintLine: [0.55, 0.52, 0.46],
    cleanTintBase: [0.80, 0.79, 0.76],
    cleanTintLine: [0.68, 0.67, 0.64],
    chunkColors: null,
  },
  {
    id: 2,
    name: 'Old Barn Deck',
    dirtyTexUrl: () => import('../assets/textures/old-barn/weathered_brown_planks_diff_4k.jpg?url').then(m => m.default),
    cleanTexUrl: () => import('../assets/textures/old-barn/weathered_brown_planks_diff_4k.jpg?url').then(m => m.default),
    tileScale: 8.0,
    dirtyLift: 0.45,
    cleanLift: 0.85,
    dirtyTintBase: [0.30, 0.24, 0.18],
    dirtyTintLine: [0.40, 0.32, 0.24],
    cleanTintBase: [0.72, 0.58, 0.42],
    cleanTintLine: [0.60, 0.48, 0.36],
    chunkColors: null,
  },
];

export function levelForWave(wave) {
  return LEVEL_THEMES[(wave - 1) % LEVEL_THEMES.length];
}

export function nextLevelForWave(wave) {
  return levelForWave(wave + 1);
}

// ── Level shapes ──────────────────────────────────────────────────────────
// Each sample() returns [u, v] in the same surface-local coordinate space
// dirtSystem.spawn() already uses. Governs WHERE dirt chunks spawn only —
// background stain and wave-clear condition are unchanged.
export const LEVEL_SHAPES = [
  {
    id: 0,
    name: 'Full Field',
    sample: () => [randFloat(-FIELD_HALF_W, FIELD_HALF_W), randFloat(-FIELD_HALF_H, FIELD_HALF_H)],
  },
  {
    id: 1,
    name: 'Center Patch',
    sample: () => {
      const rx = FIELD_HALF_W * 0.55, ry = FIELD_HALF_H * 0.55;
      const theta = randFloat(0, Math.PI * 2);
      const r = Math.sqrt(Math.random());
      return [r * rx * Math.cos(theta), r * ry * Math.sin(theta)];
    },
  },
  {
    id: 2,
    name: 'Border Frame',
    sample: () => {
      const rxOuter = FIELD_HALF_W * 0.95, ryOuter = FIELD_HALF_H * 0.95;
      const rxInner = FIELD_HALF_W * 0.45, ryInner = FIELD_HALF_H * 0.45;
      const theta = randFloat(0, Math.PI * 2);
      const t = Math.sqrt(randFloat(
        (rxInner / rxOuter) * (rxInner / rxOuter),
        1
      ));
      return [t * rxOuter * Math.cos(theta), t * ryOuter * Math.sin(theta)];
    },
  },
  {
    id: 3,
    name: 'Diagonal Path',
    sample: () => {
      // Band centered on the diagonal from (-W,-H) to (W,H).
      const dirX = FIELD_HALF_W, dirY = FIELD_HALF_H;
      const dirNorm = Math.hypot(dirX, dirY);
      const ux = dirX / dirNorm, uy = dirY / dirNorm;
      const perpX = -uy, perpY = ux; // true unit perpendicular to the diagonal

      // Inset t's range so the perpendicular offset near the ends can't push
      // samples past the field bounds.
      const bandHalfWidth = 10;
      const insetT = 1 - bandHalfWidth / dirNorm;
      const t = randFloat(-insetT, insetT); // position along the diagonal
      const perp = randFloat(-bandHalfWidth, bandHalfWidth);
      const ax = t * FIELD_HALF_W, ay = t * FIELD_HALF_H;
      const x = ax + perpX * perp, y = ay + perpY * perp;
      return [
        Math.max(-FIELD_HALF_W, Math.min(FIELD_HALF_W, x)),
        Math.max(-FIELD_HALF_H, Math.min(FIELD_HALF_H, y)),
      ];
    },
  },
  {
    id: 4,
    name: 'Four Corners',
    sample: () => {
      const cornerW = FIELD_HALF_W * 0.5, cornerH = FIELD_HALF_H * 0.5;
      const signX = Math.random() < 0.5 ? -1 : 1;
      const signY = Math.random() < 0.5 ? -1 : 1;
      const ox = signX * (FIELD_HALF_W - cornerW * 0.5);
      const oy = signY * (FIELD_HALF_H - cornerH * 0.5);
      return [ox + randFloat(-cornerW / 2, cornerW / 2), oy + randFloat(-cornerH / 2, cornerH / 2)];
    },
  },
];

export function shapeForWave(wave) {
  const idx = Math.floor((wave - 1) / LEVEL_THEMES.length) % LEVEL_SHAPES.length;
  return LEVEL_SHAPES[idx];
}
