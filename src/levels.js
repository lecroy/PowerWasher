// Endless level generation. One immutable descriptor owns the layout, surface
// roles, debris tuning, completion targets, and navigation limits for a wave.
// Levels 1–4 are authored onboarding jobs; 5–6 bridge into compound regions;
// level 7 onward is a seeded, wide, winding walkway that grows beyond one view.

export const FIELD_HALF_W = 40;
export const FIELD_HALF_H = 30;
export const REGION_WORLD_W = 160;
export const REGION_WORLD_H = 120;
export const REGION_MASK_W = 1024;
export const REGION_MASK_H = 768;
export const LEVEL_GENERATOR_VERSION = 2;

const REGION_MIN_X = -REGION_WORLD_W / 2;
const REGION_MIN_Y = -REGION_WORLD_H / 2;
const REGION_CELL_W = REGION_WORLD_W / REGION_MASK_W;
const REGION_CELL_H = REGION_WORLD_H / REGION_MASK_H;
const VIEW_HALF_W = 8.2;
const VIEW_HALF_H = 5.1;
const DEFAULT_VIEW_CENTER_Y = 2.4;
const DEFAULT_CAMPAIGN_SEED = 0x50a5e21d;
const woodPanelUrl = () => import('../assets/textures/old-barn/weathered_brown_planks_diff_4k.jpg?url')
  .then((m) => m.default);

const DIRTY_MATERIALS = {
  concrete: {
    key: 'concrete-grime',
    url: () => import('../assets/textures/concrete_floor_02_diff_4k.jpg?url').then((m) => m.default),
    tileScale: 18,
    lift: 0.72,
    tintBase: [0.72, 0.64, 0.52],
    tintLine: [0.88, 0.82, 0.70],
  },
  ground: {
    key: 'ground-grime',
    url: () => import('../assets/textures/driveway/ground_grey_diff_4k.jpg?url').then((m) => m.default),
    tileScale: 14,
    lift: 0.78,
    tintBase: [0.62, 0.56, 0.48],
    tintLine: [0.78, 0.72, 0.62],
  },
  mildew: {
    key: 'green-mildew-grime',
    // Reuse the plank grain so mildew reads as a coating on the boards and the
    // pattern stays registered across the clean edge. The lifted sage palette
    // is deliberately separated from the warmer revealed wood.
    url: woodPanelUrl,
    tileScale: 8,
    lift: 0.68,
    tintBase: [0.64, 0.92, 0.50],
    tintLine: [0.78, 1.00, 0.64],
  },
};

const CLEAN_MATERIALS = {
  polystyrene: {
    key: 'white-polystyrene',
    url: () => import('../assets/textures/polystyrene_diff_4k.jpg?url').then((m) => m.default),
    tileScale: 12,
    lift: 1,
    tintBase: [0.82, 0.86, 0.88],
    tintLine: [0.72, 0.82, 0.86],
    sparkleStrength: 0.15,
    glossStrength: 0,
  },
  wood: {
    key: 'wood-siding',
    url: woodPanelUrl,
    tileScale: 8,
    lift: 0.84,
    tintBase: [0.92, 0.78, 0.62],
    tintLine: [1, 0.9, 0.72],
    sparkleStrength: 0,
    glossStrength: 0.2,
  },
};

function mix32(value) {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

export function deriveSeed(campaignSeed, levelNumber, namespace = 0) {
  const campaign = Number.isFinite(campaignSeed) ? campaignSeed >>> 0 : DEFAULT_CAMPAIGN_SEED;
  const level = Math.max(
    1,
    Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(levelNumber) || 1)),
  );
  const levelLow = level >>> 0;
  const levelHigh = Math.floor(level / 0x100000000) >>> 0;
  return mix32(
    campaign
      ^ Math.imul(levelLow, 0x9e3779b1)
      ^ Math.imul(levelHigh, 0x85ebca6b)
      ^ namespace,
  );
}

export function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function range(rng, min, max) {
  return min + (max - min) * rng();
}

