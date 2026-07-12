import * as THREE from 'three';
import plasterUrl from '../assets/textures/rough_plaster_brick_04_diff_4k.jpg?url';
import rustyUrl   from '../assets/textures/rusty_metal_02_diff_4k.jpg?url';
// The moss_01 pack is an alpha-cutout sprite sheet (black where alpha=0), so
// it cannot wrap solid geometry — the tileable leaf-litter photo from the
// same folder is what actually reads as moss on a chunk.
import mossUrl    from '../assets/textures/grass/forest_leaves_02_diffuse_4k.jpg?url';
import { createSeededRng, regionContains } from './levels.js';

const _tLoader = new THREE.TextureLoader();
function _loadTex(url) {
  const t = _tLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
const plasterTex = _loadTex(plasterUrl);
const rustyTex   = _loadTex(rustyUrl);
const mossTex    = _loadTex(mossUrl);

// Muted, well-lit earth palette — greys, browns, mossy greens; brightness
// comes from the scene lights, not from saturated tints or emissive glow.
// Each variant pairs its tint with the texture that sells it: moss for the
// organic greens, plaster grit for the mineral greys and browns.
// Note: these tints MULTIPLY against mid-dark diffuse maps, so they sit well
// above the target on-screen tone — a mid-grey tint over the plaster/moss
// textures lands near charcoal, not grey.
const DIRT_VARIANTS = [
  { color: 0xbdb4a2, tex: 'plaster' }, // warm stone grey
  { color: 0xa39c8c, tex: 'plaster' }, // dry mud
  { color: 0xb09877, tex: 'plaster' }, // packed earth
  { color: 0xcfc6b0, tex: 'plaster' }, // pale silt
  { color: 0x8d8271, tex: 'plaster' }, // dark loam
  { color: 0xb5a488, tex: 'plaster' }, // driftwood brown
  { color: 0x9cb37e, tex: 'moss' },    // mossy olive
  { color: 0x87a06b, tex: 'moss' },    // deep moss
  { color: 0xa8b493, tex: 'moss' },    // sage grey-green
  { color: 0xb7bb8a, tex: 'moss' },    // lichen
];

const VARIANT_TEXTURES = { plaster: plasterTex, moss: mossTex };

// Accepts theme overrides as plain hex values or {color, tex} variants.
function normalizeVariant(entry) {
  if (typeof entry === 'number') return { color: entry, tex: 'plaster' };
  return entry;
}

const SIZE_CLASSES = [
  { name: 'small',  min: 0.28, max: 0.52, points: 10,  weight: 0.45 },
  { name: 'medium', min: 0.6,  max: 0.9,  points: 25,  weight: 0.35 },
  { name: 'large',  min: 0.95, max: 1.3,  points: 50,  weight: 0.20 }
];

const COS35 = Math.cos(0.35);
const SIN35 = Math.sin(0.35);
const VIEW_HX = 18;
const VIEW_HY = 12;
const CHUNK   = 10;

// Armored dirt uses a short authored spring instead of rigid-body physics.
// The response is intentionally readable inside the 90 ms spray hit cadence:
// it leans downstream quickly, flutters, then returns exactly to its anchor.
const RESIST_TILT_RESPONSE = 12.0;
const RESIST_TILT_DECAY = 3.2;
const RESIST_FLUTTER_SPEED = 24.0;
const RESIST_FLUTTER_DECAY = 5.0;
const RESIST_LIFT_DECAY = 4.2;
const RESIST_FLASH_DECAY = 22.0;

function randomRange(rng, min, max) {
  return min + (max - min) * rng();
}

function pickSizeClass(wave, rng) {
  // Later waves skew toward smalls (more sweeping needed)
  const smallWeight = Math.min(0.70, 0.45 + wave * 0.025);
  const r = rng();
  if (r < smallWeight) return SIZE_CLASSES[0];
  if (r < smallWeight + 0.25) return SIZE_CLASSES[1];
  return SIZE_CLASSES[2];
}

const GEOMETRY_RADIUS_FACTORS = [Math.sqrt(3) / 2, 0.5, 0.5, 0.55];

function pickGeometryKind(rng) {
  return Math.floor(rng() * 4);
}

function makeGeometry(size, kind) {
  switch (kind) {
    case 0: return new THREE.BoxGeometry(size, size, size);
    case 1: return new THREE.SphereGeometry(size * 0.5, 12, 10);
    case 2: return new THREE.DodecahedronGeometry(size * 0.5, 0);
    case 3: return new THREE.OctahedronGeometry(size * 0.55, 0);
  }
}

function disposeMeshTree(root) {
  root.traverse((child) => {
    child.geometry?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material?.dispose();
  });
}

// Single material factory. Dirt should read as matte, well-lit matter — the
// low emissive floor only keeps shadowed faces from going dead black, it must
// never make a chunk glow like candy.
function _makeMaterial(colorHex, emissiveIntensity = 0.1, texMap = null) {
  return new THREE.MeshStandardMaterial({
    color:  colorHex,
    map:    texMap,
    emissive: colorHex,
    emissiveIntensity,
    roughness: texMap ? 0.82 : 0.68,
    metalness: 0.02,
    transparent: true,
    opacity: 1,
  });
}

export class DirtSystem {
  constructor(scene, surfaceMesh) {
    this.scene = scene;
    this.surface = surfaceMesh;
    this._objects = [];
    this.normal = new THREE.Vector3(0, 0, 1)
      .applyQuaternion(surfaceMesh.quaternion)
      .normalize();
    this._group = new THREE.Group();
    scene.add(this._group);
    this._seeded = new Set();
    this._wave = 1;
    this._hitPoints = new Map();
    // Chunk → mesh array for culling streamed pieces
    this._chunkMeshes = new Map();
    this._chunkColors = null; // null = use default DIRT_VARIANTS palette
    this._spawnSample = null; // null = use default full-field uniform spawn
    this._region = null; // null = no constraint (revealChunks can spawn anywhere)
    this._maxPieces = null; // null = keep the wave-indexed count as-is
    this._targetPieces = null;
    this._debrisTuning = null;
    this._streamChunks = false;
    this._debrisSeed = 1;
    this._rng = createSeededRng(1);

    // Shared reaction scratch keeps the held-spray path allocation-free.
    this._reactionTangent = new THREE.Vector3();
    this._reactionAxis = new THREE.Vector3();
    this._reactionWorldPos = new THREE.Vector3();
    this._reactionQuaternion = new THREE.Quaternion();
  }

  setWave(n) { this._wave = n; }

  // theme: a LEVEL_THEMES entry (see levels.js). chunkColors is optional —
  // null keeps today's default palette (a v1 scope choice, see plan).
  setTheme(theme) {
    this._chunkColors = theme.chunkColors ?? null;
  }

  // shape: a LEVEL_SHAPES entry (see levels.js), or null for default full-field.
  setShape(shape) {
    this._spawnSample = shape && shape.sample ? shape.sample : null;
    this._region = shape?.region || null;
    this._maxPieces = shape && shape.maxPieces ? shape.maxPieces : null;
    this._targetPieces = shape?.targetPieces ?? null;
    this._debrisTuning = shape?.debris ?? null;
    this._streamChunks = !!shape?.streamChunks;
    this._debrisSeed = shape?.debris?.seed ?? 1;
    this._rng = createSeededRng(this._debrisSeed);
  }

  spawn() {
    this._rng = createSeededRng(this._debrisSeed);
    for (const m of this._objects) {
      this._group.remove(m);
      disposeMeshTree(m);
    }
    this._objects.length = 0;
    this._hitPoints.clear();
    this._seeded.clear();
    this._chunkMeshes.clear();

    // Generated levels provide a deterministic target count. The wave formula
    // remains as a fallback for hand-authored debug shapes.
    const base = Math.min(120, 80 + (this._wave - 1) * 6);
    let count = this._targetPieces ?? (base + Math.floor(this._rng() * 16));
    if (this._maxPieces) count = Math.min(count, this._maxPieces);
    for (let i = 0; i < count; i++) {
      const [u, v] = this._spawnSample
        ? this._spawnSample(this._rng)
        : [randomRange(this._rng, -40, 40), randomRange(this._rng, -30, 30)];
      this._spawnOne(u, v);
    }
    return this._objects.length;
  }

  // Returns: 'destroyed' | 'damaged' | 'split' — for main.js to react.
  // Power Surge can bypass remaining armor, while the other feedback inputs
  // keep a resisted hit and its eventual launch pointed along the same stream.
  hit(mesh, options = {}) {
    // Preserve the old boolean form for any debug callers outside main.js.
    if (typeof options === 'boolean') options = { forceDestroy: options };
    const {
      forceDestroy = false,
      incomingDirection = null,
      impactPoint = null,
      pressure = 1,
      armorDamage = 1,
    } = options;

    if (!this._hitPoints.has(mesh)) return 'destroyed';

    const hp = this._hitPoints.get(mesh);
    const damage = Math.max(1, Math.floor(armorDamage));
    if (forceDestroy || hp <= damage) {
      this._hitPoints.delete(mesh);

      if (mesh.userData.isCluster) {
        // Cluster bomb: split into 4 smalls at world position
        const worldPos = new THREE.Vector3();
        mesh.getWorldPosition(worldPos);
        const children = [];
        for (let i = 0; i < 4; i++) {
          const child = this._spawnSmallAt(worldPos, mesh.userData.chunkKey ?? null);
          if (child) children.push(child);
        }
        return { type: 'split', children };
      }

      return { type: 'destroyed' };
    }

    const hpLeft = hp - damage;
    this._hitPoints.set(mesh, hpLeft);

    this._kickResistantPiece(mesh, incomingDirection, impactPoint, pressure);

    // Shell cracks: fade opacity and expand scale toward the final hit
    if (mesh.userData.shell && mesh.userData.maxHp) {
      const frac = hpLeft / mesh.userData.maxHp; // 1.0 → 0.0 as hits accumulate
      const shell = mesh.userData.shell;
      shell.material.opacity = 0.12 + frac * 0.26;        // 0.38 → 0.12
      shell.scale.setScalar(1.0 + (1.0 - frac) * 0.18);  // swells slightly as it breaks
    }

    return {
      type: 'damaged',
      hpLeft,
      feedbackStrength: THREE.MathUtils.clamp(pressure, 0.65, 2.2),
    };
  }

  _kickResistantPiece(mesh, incomingDirection, impactPoint, pressure) {
    const reaction = mesh.userData.resistReaction;
    if (!reaction) return;

    const normal = mesh.userData.normal || this.normal;
    const tangent = this._reactionTangent;
    if (incomingDirection) tangent.copy(incomingDirection);
    else tangent.set(0, 0, 0);
    tangent.addScaledVector(normal, -tangent.dot(normal));

    // A near-head-on ray has no useful surface direction. Fall back to the
    // radial direction from the cursor so the piece still hinges away from it.
    if (tangent.lengthSq() < 0.0001 && impactPoint) {
      mesh.getWorldPosition(this._reactionWorldPos);
      tangent.copy(this._reactionWorldPos).sub(impactPoint);
      tangent.addScaledVector(normal, -tangent.dot(normal));
    }
    if (tangent.lengthSq() < 0.0001) tangent.set(1, 0, 0);
    tangent.normalize();

    this._reactionAxis.crossVectors(normal, tangent);
    if (this._reactionAxis.lengthSq() < 0.0001) this._reactionAxis.set(0, 1, 0);
    else this._reactionAxis.normalize();

    if (reaction.active) {
      reaction.axis.lerp(this._reactionAxis, 0.65).normalize();
      reaction.tangent.lerp(tangent, 0.65).normalize();
    } else {
      reaction.axis.copy(this._reactionAxis);
      reaction.tangent.copy(tangent);
    }

    const p = THREE.MathUtils.clamp(pressure, 0.65, 2.2);
    const tiltKick = 0.065 + p * 0.035;
    const flutterKick = 0.014 + p * 0.007;
    reaction.targetTilt = Math.min(
      0.19,
      Math.max(reaction.targetTilt, reaction.currentTilt * 0.65) + tiltKick
    );
    reaction.flutterAmplitude = Math.min(
      0.05,
      reaction.flutterAmplitude * 0.7 + flutterKick
    );
    reaction.liftAmplitude = Math.max(reaction.liftAmplitude, 0.012 + p * 0.006);
    reaction.elapsed = 0;
    reaction.phase = (reaction.phase + Math.PI * 0.37) % (Math.PI * 2);
    reaction.flash = 1;
    reaction.pressure = p;
    reaction.active = true;
    mesh.material.emissiveIntensity = 3.0;
  }

  _regionHasClearance(u, v, radius) {
    if (!this._region) return true;
    if (!regionContains(this._region, u, v)) return false;
    const probes = 12;
    for (let i = 0; i < probes; i++) {
      const angle = i / probes * Math.PI * 2;
      if (!regionContains(
        this._region,
        u + Math.cos(angle) * radius,
        v + Math.sin(angle) * radius,
      )) return false;
    }
    return true;
  }

  _findSpawnWithClearance(u, v, radius, attempts = 24) {
    if (this._regionHasClearance(u, v, radius)) return [u, v];
    if (!this._spawnSample) return null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const [candidateU, candidateV] = this._spawnSample(this._rng);
      if (this._regionHasClearance(candidateU, candidateV, radius)) {
        return [candidateU, candidateV];
      }
    }
    return null;
  }

  _spawnOne(u, v, chunkKey = null) {
    let sizeClass = pickSizeClass(this._wave, this._rng);
    let size = randomRange(this._rng, sizeClass.min, sizeClass.max);
    const roll = this._rng();
    const goldChance = this._debrisTuning?.goldChance
      ?? Math.min(0.08, 0.01 + this._wave * 0.007);
    const armorChance = this._debrisTuning?.armorChance
      ?? Math.min(0.25, this._wave * 0.04);
    const clusterChance = this._debrisTuning?.clusterChance
      ?? Math.min(0.12, this._wave * 0.015);

    let colorHex, isGold = false, isArmored = false, isCluster = false;
    let emissive = 0.14;
    let variantTex = 'plaster';

    // Specials stay one readable step warmer/cooler than the earth palette,
    // but inside the same muted register — no candy saturation.
    if (roll < goldChance) {
      isGold = true;
      colorHex = 0xd9b054;  // aged brass — still the "reward" glint
      emissive = 0.35;
    } else if (roll < goldChance + clusterChance) {
      isCluster = true;
      colorHex = 0xb07c42;  // dark ochre, reads special without going orange
      emissive = 0.16;
    } else if (roll < goldChance + clusterChance + armorChance) {
      isArmored = true;
      colorHex = 0x8a9ba0;  // desaturated steel, distinct from earthy normals
      emissive = 0.1;
    } else {
      const palette = this._chunkColors ?? DIRT_VARIANTS;
      const variant = normalizeVariant(palette[Math.floor(this._rng() * palette.length)]);
      colorHex = variant.color;
      variantTex = variant.tex;
    }

    const geometryKind = pickGeometryKind(this._rng);
    const shellGeometryKind = isArmored ? pickGeometryKind(this._rng) : null;
    const footprintFactor = Math.max(
      GEOMETRY_RADIUS_FACTORS[geometryKind],
      isArmored ? GEOMETRY_RADIUS_FACTORS[shellGeometryKind] * 1.18 : 0,
    );
    let fitted = this._findSpawnWithClearance(u, v, size * footprintFactor);

    // Narrow late-game corridors cannot honestly hold the largest chunks.
    // Fall through the authored size classes until the actual geometry (and
    // armor shell, when present) fits wholly inside the canonical mask.
    if (!fitted && sizeClass === SIZE_CLASSES[2]) {
      sizeClass = SIZE_CLASSES[1];
      size = randomRange(this._rng, sizeClass.min, sizeClass.max);
      fitted = this._findSpawnWithClearance(u, v, size * footprintFactor);
    }
    if (!fitted) {
      sizeClass = SIZE_CLASSES[0];
      size = randomRange(this._rng, sizeClass.min, sizeClass.max);
      fitted = this._findSpawnWithClearance(u, v, size * footprintFactor, 40);
    }
    if (!fitted) {
      size = 0.18;
      fitted = this._findSpawnWithClearance(u, v, size * footprintFactor, 80);
    }
    if (fitted) [u, v] = fitted;
    else size = 0.08;

    const hitsRequired = isArmored
      ? (sizeClass === SIZE_CLASSES[2] ? 3 : 2) + (this._debrisTuning?.armorHpBonus || 0)
      : 1;

    // Texture: armored → rusty metal, gold → none (clean glint), others →
    // their variant's map (moss for organic greens, plaster for mineral tones)
    const texMap = isArmored ? rustyTex : (isGold ? null : VARIANT_TEXTURES[variantTex]);

    const mesh = new THREE.Mesh(makeGeometry(size, geometryKind), _makeMaterial(colorHex, emissive, texMap));
    mesh.rotation.set(this._rng() * Math.PI, this._rng() * Math.PI, this._rng() * Math.PI);

    const pos = new THREE.Vector3(u, v, 0);
    pos.applyQuaternion(this.surface.quaternion);
    pos.add(this.surface.position);
    pos.addScaledVector(this.normal, size * 0.5);
    mesh.position.copy(pos);

    const basePoints = isGold ? sizeClass.points * 5 : sizeClass.points;

    // Set userData first so nothing overwrites it below
    mesh.userData = {
      points: basePoints,
      sizeClass: sizeClass.name,
      normal: this.normal.clone(),
      isDirt: true,
      color: colorHex,
      isGold,
      isArmored,
      isCluster,
      chunkKey,
      baseEmissive: emissive,
    };

    // Armored extras — set AFTER userData so the assignments aren't overwritten
    if (isArmored) {
      const shell = new THREE.Mesh(
        makeGeometry(size * 1.18, shellGeometryKind),
        new THREE.MeshStandardMaterial({ color: 0xaabbcc, wireframe: true, transparent: true, opacity: 0.38 })
      );
      mesh.add(shell);
      mesh.userData.shell = shell;
      mesh.userData.maxHp = hitsRequired;
      mesh.userData.resistReaction = {
        active: false,
        restPosition: mesh.position.clone(),
        restQuaternion: mesh.quaternion.clone(),
        axis: new THREE.Vector3(1, 0, 0),
        tangent: new THREE.Vector3(1, 0, 0),
        currentTilt: 0,
        targetTilt: 0,
        flutterAmplitude: 0,
        liftAmplitude: 0,
        elapsed: 0,
        phase: this._rng() * Math.PI * 2,
        flash: 0,
        pressure: 1,
      };
    }

    // Clusters use the same hit-point path so their one-hit split result is
    // reachable instead of being mistaken for an ordinary untracked piece.
    if (hitsRequired > 1 || isCluster) this._hitPoints.set(mesh, hitsRequired);

    this._group.add(mesh);
    this._objects.push(mesh);

    if (chunkKey !== null) {
      if (!this._chunkMeshes.has(chunkKey)) this._chunkMeshes.set(chunkKey, []);
      this._chunkMeshes.get(chunkKey).push(mesh);
    }

    return mesh;
  }

  _spawnSmallAt(worldPos, chunkKey = null) {
    let size = randomRange(this._rng, 0.28, 0.5);
    const smallPalette = this._chunkColors ?? DIRT_VARIANTS;
    const variant = normalizeVariant(smallPalette[Math.floor(this._rng() * smallPalette.length)]);
    const colorHex = variant.color;
    const geometryKind = pickGeometryKind(this._rng);
    const footprintFactor = GEOMETRY_RADIUS_FACTORS[geometryKind];

    // Convert the panned world position back to the surface's persistent local
    // coordinates, then keep every split child inside the clearable region.
    const logicalWorldPos = worldPos.clone().sub(this._group.position);
    const splitOrigin = this.surface.worldToLocal(logicalWorldPos);
    let u = splitOrigin.x;
    let v = splitOrigin.y;
    let foundInside = this._regionHasClearance(u, v, size * footprintFactor);
    for (let attempt = 0; attempt < 12; attempt++) {
      const candidateU = splitOrigin.x + (this._rng() - 0.5) * 1.2;
      const candidateV = splitOrigin.y + (this._rng() - 0.5) * 0.8;
      if (!this._regionHasClearance(candidateU, candidateV, size * footprintFactor)) continue;
      u = candidateU;
      v = candidateV;
      foundInside = true;
      break;
    }
    if (!foundInside && this._region && regionContains(this._region, splitOrigin.x, splitOrigin.y)) {
      // Preserve a split at a tight bend with a tiny fragment rather than
      // placing a normal-sized child across the authored boundary.
      size = 0.18;
      u = splitOrigin.x;
      v = splitOrigin.y;
      foundInside = true;
    }
    if (!foundInside) {
      return null;
    }

    const mesh = new THREE.Mesh(makeGeometry(size, geometryKind), _makeMaterial(colorHex, 0.14, VARIANT_TEXTURES[variant.tex]));
    mesh.rotation.set(this._rng() * Math.PI, this._rng() * Math.PI, this._rng() * Math.PI);

    const pos = new THREE.Vector3(u, v, 0);
    pos.applyQuaternion(this.surface.quaternion);
    pos.add(this.surface.position);
    pos.addScaledVector(this.normal, size * 0.5);
    mesh.position.copy(pos);

    mesh.userData = {
      points: 10,
      sizeClass: 'small',
      normal: this.normal.clone(),
      isDirt: true,
      color: colorHex,
      chunkKey,
    };

    this._group.add(mesh);
    this._objects.push(mesh);
    if (chunkKey !== null) {
      if (!this._chunkMeshes.has(chunkKey)) this._chunkMeshes.set(chunkKey, []);
      this._chunkMeshes.get(chunkKey).push(mesh);
    }
    return mesh;
  }

  revealChunks(panX, panY) {
    if (!this._streamChunks) return;
    const cx0 = Math.floor((panX - VIEW_HX) / CHUNK);
    const cx1 = Math.ceil( (panX + VIEW_HX) / CHUNK);
    const cy0 = Math.floor((panY - VIEW_HY) / CHUNK);
    const cy1 = Math.ceil( (panY + VIEW_HY) / CHUNK);

    // Seed new visible chunks
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = cx + ',' + cy;
        if (this._seeded.has(key)) continue;
        this._seeded.add(key);

        // Respect the level shape's boundary — don't stream extra dirt into
        // cells outside the current region (test the cell's center).
        if (this._region) {
          const cellCx = cx * CHUNK + CHUNK / 2;
          const cellCy = cy * CHUNK + CHUNK / 2;
          if (!regionContains(this._region, cellCx, cellCy)) continue;
        }

        const density = Math.min(4 + this._wave, 10);
        let spawned = 0;
        let attempts = 0;
        while (spawned < density && attempts < density * 4) {
          attempts++;
          const x = cx * CHUNK + randomRange(this._rng, 0.5, CHUNK - 0.5);
          const y = cy * CHUNK + randomRange(this._rng, 0.5, CHUNK - 0.5);
          if (this._region && !regionContains(this._region, x, y)) continue;
          this._spawnOne(x, y, key);
          spawned++;
        }
      }
    }

    // Cull chunks that are more than 2 chunk-lengths outside the view
    const cullX0 = cx0 - 2, cullX1 = cx1 + 2;
    const cullY0 = cy0 - 2, cullY1 = cy1 + 2;

    for (const key of [...this._seeded]) {
      const [cxs, cys] = key.split(',').map(Number);
      if (cxs >= cullX0 && cxs <= cullX1 && cys >= cullY0 && cys <= cullY1) continue;

      const meshes = this._chunkMeshes.get(key);
      if (meshes) {
        for (const m of meshes) {
          const idx = this._objects.indexOf(m);
          if (idx !== -1) this._objects.splice(idx, 1);
          this._hitPoints.delete(m);
          this._group.remove(m);
          disposeMeshTree(m);
        }
        this._chunkMeshes.delete(key);
      }
      this._seeded.delete(key);
    }
  }

  resetChunks() { this._seeded.clear(); this._chunkMeshes.clear(); }

  setOffset(panX, panY) {
    this._group.position.set(-panX, -panY * COS35, panY * SIN35);
  }

  get objects() { return this._objects; }

  hitPointsFor(mesh) {
    return this._hitPoints.get(mesh) ?? (this._objects.includes(mesh) ? 1 : 0);
  }

  remove(mesh) {
    const i = this._objects.indexOf(mesh);
    if (i !== -1) this._objects.splice(i, 1);
    this._hitPoints.delete(mesh);
    // Clean up chunk tracking
    const key = mesh.userData.chunkKey;
    if (key && this._chunkMeshes.has(key)) {
      const arr = this._chunkMeshes.get(key);
      const j = arr.indexOf(mesh);
      if (j !== -1) arr.splice(j, 1);
      if (arr.length === 0) this._chunkMeshes.delete(key);
    }
  }

  update(delta) {
    for (const m of this._objects) {
      const reaction = m.userData.resistReaction;
      if (!reaction?.active) continue;

      reaction.elapsed += delta;
      const follow = 1 - Math.exp(-RESIST_TILT_RESPONSE * delta);
      reaction.currentTilt += (reaction.targetTilt - reaction.currentTilt) * follow;
      reaction.targetTilt *= Math.exp(-RESIST_TILT_DECAY * delta);
      reaction.flutterAmplitude *= Math.exp(-RESIST_FLUTTER_DECAY * delta);
      reaction.liftAmplitude *= Math.exp(-RESIST_LIFT_DECAY * delta);
      reaction.flash *= Math.exp(-RESIST_FLASH_DECAY * delta);

      // Flutter attacks over the first few frames so it never overpowers the
      // downstream lean, then dies faster than the slow stubborn rotation.
      const flutterAttack = Math.min(1, reaction.elapsed * 10);
      const flutterWave = Math.sin(
        reaction.elapsed * RESIST_FLUTTER_SPEED + reaction.phase
      );
      const flutterAngle = flutterWave * reaction.flutterAmplitude * flutterAttack;
      const totalTilt = reaction.currentTilt + flutterAngle;

      this._reactionQuaternion.setFromAxisAngle(reaction.axis, totalTilt);
      m.quaternion.copy(reaction.restQuaternion).premultiply(this._reactionQuaternion);

      const lift = Math.abs(flutterWave) * reaction.liftAmplitude * flutterAttack;
      m.position.copy(reaction.restPosition)
        .addScaledVector(m.userData.normal || this.normal, lift)
        .addScaledVector(reaction.tangent, flutterWave * reaction.liftAmplitude * 0.18 * flutterAttack);

      const baseEmissive = m.userData.baseEmissive ?? 0.18;
      m.material.emissiveIntensity = THREE.MathUtils.lerp(baseEmissive, 3.0, reaction.flash);

      const settled = reaction.currentTilt < 0.004
        && reaction.targetTilt < 0.002
        && reaction.flutterAmplitude < 0.001
        && reaction.liftAmplitude < 0.001
        && reaction.flash < 0.01;
      if (reaction.elapsed > 1.1 && settled) {
        reaction.active = false;
        reaction.currentTilt = 0;
        reaction.targetTilt = 0;
        reaction.flutterAmplitude = 0;
        reaction.liftAmplitude = 0;
        reaction.flash = 0;
        m.position.copy(reaction.restPosition);
        m.quaternion.copy(reaction.restQuaternion);
        m.material.emissiveIntensity = baseEmissive;
      }
    }
  }
}
