// Authored levels: each one pairs a real-world pressure-washing job (the
// region shape) with the surface texture that sells it — a round patio pad,
// a sidewalk run, a gravel driveway, the side of a house. Shape and texture
// are deliberately NOT independent axes anymore: a driveway that renders as
// barn planks reads as noise, not variety. The list loops forever past the
// end, and difficulty stays driven by dirtSystem's wave-indexed formulas.

export const FIELD_HALF_W = 40; // matches dirtSystem.spawn()'s existing randFloat(-40, 40) — the
export const FIELD_HALF_H = 30; // full pannable field; only Open Yard uses this directly.

// Bounded jobs are sized against the camera's default (unpanned) visible
// frustum (~±9 × ±6.5 local units) so the whole work area and its boundary
// are on screen without panning.
const VISIBLE_HALF_W = 9;
const VISIBLE_HALF_H = 6.5;

function randFloat(min, max) {
  return min + Math.random() * (max - min);
}

// ── Surface themes (dirty layer only — clean + outside are global) ─────────
const CONCRETE = {
  dirtyTexUrl: () => import('../assets/textures/concrete_floor_02_diff_4k.jpg?url').then(m => m.default),
  tileScale: 18.0,
  dirtyLift: 0.72,
  dirtyTintBase: [0.72, 0.64, 0.52],
  dirtyTintLine: [0.88, 0.82, 0.70],
  chunkColors: null, // null = keep DirtSystem's default palette
};

const GRAVEL = {
  dirtyTexUrl: () => import('../assets/textures/driveway/ground_grey_diff_4k.jpg?url').then(m => m.default),
  tileScale: 14.0,
  dirtyLift: 0.78,
  dirtyTintBase: [0.62, 0.56, 0.48],
  dirtyTintLine: [0.78, 0.72, 0.62],
  chunkColors: null,
};

const WOOD_SIDING = {
  dirtyTexUrl: () => import('../assets/textures/old-barn/weathered_brown_planks_diff_4k.jpg?url').then(m => m.default),
  tileScale: 8.0,
  dirtyLift: 0.75,
  dirtyTintBase: [0.60, 0.45, 0.32],
  dirtyTintLine: [0.74, 0.58, 0.42],
  chunkColors: null,
};

// ── Shape builders ──────────────────────────────────────────────────────────
// sample() returns [u, v] in the same surface-local space dirtSystem.spawn()
// uses; `region` is the matching geometry surface.js renders as a boundary
// and measures for the wash-completion fraction.
//
// cy shifts the job up-screen (local +y): the local origin projects low in
// the camera frame and the HUD pods dock along the bottom edge, so a region
// centered at (0,0) sits half-hidden behind the HUD. ~+2 to +3 centers each
// job in the unobstructed part of the view.
function circleShape(name, r, cy, maxPieces) {
  return {
    name,
    region: { type: 'ellipse', rx: r, ry: r, cx: 0, cy },
    maxPieces,
    sample: () => {
      const theta = randFloat(0, Math.PI * 2);
      const rad = r * Math.sqrt(Math.random());
      return [rad * Math.cos(theta), cy + rad * Math.sin(theta)];
    },
  };
}

function rectShape(name, halfW, halfH, cy, maxPieces) {
  return {
    name,
    region: { type: 'rect', halfW, halfH, cx: 0, cy },
    maxPieces,
    sample: () => [randFloat(-halfW, halfW), cy + randFloat(-halfH, halfH)],
  };
}

const OPEN_FIELD_SHAPE = {
  name: 'Open Field',
  region: { type: 'full' },
  sample: () => [randFloat(-FIELD_HALF_W, FIELD_HALF_W), randFloat(-FIELD_HALF_H, FIELD_HALF_H)],
};

// ── The level list ──────────────────────────────────────────────────────────
// Order is the onboarding arc: jobs grow from a single glanceable pad to a
// full pan-around yard. maxPieces keeps debris density proportionate to each
// job's area (the wave formula alone would cram 80+ chunks onto the pad).
export const LEVELS = [
  {
    // Small round pad — future art pass turns this into a manhole cover.
    name: 'Patio Pad',
    theme: CONCRETE,
    shape: circleShape('Round Pad', 2.6, 2.0, 14),
  },
  {
    name: 'Front Sidewalk',
    theme: CONCRETE,
    shape: rectShape('Sidewalk Run', 8.6, 1.6, 2.4, 22),
  },
  {
    // Tall lane receding up-screen, like looking down a driveway apron.
    name: 'Gravel Driveway',
    theme: GRAVEL,
    shape: rectShape('Driveway Lane', 3.2, 3.6, 2.8, 30),
  },
  {
    // The plank texture reads as the wall of a house seen face-on. A true
    // vertical wall needs a camera/plane orientation pass — future work.
    name: 'House Siding',
    theme: WOOD_SIDING,
    shape: rectShape('Siding Panel', 7.2, 3.6, 2.8, 40),
  },
  {
    name: 'Open Yard',
    theme: CONCRETE,
    shape: OPEN_FIELD_SHAPE,
  },
];

function levelAt(wave) {
  return LEVELS[(wave - 1) % LEVELS.length];
}

// Theme payload for surface/dirt theming, carrying the level's display name.
export function levelForWave(wave) {
  const level = levelAt(wave);
  return { ...level.theme, name: level.name };
}

export function nextLevelForWave(wave) {
  return levelForWave(wave + 1);
}

export function shapeForWave(wave) {
  return levelAt(wave).shape;
}

// JS-side mirror of surface.js's regionSDF()/GLSL region test, so
// dirtSystem.js's pan-triggered chunk streaming (revealChunks) and
// surface.js's completion sampling agree with the rendered boundary.
export function regionContains(region, x, y) {
  switch (region.type) {
    case 'ellipse': {
      const nx = (x - (region.cx || 0)) / region.rx;
      const ny = (y - (region.cy || 0)) / region.ry;
      return nx * nx + ny * ny <= 1;
    }
    case 'rect':
      return Math.abs(x - (region.cx || 0)) <= region.halfW
        && Math.abs(y - (region.cy || 0)) <= region.halfH;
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