function makeTheme(dirtyName, cleanName) {
  // Brown/grey grime collapses into the weathered wood's value range. Always
  // pair wood with the high-contrast mildew treatment regardless of which
  // generic grime roll the seeded level originally selected.
  const dirty = DIRTY_MATERIALS[cleanName === 'wood' ? 'mildew' : dirtyName];
  const clean = CLEAN_MATERIALS[cleanName];
  return {
    themeId: `${dirty.key}--${clean.key}`,
    dirtyAssetKey: dirty.key,
    cleanAssetKey: clean.key,
    dirtyTexUrl: dirty.url,
    cleanTexUrl: clean.url,
    dirtyTileScale: dirty.tileScale,
    cleanTileScale: clean.tileScale,
    dirtyLift: dirty.lift,
    cleanLift: clean.lift,
    dirtyTintBase: dirty.tintBase,
    dirtyTintLine: dirty.tintLine,
    cleanTintBase: clean.tintBase,
    cleanTintLine: clean.tintLine,
    cleanSparkleStrength: clean.sparkleStrength,
    cleanGlossStrength: clean.glossStrength,
    chunkColors: null,
  };
}

function primitiveContains(part, x, y) {
  const dx = x - (part.cx || 0);
  const dy = y - (part.cy || 0);
  const cos = part._cos ?? Math.cos(part.angle || 0);
  const sin = part._sin ?? Math.sin(part.angle || 0);
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  if (part.type === 'ellipse') {
    return (lx / part.rx) ** 2 + (ly / part.ry) ** 2 <= 1;
  }
  return Math.abs(lx) <= part.halfW && Math.abs(ly) <= part.halfH;
}

// Generator v1 compatibility. Existing careers finish their active grid job
// unchanged, then migrate to v2's winding walkway on the next level.
function legacyMazeContains(maze, x, y) {
  const dx = x - maze.cx;
  const dy = y - maze.cy;
  const lx = dx * maze.cos + dy * maze.sin;
  const ly = -dx * maze.sin + dy * maze.cos;
  const halfCorridor = maze.corridorWidth / 2;
  const gridX = lx / maze.cellSize + (maze.cols - 1) / 2;
  const gridY = ly / maze.cellSize + (maze.rows - 1) / 2;
  const nearestCol = Math.round(gridX);
  const nearestRow = Math.round(gridY);

  if (nearestCol >= 0 && nearestCol < maze.cols && nearestRow >= 0 && nearestRow < maze.rows) {
    const nodeX = (nearestCol - (maze.cols - 1) / 2) * maze.cellSize;
    const nodeY = (nearestRow - (maze.rows - 1) / 2) * maze.cellSize;
    if (Math.abs(lx - nodeX) <= halfCorridor && Math.abs(ly - nodeY) <= halfCorridor) return true;
  }

  const horizontalCol = Math.floor(gridX);
  if (
    nearestRow >= 0 && nearestRow < maze.rows
    && horizontalCol >= 0 && horizontalCol < maze.cols - 1
    && maze.horizontal[nearestRow * (maze.cols - 1) + horizontalCol]
  ) {
    const rowY = (nearestRow - (maze.rows - 1) / 2) * maze.cellSize;
    if (Math.abs(ly - rowY) <= halfCorridor && gridX >= horizontalCol && gridX <= horizontalCol + 1) {
      return true;
    }
  }

  const verticalRow = Math.floor(gridY);
  if (
    nearestCol >= 0 && nearestCol < maze.cols
    && verticalRow >= 0 && verticalRow < maze.rows - 1
    && maze.vertical[verticalRow * maze.cols + nearestCol]
  ) {
    const colX = (nearestCol - (maze.cols - 1) / 2) * maze.cellSize;
    if (Math.abs(lx - colX) <= halfCorridor && gridY >= verticalRow && gridY <= verticalRow + 1) {
      return true;
    }
  }

  return false;
}

