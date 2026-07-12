import { createSeededRng, deriveSeed } from './levels.js';

export const VEGETATION_CAPACITY = 256;
export const VEGETATION_CLEARANCE = 0.32;
export const VEGETATION_EDGE_BELT = 4.2;

const VEGETATION_SEED_NAMESPACE = 0x47524153;
const GRID_SPACING = 1.18;
const GRID_JITTER = GRID_SPACING * 0.38;

// The source files are irregular atlases rather than tileable ground textures.
// Crops use a top-left origin and are packed into fixed 512px cells at runtime.
export const VEGETATION_SPRITES = Object.freeze([
  {
    id: 'celandine-leaf', source: 'celandine', atlasCell: 0,
    crop: [0.166, 0.439, 0.352, 0.635], size: [0.78, 1.18], weight: 0.035,
    tint: 0x6f9f3b,
  },
  {
    id: 'celandine-flower-a', source: 'celandine', atlasCell: 1,
    crop: [0.264, 0.723, 0.381, 0.894], size: [0.58, 0.9], weight: 0.05,
    tint: 0x9fca50,
  },
  {
    id: 'celandine-flower-b', source: 'celandine', atlasCell: 2,
    crop: [0.430, 0.786, 0.576, 0.952], size: [0.58, 0.92], weight: 0.05,
    tint: 0xa5cf55,
  },
  {
    id: 'bermuda-fan', source: 'bermuda', atlasCell: 3,
    crop: [0.037, 0.151, 0.317, 0.303], size: [1.05, 1.62], weight: 0.155,
    tint: 0x93c64e,
  },
  {
    id: 'bermuda-compact', source: 'bermuda', atlasCell: 4,
    crop: [0.034, 0.396, 0.210, 0.566], size: [0.92, 1.48], weight: 0.16,
    tint: 0x7fbd42,
  },
  {
    id: 'bermuda-lush', source: 'bermuda', atlasCell: 5,
    crop: [0.503, 0.342, 0.737, 0.576], size: [1.0, 1.62], weight: 0.16,
    tint: 0x75b83d,
  },
  {
    id: 'medium-grass-a', source: 'medium', atlasCell: 6,
    crop: [0.205, 0.713, 0.513, 0.918], size: [1.35, 2.15], weight: 0.11,
    tint: 0xb2c85d,
  },
  {
    id: 'medium-grass-b', source: 'medium', atlasCell: 7,
    crop: [0.562, 0.713, 0.864, 0.898], size: [1.3, 2.1], weight: 0.11,
    tint: 0xa8c254,
  },
  {
    id: 'moss-fern-a', source: 'moss', atlasCell: 8,
    crop: [0.034, 0.586, 0.220, 0.903], size: [0.8, 1.35], weight: 0.055,
    tint: 0x6fae4a,
  },
  {
    id: 'moss-fern-b', source: 'moss', atlasCell: 9,
    crop: [0.234, 0.601, 0.464, 0.918], size: [0.82, 1.38], weight: 0.055,
    tint: 0x65a943,
  },
  {
    id: 'moss-fern-c', source: 'moss', atlasCell: 10,
    crop: [0.693, 0.610, 0.928, 0.908], size: [0.82, 1.38], weight: 0.055,
    tint: 0x70b34b,
  },
]);

const SPRITE_WEIGHT = VEGETATION_SPRITES.reduce((sum, sprite) => sum + sprite.weight, 0);

function randomRange(rng, min, max) {
  return min + (max - min) * rng();
}

function pickSpriteIndex(rng) {
  let roll = rng() * SPRITE_WEIGHT;
  for (let index = 0; index < VEGETATION_SPRITES.length; index++) {
    roll -= VEGETATION_SPRITES[index].weight;
    if (roll <= 0) return index;
  }
  return VEGETATION_SPRITES.length - 1;
}

function regionGeometry(region) {
  const cellWidth = region.worldWidth / region.width;
  const cellHeight = region.worldHeight / region.height;
  return {
    cellWidth,
    cellHeight,
    minX: -region.worldWidth / 2,
    minY: -region.worldHeight / 2,
  };
}

