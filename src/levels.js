// Level themes (surface texture reskins) and level shapes (procedural dirt
// spawn-region patterns). Levels are wave-indexed reskins/structural variety —
// difficulty itself stays driven by dirtSystem's existing wave-indexed formulas.

const FIELD_HALF_W = 40; // matches dirtSystem.spawn()'s existing randFloat(-40, 40) — the
const FIELD_HALF_H = 30; // full pannable field; only "Full Field" itself uses this directly.

// Non-full-field shapes are sized against the camera's default (unpanned)
// visible frustum, not the full pannable field — empirically calibrated: the
// full ±40/±30 field is mostly only reachable by panning, so a region sized
// as a fraction of it (e.g. 55%) renders far larger than the screen and its
// boundary edge never appears on screen. ~9 x ~6.5 comfortably fits the
// default view with a visible edge.
const VISIBLE_HALF_W = 9;
const VISIBLE_HALF_H = 6.5;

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
// dirtSystem.spawn() already uses, for WHERE dirt chunks spawn. Each `region`
// is the same geometry expressed as plain params surface.js turns into shader
// uniforms, so the boundary is actually visible on the ground (not just
// implied by chunk placement) — see surface.js's setRegion()/regionSDF().
//
// Order matters: shapeForWave() cycles through this array in order, so
// index 0 is what brand-new players see first. Full Field (the whole
// pannable ±40/±30 area, unbounded) is deliberately LAST — it requires
// panning to fully explore and clear, which is confusing before a player
// has learned the ropes. Starter Patch (small, bounded, quick to clear)
// goes first instead, for onboarding.
export const LEVEL_SHAPES = [
  {
    id: 0,
    name: 'Starter Patch',
    region: { type: 'ellipse', rx: VISIBLE_HALF_W * 0.45, ry: VISIBLE_HALF_H * 0.45 },
    // Wave-indexed piece counts (80-120+) badly overcrowd this small an area —
    // cap it so a brand-new player gets a handful of clearly readable,
    // individually-clickable targets instead of a crammed overlapping pile.
    maxPieces: 16,
    sample: () => {
      const rx = VISIBLE_HALF_W * 0.45, ry = VISIBLE_HALF_H * 0.45;
      const theta = randFloat(0, Math.PI * 2);
      const r = Math.sqrt(Math.random());
      return [r * rx * Math.cos(theta), r * ry * Math.sin(theta)];
    },
  },
  {
    id: 1,
    name: 'Border Frame',
    region: {
      type: 'ring',
      rxOuter: VISIBLE_HALF_W * 1.05, ryOuter: VISIBLE_HALF_H * 1.05,
      rxInner: VISIBLE_HALF_W * 0.5, ryInner: VISIBLE_HALF_H * 0.5,
    },
    sample: () => {
      const rxOuter = VISIBLE_HALF_W * 1.05, ryOuter = VISIBLE_HALF_H * 1.05;
      const rxInner = VISIBLE_HALF_W * 0.5, ryInner = VISIBLE_HALF_H * 0.5;
      const theta = randFloat(0, Math.PI * 2);
      const t = Math.sqrt(randFloat(
        (rxInner / rxOuter) * (rxInner / rxOuter),
        1
      ));
      return [t * rxOuter * Math.cos(theta), t * ryOuter * Math.sin(theta)];
    },
  },
  {
    id: 2,
    name: 'Diagonal Path',
    region: (() => {
      const dirNorm = Math.hypot(VISIBLE_HALF_W, VISIBLE_HALF_H);
      return { type: 'band', perpX: -VISIBLE_HALF_H / dirNorm, perpY: VISIBLE_HALF_W / dirNorm, halfWidth: 2.5 };
    })(),
    sample: () => {
      // Band centered on the diagonal from (-W,-H) to (W,H) at visible scale.
      const dirX = VISIBLE_HALF_W, dirY = VISIBLE_HALF_H;
      const dirNorm = Math.hypot(dirX, dirY);
      const ux = dirX / dirNorm, uy = dirY / dirNorm;
      const perpX = -uy, perpY = ux; // true unit perpendicular to the diagonal

      // Inset t's range so the perpendicular offset near the ends can't push
      // samples past the field bounds.
      const bandHalfWidth = 2.5;
      const insetT = 1 - bandHalfWidth / dirNorm;
      const t = randFloat(-insetT, insetT); // position along the diagonal
      const perp = randFloat(-bandHalfWidth, bandHalfWidth);
      const ax = t * dirX, ay = t * dirY;
      const x = ax + perpX * perp, y = ay + perpY * perp;
      return [
        Math.max(-VISIBLE_HALF_W, Math.min(VISIBLE_HALF_W, x)),
        Math.max(-VISIBLE_HALF_H, Math.min(VISIBLE_HALF_H, y)),
      ];
    },
  },
  {
    id: 3,
    name: 'Four Corners',
    region: {
      type: 'corners',
      cornerW: VISIBLE_HALF_W * 0.55, cornerH: VISIBLE_HALF_H * 0.55,
      marginX: VISIBLE_HALF_W - (VISIBLE_HALF_W * 0.55) * 0.5,
      marginY: VISIBLE_HALF_H - (VISIBLE_HALF_H * 0.55) * 0.5,
    },
    sample: () => {
      const cornerW = VISIBLE_HALF_W * 0.55, cornerH = VISIBLE_HALF_H * 0.55;
      const signX = Math.random() < 0.5 ? -1 : 1;
      const signY = Math.random() < 0.5 ? -1 : 1;
      const ox = signX * (VISIBLE_HALF_W - cornerW * 0.5);
      const oy = signY * (VISIBLE_HALF_H - cornerH * 0.5);
      return [ox + randFloat(-cornerW / 2, cornerW / 2), oy + randFloat(-cornerH / 2, cornerH / 2)];
    },
  },
  {
    id: 4,
    name: 'Center Patch',
    region: { type: 'ellipse', rx: VISIBLE_HALF_W * 0.85, ry: VISIBLE_HALF_H * 0.85 },
    sample: () => {
      const rx = VISIBLE_HALF_W * 0.85, ry = VISIBLE_HALF_H * 0.85;
      const theta = randFloat(0, Math.PI * 2);
      const r = Math.sqrt(Math.random());
      return [r * rx * Math.cos(theta), r * ry * Math.sin(theta)];
    },
  },
  {
    id: 5,
    name: 'Full Field',
    region: { type: 'full' },
    sample: () => [randFloat(-FIELD_HALF_W, FIELD_HALF_W), randFloat(-FIELD_HALF_H, FIELD_HALF_H)],
  },
];