function finalizeRasterRegion(data, metadata = {}) {
  const cells = [];
  let minPx = REGION_MASK_W;
  let maxPx = -1;
  let minPy = REGION_MASK_H;
  let maxPy = -1;
  let signature = 0x811c9dc5;

  for (let py = 0; py < REGION_MASK_H; py++) {
    for (let px = 0; px < REGION_MASK_W; px++) {
      const index = py * REGION_MASK_W + px;
      if (data[index] === 0) continue;
      cells.push(index);
      minPx = Math.min(minPx, px);
      maxPx = Math.max(maxPx, px);
      minPy = Math.min(minPy, py);
      maxPy = Math.max(maxPy, py);
      signature ^= index;
      signature = Math.imul(signature, 0x01000193);
    }
  }

  if (cells.length === 0) throw new Error('Level generator produced an empty region');

  const bounds = {
    minX: REGION_MIN_X + minPx * REGION_CELL_W,
    maxX: REGION_MIN_X + (maxPx + 1) * REGION_CELL_W,
    minY: REGION_MIN_Y + minPy * REGION_CELL_H,
    maxY: REGION_MIN_Y + (maxPy + 1) * REGION_CELL_H,
  };

  return {
    type: 'mask',
    width: REGION_MASK_W,
    height: REGION_MASK_H,
    worldWidth: REGION_WORLD_W,
    worldHeight: REGION_WORLD_H,
    data,
    playableCells: Uint32Array.from(cells),
    playableArea: cells.length * REGION_CELL_W * REGION_CELL_H,
    bounds,
    signature: (signature >>> 0).toString(16).padStart(8, '0'),
    ...metadata,
  };
}

function rasterizeRegion(predicate, metadata = {}) {
  const data = new Uint8Array(REGION_MASK_W * REGION_MASK_H);
  for (let py = 0; py < REGION_MASK_H; py++) {
    const y = REGION_MIN_Y + (py + 0.5) * REGION_CELL_H;
    for (let px = 0; px < REGION_MASK_W; px++) {
      const x = REGION_MIN_X + (px + 0.5) * REGION_CELL_W;
      if (predicate(x, y)) data[py * REGION_MASK_W + px] = 255;
    }
  }
  return finalizeRasterRegion(data, metadata);
}

function pointSegmentDistanceSq(x, y, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0
    ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSq))
    : 0;
  const closestX = a.x + dx * t;
  const closestY = a.y + dy * t;
  return (x - closestX) ** 2 + (y - closestY) ** 2;
}

// Rasterize only the local capsule around each short polyline segment. This
// keeps curved, wide paths inexpensive even on the 1024×768 canonical mask.
function rasterizePolyline(points, halfWidth, metadata = {}) {
  const data = new Uint8Array(REGION_MASK_W * REGION_MASK_H);
  const radiusSq = halfWidth * halfWidth;
  for (let segment = 1; segment < points.length; segment++) {
    const a = points[segment - 1];
    const b = points[segment];
    const minPx = Math.max(0, Math.floor((Math.min(a.x, b.x) - halfWidth - REGION_MIN_X) / REGION_CELL_W));
    const maxPx = Math.min(REGION_MASK_W - 1, Math.floor((Math.max(a.x, b.x) + halfWidth - REGION_MIN_X) / REGION_CELL_W));
    const minPy = Math.max(0, Math.floor((Math.min(a.y, b.y) - halfWidth - REGION_MIN_Y) / REGION_CELL_H));
    const maxPy = Math.min(REGION_MASK_H - 1, Math.floor((Math.max(a.y, b.y) + halfWidth - REGION_MIN_Y) / REGION_CELL_H));
    for (let py = minPy; py <= maxPy; py++) {
      const y = REGION_MIN_Y + (py + 0.5) * REGION_CELL_H;
      for (let px = minPx; px <= maxPx; px++) {
        const index = py * REGION_MASK_W + px;
        if (data[index] > 0) continue;
        const x = REGION_MIN_X + (px + 0.5) * REGION_CELL_W;
        if (pointSegmentDistanceSq(x, y, a, b) <= radiusSq) data[index] = 255;
      }
    }
  }
  return finalizeRasterRegion(data, metadata);
}

export function regionContains(region, x, y) {
  if (!region?.data) return false;
  const px = Math.floor((x - REGION_MIN_X) / REGION_WORLD_W * region.width);
  const py = Math.floor((y - REGION_MIN_Y) / REGION_WORLD_H * region.height);
  if (px < 0 || px >= region.width || py < 0 || py >= region.height) return false;
  return region.data[py * region.width + px] > 0;
}

