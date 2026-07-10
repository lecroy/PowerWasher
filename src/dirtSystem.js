import * as THREE from 'three';
import plasterUrl from '../assets/textures/rough_plaster_brick_04_diff_4k.jpg?url';
import rustyUrl   from '../assets/textures/rusty_metal_02_diff_4k.jpg?url';
import { regionContains } from './levels.js';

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

const COLORS = [
  0xc26a3a,  // bright brick red
  0x7cbd4a,  // bright grass green
  0xe0ac4a,  // sandy gold
  0x5ba832,  // vivid forest green
  0xd67a44,  // terra cotta
  0x9aab4e,  // olive green
  0xe89a4a,  // warm amber
  0x5cc23c,  // vivid grass
  0xc8a06e,  // tan grime
  0xa06838,  // medium brown
];

const SIZE_CLASSES = [
  { name: 'small',  min: 0.3, max: 0.6, points: 10,  weight: 0.45 },
  { name: 'medium', min: 0.7, max: 1.1, points: 25,  weight: 0.35 },
  { name: 'large',  min: 1.2, max: 1.8, points: 50,  weight: 0.20 }
];

const COS35 = Math.cos(0.35);
const SIN35 = Math.sin(0.35);
const VIEW_HX = 18;
const VIEW_HY = 12;
const CHUNK   = 10;

function pickSizeClass(wave) {
  // Later waves skew toward smalls (more sweeping needed)
  const smallWeight = Math.min(0.70, 0.45 + wave * 0.025);
  const r = Math.random();
  if (r < smallWeight) return SIZE_CLASSES[0];
  if (r < smallWeight + 0.25) return SIZE_CLASSES[1];
  return SIZE_CLASSES[2];
}

function makeGeometry(size) {
  switch (Math.floor(Math.random() * 4)) {
    case 0: return new THREE.BoxGeometry(size, size, size);
    case 1: return new THREE.SphereGeometry(size * 0.5, 12, 10);
    case 2: return new THREE.DodecahedronGeometry(size * 0.5, 0);
    case 3: return new THREE.OctahedronGeometry(size * 0.55, 0);
  }
}