export function shapeForWave(wave) {
  const idx = Math.floor((wave - 1) / LEVEL_THEMES.length) % LEVEL_SHAPES.length;
  return LEVEL_SHAPES[idx];
}

// JS-side mirror of surface.js's regionSDF()/GLSL region test, so
// dirtSystem.js's pan-triggered chunk streaming (revealChunks) can also
// respect the region boundary instead of only the initial spawn() call.
export function regionContains(region, x, y) {
  switch (region.type) {
    case 'ellipse': {
      const nx = x / region.rx, ny = y / region.ry;
      return nx * nx + ny * ny <= 1;
    }
    case 'ring': {
      const outer = (x / region.rxOuter) ** 2 + (y / region.ryOuter) ** 2;
      const inner = (x / region.rxInner) ** 2 + (y / region.ryInner) ** 2;
      return outer <= 1 && inner >= 1;
    }
    case 'band': {
      const d = Math.abs(x * region.perpX + y * region.perpY);
      return d <= region.halfWidth;
    }
    case 'corners': {
      const qx = Math.abs(Math.abs(x) - region.marginX);
      const qy = Math.abs(Math.abs(y) - region.marginY);
      return qx <= region.cornerW / 2 && qy <= region.cornerH / 2;
    }
    default:
      return true; // 'full' or unknown — no constraint
  }
}