function sampleRegion(region, rng) {
  const cellIndex = region.playableCells[Math.min(
    region.playableCells.length - 1,
    Math.floor(rng() * region.playableCells.length),
  )];
  const px = cellIndex % region.width;
  const py = Math.floor(cellIndex / region.width);
  return [
    REGION_MIN_X + (px + rng()) * REGION_CELL_W,
    REGION_MIN_Y + (py + rng()) * REGION_CELL_H,
  ];
}

function makePanConfig(bounds, keepAuthoredCenter = false) {
  if (keepAuthoredCenter) {
    return {
      start: { x: 0, y: 0 },
      limits: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
    };
  }
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2 - DEFAULT_VIEW_CENTER_Y;
  const halfW = (bounds.maxX - bounds.minX) / 2;
  const halfH = (bounds.maxY - bounds.minY) / 2;
  const travelX = Math.max(0, halfW - VIEW_HALF_W);
  const travelY = Math.max(0, halfH - VIEW_HALF_H);
  return {
    start: { x: centerX, y: centerY },
    limits: {
      minX: centerX - travelX,
      maxX: centerX + travelX,
      minY: centerY - travelY,
      maxY: centerY + travelY,
    },
  };
}

function debrisTuning(levelNumber, playableArea, seed, explicitCount = null) {
  const lateStage = Math.max(0, levelNumber - 6);
  return {
    seed,
    targetPieces: explicitCount ?? Math.min(
      180,
      Math.max(64, Math.round(42 + playableArea * 0.2 + lateStage * 2.5)),
    ),
    goldChance: Math.min(0.07, 0.008 + levelNumber * 0.003),
    armorChance: levelNumber <= 3 ? 0 : Math.min(0.34, (levelNumber - 3) * 0.035),
    clusterChance: levelNumber <= 5 ? 0 : Math.min(0.16, (levelNumber - 5) * 0.018),
    armorHpBonus: Math.min(2, Math.floor(Math.max(0, levelNumber - 12) / 12)),
  };
}

function difficultyFor(levelNumber, region, complexity, usesSectorCoverage) {
  const lateStage = Math.max(0, levelNumber - 6);
  return {
    playableArea: region.playableArea,
    topologyComplexity: complexity,
    completionTarget: levelNumber === 1 ? 0.92
      : levelNumber === 2 ? 0.94
        : levelNumber <= 4 ? 0.95
          : levelNumber <= 6 ? 0.96
            : Math.min(0.985, 0.97 + lateStage * 0.0005),
    sectorTarget: usesSectorCoverage ? Math.min(0.9, 0.8 + lateStage * 0.004) : 0,
    grimeResistance: levelNumber <= 4
      ? 1
      : Math.min(3, 1 + Math.log2(1 + levelNumber - 4) * 0.18),
    // A tier unlocked by clearing a job is first usable on the following job.
    recommendedPressureRank: levelNumber < 7 ? 0
      : levelNumber < 13 ? 1
        : levelNumber < 23 ? 2
          : 3,
  };
}

function buildLevel({
  levelNumber,
  campaignSeed,
  generatorVersion = LEVEL_GENERATOR_VERSION,
  name,
  zoneName,
  archetype,
  theme,
  region,
  complexity,
  explicitPieces = null,
  usesSectorCoverage = false,
  keepAuthoredCenter = false,
  seed,
  topology = null,
}) {
  const pan = makePanConfig(region.bounds, keepAuthoredCenter);
  const debris = debrisTuning(
    levelNumber,
    region.playableArea,
    deriveSeed(campaignSeed, levelNumber, 0xd3b215),
    explicitPieces,
  );
  const difficulty = difficultyFor(levelNumber, region, complexity, usesSectorCoverage);
  const shape = {
    name: zoneName,
    archetype,
    region,
    bounds: region.bounds,
    startPan: pan.start,
    panLimits: pan.limits,
    targetPieces: debris.targetPieces,
    debris,
    sample: (rng) => sampleRegion(region, rng),
    streamChunks: false,
  };

  return Object.freeze({
    id: `g${generatorVersion}-${levelNumber}-${seed.toString(16).padStart(8, '0')}`,
    generatorVersion,
    index: levelNumber,
    seed,
    campaignSeed,
    name,
    zoneName,
    archetype,
    ...theme,
    region,
    shape,
    debris,
    difficulty,
    topology,
  });
}