// Single material factory
function _makeMaterial(colorHex, emissiveIntensity = 0.45, texMap = null) {
  return new THREE.MeshStandardMaterial({
    color:  colorHex,
    map:    texMap,
    emissive: colorHex,
    emissiveIntensity,
    roughness: texMap ? 0.62 : 0.45,
    metalness: 0.05,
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
    this._chunkColors = null; // null = use default COLORS palette
    this._spawnSample = null; // null = use default full-field uniform spawn
    this._region = null; // null = no constraint (revealChunks can spawn anywhere)
    this._maxPieces = null; // null = keep the wave-indexed count as-is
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
    this._region = shape && shape.region && shape.region.type !== 'full' ? shape.region : null;
    this._maxPieces = shape && shape.maxPieces ? shape.maxPieces : null;
  }

  spawn() {
    for (const m of this._objects) {
      this._group.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    }
    this._objects.length = 0;
    this._hitPoints.clear();
    this._seeded.clear();
    this._chunkMeshes.clear();

    // More pieces each wave, up to 120
    const base = Math.min(120, 80 + (this._wave - 1) * 6);
    let count = base + Math.floor(Math.random() * 16);
    if (this._maxPieces) count = Math.min(count, this._maxPieces);
    for (let i = 0; i < count; i++) {
      const [u, v] = this._spawnSample
        ? this._spawnSample()
        : [THREE.MathUtils.randFloat(-40, 40), THREE.MathUtils.randFloat(-30, 30)];
      this._spawnOne(u, v);
    }
    return this._objects.length;
  }

  // Returns: 'destroyed' | 'damaged' | 'split' — for main.js to react
  // forceDestroy: Power Jet override — bypasses remaining armor HP entirely
  hit(mesh, forceDestroy = false) {
    if (!this._hitPoints.has(mesh)) return 'destroyed';

    const hp = this._hitPoints.get(mesh);
    if (forceDestroy || hp <= 1) {
      this._hitPoints.delete(mesh);

      if (mesh.userData.isCluster) {
        // Cluster bomb: split into 4 smalls at world position
        const worldPos = new THREE.Vector3();
        mesh.getWorldPosition(worldPos);
        const children = [];
        for (let i = 0; i < 4; i++) {
          const child = this._spawnSmallAt(worldPos);
          if (child) children.push(child);
        }
        return { type: 'split', children };
      }

      return { type: 'destroyed' };
    }

    const hpLeft = hp - 1;
    this._hitPoints.set(mesh, hpLeft);

    // Flash white then restore to this piece's own emissive level
    const baseEmissive = mesh.userData.baseEmissive ?? 0.18;
    mesh.material.emissiveIntensity = 3.0;
    setTimeout(() => {
      if (mesh.material) mesh.material.emissiveIntensity = baseEmissive;
    }, 80);

    // Angular spin impulse — armored pieces visibly roll more with each hit
    if (mesh.userData.angularVel) {
      mesh.userData.angularVel.x += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.y += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.z += (Math.random() - 0.5) *  8.0;
    }

    // Shell cracks: fade opacity and expand scale toward the final hit
    if (mesh.userData.shell && mesh.userData.maxHp) {
      const frac = hpLeft / mesh.userData.maxHp; // 1.0 → 0.0 as hits accumulate
      const shell = mesh.userData.shell;
      shell.material.opacity = 0.12 + frac * 0.26;        // 0.38 → 0.12
      shell.scale.setScalar(1.0 + (1.0 - frac) * 0.18);  // swells slightly as it breaks
    }

    // Small knockback so it visibly reacts to the impact
    const wiggle = mesh.userData.normal.clone()
      .multiplyScalar(0.18)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.15, 0.08, 0));
    mesh.position.add(wiggle);
    setTimeout(() => { if (mesh.position) mesh.position.sub(wiggle); }, 55);

    return { type: 'damaged', hpLeft };
  }

  _spawnOne(u, v, chunkKey = null) {
    const sizeClass = pickSizeClass(this._wave);
    const size = THREE.MathUtils.randFloat(sizeClass.min, sizeClass.max);

    const roll = Math.random();
    // Gold chance rises with wave (caps at 8%)
    const goldChance = Math.min(0.08, 0.01 + this._wave * 0.007);
    // Armored chance rises with wave (caps at 25%)
    const armorChance = Math.min(0.25, this._wave * 0.04);
    // Cluster chance rises with wave (caps at 12%)
    const clusterChance = Math.min(0.12, this._wave * 0.015);

    let colorHex, isGold = false, isArmored = false, isCluster = false;
    let emissive = 0.28;
    let hitsRequired = 1;

    if (roll < goldChance) {
      isGold = true;
      colorHex = 0xe8b830;  // saturated gold — pops against midtone surface
      emissive = 0.65;
    } else if (roll < goldChance + clusterChance) {
      isCluster = true;
      colorHex = 0xd8722e;  // saturated rust-orange
      emissive = 0.25;
    } else if (roll < goldChance + clusterChance + armorChance) {
      isArmored = true;
      colorHex = 0x7ea0a8;  // blue-gray steel, distinct from earthy normals
      emissive = 0.12;
      hitsRequired = sizeClass === SIZE_CLASSES[2] ? 3 : 2;
    } else {
      const palette = this._chunkColors ?? COLORS;
      colorHex = palette[Math.floor(Math.random() * palette.length)];
    }

    // Texture: armored → rusty metal, gold → none (shiny clean), others → plaster
    const texMap = isArmored ? rustyTex : (isGold ? null : plasterTex);

    const mesh = new THREE.Mesh(makeGeometry(size), _makeMaterial(colorHex, emissive, texMap));
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);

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
        makeGeometry(size * 1.18),
        new THREE.MeshStandardMaterial({ color: 0xaabbcc, wireframe: true, transparent: true, opacity: 0.38 })
      );
      mesh.add(shell);
      mesh.userData.shell     = shell;
      mesh.userData.angularVel = new THREE.Vector3();
      mesh.userData.maxHp     = hitsRequired;
    }

    if (hitsRequired > 1) this._hitPoints.set(mesh, hitsRequired);

    this._group.add(mesh);
    this._objects.push(mesh);

    if (chunkKey !== null) {
      if (!this._chunkMeshes.has(chunkKey)) this._chunkMeshes.set(chunkKey, []);
      this._chunkMeshes.get(chunkKey).push(mesh);
    }

    return mesh;
  }

  _spawnSmallAt(worldPos) {
    const size = THREE.MathUtils.randFloat(0.3, 0.55);
    const smallPalette = this._chunkColors ?? COLORS;
    const colorHex = smallPalette[Math.floor(Math.random() * smallPalette.length)];
    const mesh = new THREE.Mesh(makeGeometry(size), _makeMaterial(colorHex, 0.22, plasterTex));
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);

    // Place near the split origin, offset slightly
    const offset = new THREE.Vector3(
      (Math.random() - 0.5) * 1.2,
      (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 0.6
    );
    mesh.position.copy(worldPos).add(offset);
    // Convert world pos back to group-local
    mesh.position.sub(this._group.position);

    mesh.userData = {
      points: 10,
      sizeClass: 'small',
      normal: this.normal.clone(),
      isDirt: true,
      color: colorHex,
    };

    this._group.add(mesh);
    this._objects.push(mesh);
    return mesh;
  }

  revealChunks(panX, panY) {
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
        for (let i = 0; i < density; i++) {
          this._spawnOne(
            cx * CHUNK + THREE.MathUtils.randFloat(0.5, CHUNK - 0.5),
            cy * CHUNK + THREE.MathUtils.randFloat(0.5, CHUNK - 0.5),
            key
          );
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
          m.geometry.dispose();
          m.material.dispose();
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
      const v = m.userData.angularVel;
      if (!v || v.lengthSq() < 0.0002) continue;
      m.rotation.x += v.x * delta;
      m.rotation.y += v.y * delta;
      m.rotation.z += v.z * delta;
      // Slower decay — spin lingers ~1s so hits visibly stack
      const decay = Math.exp(-2.5 * delta);
      v.multiplyScalar(decay);
    }
  }
}