// A raster cell represents an area, not only its center. This circle/AABB test
// therefore provides a conservative, pixel-exact guard around the wash mask.
export function regionIntersectsDisk(region, x, y, radius) {
  if (!region?.data || radius < 0) return false;
  const geometry = regionGeometry(region);
  const minPx = Math.max(0, Math.floor((x - radius - geometry.minX) / geometry.cellWidth));
  const maxPx = Math.min(region.width - 1, Math.floor((x + radius - geometry.minX) / geometry.cellWidth));
  const minPy = Math.max(0, Math.floor((y - radius - geometry.minY) / geometry.cellHeight));
  const maxPy = Math.min(region.height - 1, Math.floor((y + radius - geometry.minY) / geometry.cellHeight));
  const radiusSq = radius * radius;

  for (let py = minPy; py <= maxPy; py++) {
    const cellMinY = geometry.minY + py * geometry.cellHeight;
    const cellMaxY = cellMinY + geometry.cellHeight;
    const nearestY = Math.max(cellMinY, Math.min(cellMaxY, y));
    for (let px = minPx; px <= maxPx; px++) {
      if (region.data[py * region.width + px] === 0) continue;
      const cellMinX = geometry.minX + px * geometry.cellWidth;
      const cellMaxX = cellMinX + geometry.cellWidth;
      const nearestX = Math.max(cellMinX, Math.min(cellMaxX, x));
      if ((nearestX - x) ** 2 + (nearestY - y) ** 2 <= radiusSq) return true;
    }
  }
  return false;
}

function distanceToRegion(region, x, y, searchRadius) {
  const geometry = regionGeometry(region);
  const minPx = Math.max(0, Math.floor((x - searchRadius - geometry.minX) / geometry.cellWidth));
  const maxPx = Math.min(region.width - 1, Math.floor((x + searchRadius - geometry.minX) / geometry.cellWidth));
  const minPy = Math.max(0, Math.floor((y - searchRadius - geometry.minY) / geometry.cellHeight));
  const maxPy = Math.min(region.height - 1, Math.floor((y + searchRadius - geometry.minY) / geometry.cellHeight));
  let nearestSq = Infinity;

  for (let py = minPy; py <= maxPy; py++) {
    const cellMinY = geometry.minY + py * geometry.cellHeight;
    const cellMaxY = cellMinY + geometry.cellHeight;
    const dy = y < cellMinY ? cellMinY - y : y > cellMaxY ? y - cellMaxY : 0;
    for (let px = minPx; px <= maxPx; px++) {
      if (region.data[py * region.width + px] === 0) continue;
      const cellMinX = geometry.minX + px * geometry.cellWidth;
      const cellMaxX = cellMinX + geometry.cellWidth;
      const dx = x < cellMinX ? cellMinX - x : x > cellMaxX ? x - cellMaxX : 0;
      nearestSq = Math.min(nearestSq, dx * dx + dy * dy);
    }
  }
  return Math.sqrt(nearestSq);
}

function footprintRadius(width, height) {
  return Math.hypot(width, height) * 0.5;
}

export function vegetationPlacementIsClear(region, placement) {
  return !regionIntersectsDisk(
    region,
    placement.x,
    placement.y,
    placement.radius + VEGETATION_CLEARANCE,
  );
}

function placementTarget(level, capacity) {
  const area = Math.max(1, level.region.playableArea || 1);
  return Math.min(
    capacity,
    Math.max(36, Math.round(26 + Math.sqrt(area) * 4.1 + Math.min(80, level.index) * 1.2)),
  );
}