function authoredLevel(levelNumber, campaignSeed, generatorVersion = LEVEL_GENERATOR_VERSION) {
  const seed = deriveSeed(campaignSeed, levelNumber, 0xa0710);
  const cy = levelNumber === 1 ? 2 : 2.4;
  let name;
  let zoneName;
  let archetype;
  let predicate;
  let theme;
  let pieces;
  let complexity;

  if (levelNumber === 1) {
    name = 'Patio Pad';
    zoneName = 'Round Pad';
    archetype = 'circle';
    predicate = (x, y) => (x / 2.6) ** 2 + ((y - cy) / 2.6) ** 2 <= 1;
    theme = makeTheme('concrete', 'polystyrene');
    pieces = 14;
    complexity = 1;
  } else if (levelNumber === 2) {
    name = 'Front Sidewalk';
    zoneName = 'Sidewalk Run';
    archetype = 'rectangle';
    predicate = (x, y) => Math.abs(x) <= 8.2 && Math.abs(y - cy) <= 1.5;
    theme = makeTheme('concrete', 'polystyrene');
    pieces = 22;
    complexity = 1.15;
  } else if (levelNumber === 3) {
    name = 'Garage Apron';
    zoneName = 'Apron Block';
    archetype = 'rectangle';
    predicate = (x, y) => Math.abs(x) <= 4.5 && Math.abs(y - 2.6) <= 3.1;
    theme = makeTheme('ground', 'polystyrene');
    pieces = 30;
    complexity = 1.3;
  } else {
    name = 'House Siding';
    zoneName = 'Siding Panel';
    archetype = 'rectangle';
    predicate = (x, y) => Math.abs(x) <= 7.2 && Math.abs(y - 2.8) <= 3.6;
    // Wood is the clean substrate. Pale mildew is washed off to reveal it.
    theme = makeTheme('concrete', 'wood');
    pieces = 40;
    complexity = 1.5;
  }

  const region = rasterizeRegion(predicate, { archetype });
  return buildLevel({
    levelNumber,
    campaignSeed,
    generatorVersion,
    name,
    zoneName,
    archetype,
    theme,
    region,
    complexity,
    explicitPieces: pieces,
    keepAuthoredCenter: true,
    seed,
  });
}

function transitionLevel(levelNumber, campaignSeed, generatorVersion = LEVEL_GENERATOR_VERSION) {
  const seed = deriveSeed(campaignSeed, levelNumber, 0x7a4517);
  const rng = createSeededRng(seed);
  const cy = 2.4;
  const angle = range(rng, -0.12, 0.12);
  const parts = levelNumber === 5
    ? [
      { type: 'rect', halfW: 7.2, halfH: 2.25, cx: 0, cy, angle },
      { type: 'rect', halfW: 2.25, halfH: 5.1, cx: range(rng, -1, 1), cy, angle: -angle },
      { type: 'ellipse', rx: 3.1, ry: 2.4, cx: -6.4, cy: cy + range(rng, -1, 1), angle: 0 },
      { type: 'ellipse', rx: 3.1, ry: 2.4, cx: 6.4, cy: cy + range(rng, -1, 1), angle: 0 },
    ]
    : [
      { type: 'rect', halfW: 8.8, halfH: 1.55, cx: 0, cy: cy + 4.2, angle },
      { type: 'rect', halfW: 8.8, halfH: 1.55, cx: 0, cy: cy - 4.2, angle },
      { type: 'rect', halfW: 1.55, halfH: 4.8, cx: -7.3, cy, angle: -angle },
      { type: 'rect', halfW: 1.55, halfH: 4.8, cx: 7.3, cy, angle: -angle },
      { type: 'rect', halfW: 1.45, halfH: 4.4, cx: range(rng, -1.5, 1.5), cy, angle },
    ];
  for (const part of parts) {
    part._cos = Math.cos(part.angle || 0);
    part._sin = Math.sin(part.angle || 0);
  }
  const predicate = (x, y) => parts.some((part) => primitiveContains(part, x, y));
  const region = rasterizeRegion(predicate, { archetype: 'compound', partCount: parts.length });
  const wood = levelNumber === 6 && rng() > 0.45;

  return buildLevel({
    levelNumber,
    campaignSeed,
    generatorVersion,
    name: levelNumber === 5 ? 'Courtyard Sections' : 'Workshop Channels',
    zoneName: levelNumber === 5 ? 'Linked Courtyard' : 'Service Loop',
    archetype: 'compound',
    theme: makeTheme(levelNumber === 5 ? 'ground' : 'concrete', wood ? 'wood' : 'polystyrene'),
    region,
    complexity: levelNumber === 5 ? 1.9 : 2.35,
    explicitPieces: levelNumber === 5 ? 52 : 64,
    seed,
    topology: { connected: true, partCount: parts.length },
  });
}

function carveMazeV1(levelNumber, campaignSeed) {
  const seed = deriveSeed(campaignSeed, levelNumber, 0x6d415a45);
  const rng = createSeededRng(seed);
  const stage = levelNumber - 7;
  const cols = Math.min(14, 6 + Math.floor(stage / 2));
  const rows = Math.min(10, 5 + Math.floor(stage / 3));
  const cellSize = Math.min(4, 3.45 + stage * 0.025);
  const corridorWidth = Math.max(1.2, 1.7 - stage * 0.015);
  const horizontal = new Uint8Array(rows * Math.max(0, cols - 1));
  const vertical = new Uint8Array(Math.max(0, rows - 1) * cols);
  const visited = new Uint8Array(cols * rows);
  const stack = [];
  const startCol = Math.floor(cols / 2);
  const startRow = Math.floor(rows / 2);
  const startIndex = startRow * cols + startCol;
  visited[startIndex] = 1;
  stack.push(startIndex);

  const directionBuffer = [0, 1, 2, 3];
  let edgeCount = 0;
  while (stack.length) {
    const current = stack[stack.length - 1];
    const col = current % cols;
    const row = Math.floor(current / cols);
    for (let i = directionBuffer.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [directionBuffer[i], directionBuffer[j]] = [directionBuffer[j], directionBuffer[i]];
    }
    let advanced = false;
    for (const direction of directionBuffer) {
      const nextCol = col + (direction === 0 ? 1 : direction === 1 ? -1 : 0);
      const nextRow = row + (direction === 2 ? 1 : direction === 3 ? -1 : 0);
      if (nextCol < 0 || nextCol >= cols || nextRow < 0 || nextRow >= rows) continue;
      const nextIndex = nextRow * cols + nextCol;
      if (visited[nextIndex]) continue;
      if (nextCol !== col) {
        horizontal[row * (cols - 1) + Math.min(col, nextCol)] = 1;
      } else {
        vertical[Math.min(row, nextRow) * cols + col] = 1;
      }
      edgeCount++;
      visited[nextIndex] = 1;
      stack.push(nextIndex);
      advanced = true;
      break;
    }
    if (!advanced) stack.pop();
  }

  const loopChance = Math.min(0.16, 0.035 + stage * 0.003);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const index = row * (cols - 1) + col;
      if (!horizontal[index] && rng() < loopChance) {
        horizontal[index] = 1;
        edgeCount++;
      }
    }
  }
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols; col++) {
      const index = row * cols + col;
      if (!vertical[index] && rng() < loopChance) {
        vertical[index] = 1;
        edgeCount++;
      }
    }
  }

  const maze = {
    cols,
    rows,
    cellSize,
    corridorWidth,
    horizontal,
    vertical,
    cx: range(rng, -1.2, 1.2),
    cy: DEFAULT_VIEW_CENTER_Y + range(rng, -0.6, 0.6),
    angle: range(rng, -0.18, 0.18),
  };
  maze.cos = Math.cos(maze.angle);
  maze.sin = Math.sin(maze.angle);
  const predicate = (x, y) => legacyMazeContains(maze, x, y);
  const nodeCount = cols * rows;
  const degrees = new Uint8Array(nodeCount);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols - 1; col++) {
      if (!horizontal[row * (cols - 1) + col]) continue;
      degrees[row * cols + col]++;
      degrees[row * cols + col + 1]++;
    }
  }
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols; col++) {
      if (!vertical[row * cols + col]) continue;
      degrees[row * cols + col]++;
      degrees[(row + 1) * cols + col]++;
    }
  }
  let deadEnds = 0;
  for (const degree of degrees) if (degree === 1) deadEnds++;

  const region = rasterizeRegion(predicate, {
    archetype: 'maze',
    cols,
    rows,
    corridorWidth,
  });
  const adjectives = ['Branching', 'Twisting', 'Layered', 'Crosscut', 'Winding', 'Interlock'];
  const jobs = ['Garden Walkways', 'Maintenance Grid', 'Service Channels', 'Courtyard Maze', 'Loading-Bay Paths'];
  const adjective = adjectives[Math.floor(rng() * adjectives.length)];
  const job = jobs[Math.floor(rng() * jobs.length)];
  const cleanName = rng() < 0.32 ? 'wood' : 'polystyrene';
  const dirtyName = rng() < 0.42 ? 'ground' : 'concrete';
  const complexity = 2.8 + Math.log2(nodeCount) * 0.65 + (deadEnds / nodeCount) * 2.2 + stage * 0.035;

  return buildLevel({
    levelNumber,
    campaignSeed,
    generatorVersion: 1,
    name: `${adjective} ${job}`,
    zoneName: `${cols}×${rows} Connected Grid`,
    archetype: 'maze',
    theme: makeTheme(dirtyName, cleanName),
    region,
    complexity,
    usesSectorCoverage: true,
    seed,
    topology: {
      connected: true,
      cols,
      rows,
      nodeCount,
      edgeCount,
      deadEnds,
      loops: Math.max(0, edgeCount - (nodeCount - 1)),
      corridorWidth,
    },
  });
}