function layoutSignature(placements) {
  let hash = 0x811c9dc5;
  const add = (value) => {
    hash ^= value >>> 0;
    hash = Math.imul(hash, 0x01000193);
  };
  for (const placement of placements) {
    add(placement.spriteIndex);
    add(Math.round((placement.x + 100) * 1000));
    add(Math.round((placement.y + 100) * 1000));
    add(Math.round(placement.width * 1000));
    add(Math.round(placement.height * 1000));
    add(Math.round(placement.rotation * 1000));
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function generateVegetationLayout(level, capacity = VEGETATION_CAPACITY) {
  const region = level.region;
  const seed = deriveSeed(
    Number.isFinite(level.campaignSeed) ? level.campaignSeed : level.seed,
    level.index,
    VEGETATION_SEED_NAMESPACE,
  );
  const rng = createSeededRng(seed);
  const candidates = [];
  const bounds = region.bounds;
  const startX = Math.floor((bounds.minX - VEGETATION_EDGE_BELT) / GRID_SPACING) * GRID_SPACING;
  const endX = Math.ceil((bounds.maxX + VEGETATION_EDGE_BELT) / GRID_SPACING) * GRID_SPACING;
  const startY = Math.floor((bounds.minY - VEGETATION_EDGE_BELT) / GRID_SPACING) * GRID_SPACING;
  const endY = Math.ceil((bounds.maxY + VEGETATION_EDGE_BELT) / GRID_SPACING) * GRID_SPACING;

  for (let gy = startY; gy <= endY; gy += GRID_SPACING) {
    for (let gx = startX; gx <= endX; gx += GRID_SPACING) {
      const spriteIndex = pickSpriteIndex(rng);
      const sprite = VEGETATION_SPRITES[spriteIndex];
      const cropWidth = sprite.crop[2] - sprite.crop[0];
      const cropHeight = sprite.crop[3] - sprite.crop[1];
      const aspect = cropWidth / cropHeight;
      const maxDimension = randomRange(rng, sprite.size[0], sprite.size[1]);
      const width = aspect >= 1 ? maxDimension : maxDimension * aspect;
      const height = aspect >= 1 ? maxDimension / aspect : maxDimension;
      candidates.push({
        spriteIndex,
        x: gx + randomRange(rng, -GRID_JITTER, GRID_JITTER),
        y: gy + randomRange(rng, -GRID_JITTER, GRID_JITTER),
        width,
        height,
        radius: footprintRadius(width, height),
        rotation: rng() * Math.PI * 2,
        brightness: randomRange(rng, 0.88, 1.08),
        z: randomRange(rng, 0.024, 0.038),
      });
    }
  }

  // Shuffling prevents a long generated walkway from exhausting the fixed pool
  // at one end while keeping the result perfectly repeatable for a level seed.
  for (let index = candidates.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(rng() * (index + 1));
    [candidates[index], candidates[swapIndex]] = [candidates[swapIndex], candidates[index]];
  }

  const targetCount = placementTarget(level, capacity);
  const placements = [];
  const rejections = { footprint: 0, tooFar: 0, overlap: 0 };
  let minClearance = Infinity;

  for (const candidate of candidates) {
    if (placements.length >= targetCount) break;
    const guardedRadius = candidate.radius + VEGETATION_CLEARANCE;
    if (regionIntersectsDisk(region, candidate.x, candidate.y, guardedRadius)) {
      rejections.footprint++;
      continue;
    }
    if (!regionIntersectsDisk(region, candidate.x, candidate.y, VEGETATION_EDGE_BELT)) {
      rejections.tooFar++;
      continue;
    }
    const overlaps = placements.some((placed) => {
      const minimumSpacing = (candidate.radius + placed.radius) * 0.34;
      return (candidate.x - placed.x) ** 2 + (candidate.y - placed.y) ** 2
        < minimumSpacing * minimumSpacing;
    });
    if (overlaps) {
      rejections.overlap++;
      continue;
    }

    const distance = distanceToRegion(region, candidate.x, candidate.y, VEGETATION_EDGE_BELT);
    const clearance = distance - candidate.radius;
    minClearance = Math.min(minClearance, clearance);
    placements.push({ ...candidate, clearance });
  }

  return {
    seed,
    signature: layoutSignature(placements),
    capacity,
    targetCount,
    candidateCount: candidates.length,
    instanceCount: placements.length,
    minClearance: Number.isFinite(minClearance) ? minClearance : null,
    activeSprites: [...new Set(placements.map((placement) => (
      VEGETATION_SPRITES[placement.spriteIndex].id
    )))],
    rejections,
    placements,
  };
}