function buildWindingWalkway(levelNumber, campaignSeed) {
  const seed = deriveSeed(campaignSeed, levelNumber, 0x57414c4b);
  const rng = createSeededRng(seed);
  const stage = Math.max(0, levelNumber - 7);
  // Each band is wider than the strongest loadout attainable at that point.
  // A player therefore washes a real strip instead of erasing a thread-thin
  // corridor (or a nearby branch) with one off-center pass.
  const expectedSprayWidth = levelNumber < 11 ? 7.1875
    : levelNumber < 13 ? 7.8125
      : levelNumber < 19 ? 8.75
        : levelNumber < 23 ? 10
          : 10.9375;
  const pathWidth = Math.min(12.25, Math.max(7.75, expectedSprayWidth * 1.1));
  const halfWidth = pathWidth / 2;
  const longSpan = Math.min(78, 30 + stage * 2.2);
  const centerlineSpan = Math.max(4, longSpan - pathWidth);
  const lateralAmplitude = Math.min(8, 1.5 + stage * 0.35);
  const orientation = rng() < 0.5 ? 'horizontal' : 'vertical';
  const centerX = range(rng, -1.2, 1.2);
  const centerY = DEFAULT_VIEW_CENTER_Y + range(rng, -0.7, 0.7);
  const harmonicCycles = Math.min(3.25, 1.15 + stage * 0.055);
  const phaseA = range(rng, -Math.PI, Math.PI);
  const phaseB = range(rng, -Math.PI, Math.PI);
  const steps = Math.max(48, Math.ceil(centerlineSpan / 0.45));
  const lateralValues = [];
  let maxLateral = 0;
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const lateral = Math.sin(Math.PI * 2 * harmonicCycles * t + phaseA)
      + 0.32 * Math.sin(Math.PI * 2 * (harmonicCycles + 0.85) * t + phaseB);
    lateralValues.push(lateral);
    maxLateral = Math.max(maxLateral, Math.abs(lateral));
  }
  const lateralScale = lateralAmplitude / Math.max(0.001, maxLateral);
  const points = lateralValues.map((lateral, step) => {
    const t = step / steps;
    const major = (t - 0.5) * centerlineSpan;
    const minor = lateral * lateralScale;
    return orientation === 'horizontal'
      ? { x: centerX + major, y: centerY + minor }
      : { x: centerX + minor, y: centerY + major };
  });

  let pathLength = 0;
  for (let i = 1; i < points.length; i++) {
    pathLength += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const checkpoints = [];
  for (let checkpoint = 0; checkpoint < 9; checkpoint++) {
    const index = Math.round(checkpoint / 8 * (points.length - 1));
    const previous = points[Math.max(0, index - 1)];
    const current = points[index];
    const next = points[Math.min(points.length - 1, index + 1)];
    const tangentX = next.x - previous.x;
    const tangentY = next.y - previous.y;
    const tangentLength = Math.max(0.0001, Math.hypot(tangentX, tangentY));
    checkpoints.push({
      x: current.x,
      y: current.y,
      normalX: -tangentY / tangentLength,
      normalY: tangentX / tangentLength,
    });
  }
  const region = rasterizePolyline(points, halfWidth, {
    archetype: 'walkway',
    pathWidth,
    longSpan,
    lateralAmplitude,
    orientation,
    pathLength,
  });
  const adjectives = ['Winding', 'Meandering', 'Curving', 'Ribbon', 'Looping', 'S-Bend'];
  const jobs = ['Garden Walk', 'Riverside Path', 'Courtyard Walkway', 'Park Sidewalk', 'Service Walk', 'Promenade'];
  const adjective = adjectives[Math.floor(rng() * adjectives.length)];
  const job = jobs[Math.floor(rng() * jobs.length)];
  const cleanName = rng() < 0.32 ? 'wood' : 'polystyrene';
  const dirtyName = rng() < 0.42 ? 'ground' : 'concrete';
  const complexity = 3.2
    + harmonicCycles * 0.5
    + Math.log2(1 + pathLength / 20) * 0.55
    + Math.min(1.2, stage * 0.025);
  const bounds = region.bounds;
  const horizontalSpan = bounds.maxX - bounds.minX;
  const verticalSpan = bounds.maxY - bounds.minY;

  return buildLevel({
    levelNumber,
    campaignSeed,
    name: `${adjective} ${job}`,
    zoneName: `${pathWidth.toFixed(1)}m Curved Walkway`,
    archetype: 'walkway',
    theme: makeTheme(dirtyName, cleanName),
    region,
    complexity,
    usesSectorCoverage: true,
    seed,
    topology: {
      connected: true,
      kind: 'monotonic-walkway',
      orientation,
      pathWidth,
      expectedSprayWidth,
      widthToSprayRatio: pathWidth / expectedSprayWidth,
      pathLength,
      longSpan,
      lateralAmplitude,
      harmonicCycles,
      nonAdjacentBranches: 0,
      checkpoints,
      horizontalSpan,
      verticalSpan,
    },
  });
}

const levelCache = new Map();

export function generateLevel(levelNumber, campaignSeed = DEFAULT_CAMPAIGN_SEED, generatorVersion = LEVEL_GENERATOR_VERSION) {
  const wave = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(levelNumber) || 1)));
  const seed = Number.isFinite(campaignSeed) ? campaignSeed >>> 0 : DEFAULT_CAMPAIGN_SEED;
  const version = generatorVersion === 1 || generatorVersion === LEVEL_GENERATOR_VERSION
    ? generatorVersion
    : LEVEL_GENERATOR_VERSION;
  if (version !== generatorVersion) {
    console.warn(`Unknown level generator v${generatorVersion}; using v${LEVEL_GENERATOR_VERSION}`);
  }
  const cacheKey = `${version}:${seed}:${wave}`;
  if (levelCache.has(cacheKey)) return levelCache.get(cacheKey);

  const level = wave <= 4
    ? authoredLevel(wave, seed, version)
    : wave <= 6
      ? transitionLevel(wave, seed, version)
      : version === 1
        ? carveMazeV1(wave, seed)
        : buildWindingWalkway(wave, seed);
  levelCache.set(cacheKey, level);
  while (levelCache.size > 4) levelCache.delete(levelCache.keys().next().value);
  return level;
}

export function levelForWave(wave, campaignSeed, generatorVersion) {
  return generateLevel(wave, campaignSeed, generatorVersion);
}

export function nextLevelForWave(wave, campaignSeed, generatorVersion) {
  return generateLevel(wave + 1, campaignSeed, generatorVersion);
}

export function shapeForWave(wave, campaignSeed, generatorVersion) {
  return generateLevel(wave, campaignSeed, generatorVersion).shape;
}
