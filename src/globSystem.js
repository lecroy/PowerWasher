// Tar globs: the debris system's successor for mesh subjects. Discrete bonus
// targets stuck to the oiled subject — same scoring economy and hit mechanics
// as the old DirtSystem (gold/armored/cluster variants, hit points, splits,
// the armored spring reaction), with placement moving from a 2D region raster
// to area-weighted sampling of the subject's surface.
//
// Retheme: normal = Tar Glob, gold = Amber Glob (keepsake glint), armored =
// Hardened Crust (needs Power Nozzle damage), cluster = Oil Pocket (bursts
// into 4 droplet globs).
//
// Globs are parented to the subject's body mesh, so they ride the turntable
// and inherit the loader's world scale — all sizes here are authored in
// METERS like the subject spec. The armored reaction animates in body-local
// space for the same reason. effects.blast() captures world transforms before
// reparenting, so launches work unchanged.
import * as THREE from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { createSeededRng } from './levels.js';

const SIZE_CLASSES = [
  { name: 'small',  min: 0.034, max: 0.052, points: 10, weight: 0.45 },
  { name: 'medium', min: 0.058, max: 0.082, points: 25, weight: 0.35 },
  { name: 'large',  min: 0.088, max: 0.118, points: 50, weight: 0.20 },
];

// Candidate surface points sampled per subject; spawns draw from this pool
// with min-distance rejection, and splits grab the nearest unused points.
const CANDIDATE_POOL = 240;
const MIN_SPACING = 0.11; // meters between glob centers

// Armored spring — identical feel constants to the old DirtSystem so the
// stubborn-piece feedback carries over intact.
const RESIST_TILT_RESPONSE = 12.0;
const RESIST_TILT_DECAY = 3.2;
const RESIST_FLUTTER_SPEED = 24.0;
const RESIST_FLUTTER_DECAY = 5.0;
const RESIST_LIFT_DECAY = 4.2;
const RESIST_FLASH_DECAY = 22.0;

function randomRange(rng, min, max) {
  return min + (max - min) * rng();
}

function pickSizeClass(rng) {
  const r = rng();
  if (r < SIZE_CLASSES[0].weight) return SIZE_CLASSES[0];
  if (r < SIZE_CLASSES[0].weight + SIZE_CLASSES[1].weight) return SIZE_CLASSES[1];
  return SIZE_CLASSES[2];
}

// Blobby low-poly tar lump: dodecahedron with radial vertex jitter.
function makeGlobGeometry(size, rng) {
  const geometry = new THREE.DodecahedronGeometry(size * 0.62, 0);
  const pos = geometry.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.multiplyScalar(1 + (rng() - 0.5) * 0.3);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

const VARIANT_STYLES = {
  tar:    { color: 0x17140f, emissive: 0x221c12, emissiveIntensity: 0.12, roughness: 0.34 },
  amber:  { color: 0xd9a23c, emissive: 0xb87e1e, emissiveIntensity: 0.5,  roughness: 0.28 },
  crust:  { color: 0x4a453c, emissive: 0x2c2822, emissiveIntensity: 0.08, roughness: 0.95 },
  pocket: { color: 0x201a12, emissive: 0x352a16, emissiveIntensity: 0.16, roughness: 0.12 },
};

function makeGlobMaterial(variant) {
  const style = VARIANT_STYLES[variant];
  return new THREE.MeshStandardMaterial({
    color: style.color,
    emissive: style.emissive,
    emissiveIntensity: style.emissiveIntensity,
    roughness: style.roughness,
    metalness: 0.05,
    transparent: true,
    opacity: 1,
  });
}

function disposeMeshTree(root) {
  root.traverse((child) => {
    child.geometry?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material?.dispose();
  });
}

export class GlobSystem {
  constructor() {
    this._objects = [];
    this._hitPoints = new Map();
    this._body = null;       // the subject's paintable mesh (glob parent)
    this._candidates = [];   // [{ position, normal, used }] in body-local meters
    this._tuning = null;
    this._rng = createSeededRng(1);

    this._scratchWorldPos = new THREE.Vector3();
    this._scratchQuat = new THREE.Quaternion();
    this._scratchLocalDir = new THREE.Vector3();
    this._scratchLocalPoint = new THREE.Vector3();
    this._reactionTangent = new THREE.Vector3();
    this._reactionAxis = new THREE.Vector3();
    this._reactionQuaternion = new THREE.Quaternion();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  // subjectBody: the 'body' mesh; entry: the manifest subject entry.
  setSubject(subjectBody, entry) {
    this.clear();
    this._body = subjectBody;
    this._tuning = entry.globTuning ?? {};

    const sampler = new MeshSurfaceSampler(subjectBody).build();
    const seed = (entry.globTuning?.seed ?? 1) * 2654435761 % 0x7fffffff;
    const sampleRng = createSeededRng(seed || 1);
    // MeshSurfaceSampler uses Math.random unless given a custom function.
    sampler.randomFunction = sampleRng;

    const minY = this._tuning.minY ?? -Infinity;
    const position = new THREE.Vector3();
    const normal = new THREE.Vector3();
    this._candidates = [];
    let attempts = 0;
    while (this._candidates.length < CANDIDATE_POOL && attempts < CANDIDATE_POOL * 6) {
      attempts++;
      sampler.sample(position, normal);
      if (position.y < minY) continue;
      this._candidates.push({
        position: position.clone(),
        normal: normal.clone().normalize(),
        used: false,
      });
    }
  }

  clear() {
    for (const mesh of this._objects) {
      mesh.removeFromParent();
      disposeMeshTree(mesh);
    }
    this._objects.length = 0;
    this._hitPoints.clear();
    for (const c of this._candidates) c.used = false;
  }

  // Deterministic layout per patient visit: same wave → same tar.
  spawn(wave) {
    this.clear();
    if (!this._body || this._candidates.length === 0) return 0;
    this._rng = createSeededRng((this._tuning.seed ?? 1) + wave * 7919);

    const target = this._tuning.targetPieces ?? 8;
    let placed = 0;
    let attempts = 0;
    while (placed < target && attempts < target * 30) {
      attempts++;
      const candidate = this._candidates[Math.floor(this._rng() * this._candidates.length)];
      if (candidate.used || !this._hasSpacing(candidate.position, MIN_SPACING)) continue;
      candidate.used = true;
      this._spawnAt(candidate, pickSizeClass(this._rng));
      placed++;
    }
    return this._objects.length;
  }

  _hasSpacing(position, minDist) {
    for (const mesh of this._objects) {
      if (mesh.position.distanceTo(position) < minDist) return false;
    }
    return true;
  }

  _spawnAt(candidate, sizeClass, { forceVariant = null } = {}) {
    const rng = this._rng;
    let size = randomRange(rng, sizeClass.min, sizeClass.max);

    const roll = rng();
    const goldChance = this._tuning.goldChance ?? 0.1;
    const armorChance = this._tuning.armorChance ?? 0.2;
    const clusterChance = this._tuning.clusterChance ?? 0.12;

    let variant = 'tar';
    let isGold = false, isArmored = false, isCluster = false;
    if (forceVariant) {
      variant = forceVariant;
    } else if (roll < goldChance) {
      variant = 'amber';
      isGold = true;
    } else if (roll < goldChance + clusterChance) {
      variant = 'pocket';
      isCluster = true;
      size *= 1.3; // pockets read as swollen blisters
    } else if (roll < goldChance + clusterChance + armorChance) {
      variant = 'crust';
      isArmored = true;
    }

    const mesh = new THREE.Mesh(makeGlobGeometry(size, rng), makeGlobMaterial(variant));
    // Sit on the surface, embedded ~25% so the blob visibly clings.
    mesh.position.copy(candidate.position).addScaledVector(candidate.normal, size * 0.22);
    mesh.quaternion.setFromUnitVectors(this._up, candidate.normal);
    mesh.rotateOnAxis(this._up, rng() * Math.PI * 2);

    const hitsRequired = isArmored
      ? (sizeClass === SIZE_CLASSES[2] ? 3 : 2) + (this._tuning.armorHpBonus || 0)
      : 1;
    const basePoints = isGold ? sizeClass.points * 5 : sizeClass.points;

    mesh.userData = {
      points: basePoints,
      sizeClass: sizeClass.name,
      isGlob: true,
      isGold,
      isArmored,
      isCluster,
      localNormal: candidate.normal.clone(),
      // World-space normal for effects.blast; refreshed via refreshWorldNormal()
      // right before launch because the subject rotates under the player.
      normal: candidate.normal.clone(),
      baseEmissive: VARIANT_STYLES[variant].emissiveIntensity,
      sizeMeters: size,
    };

    if (isArmored) {
      const shell = new THREE.Mesh(
        makeGlobGeometry(size * 1.22, rng),
        new THREE.MeshStandardMaterial({
          color: 0x6b665c,
          wireframe: true,
          transparent: true,
          opacity: 0.34,
        }),
      );
      shell.userData.globParent = mesh;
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
        phase: rng() * Math.PI * 2,
        flash: 0,
        pressure: 1,
      };
    }

    if (hitsRequired > 1 || isCluster) this._hitPoints.set(mesh, hitsRequired);

    this._body.add(mesh);
    this._objects.push(mesh);
    return mesh;
  }

  // Same contract as DirtSystem.hit(): {type: 'destroyed'|'damaged'|'split', ...}.
  // incomingDirection/impactPoint arrive in WORLD space and are converted to
  // body-local for the spring reaction.
  hit(mesh, options = {}) {
    const {
      forceDestroy = false,
      incomingDirection = null,
      impactPoint = null,
      pressure = 1,
      armorDamage = 1,
    } = options;

    if (!this._hitPoints.has(mesh)) return { type: 'destroyed' };

    const hp = this._hitPoints.get(mesh);
    const damage = Math.max(1, Math.floor(armorDamage));
    if (forceDestroy || hp <= damage) {
      this._hitPoints.delete(mesh);
      if (mesh.userData.isCluster) {
        // Oil pocket bursts into 4 droplet globs on nearby unused points.
        const children = [];
        const near = this._nearestUnusedCandidates(mesh.position, 4);
        for (const candidate of near) {
          candidate.used = true;
          children.push(this._spawnAt(candidate, SIZE_CLASSES[0], { forceVariant: 'tar' }));
        }
        return { type: 'split', children };
      }
      return { type: 'destroyed' };
    }

    const hpLeft = hp - damage;
    this._hitPoints.set(mesh, hpLeft);

    if (incomingDirection) {
      this._body.getWorldQuaternion(this._scratchQuat).invert();
      this._scratchLocalDir.copy(incomingDirection).applyQuaternion(this._scratchQuat);
    }
    const localImpact = impactPoint
      ? this._body.worldToLocal(this._scratchLocalPoint.copy(impactPoint))
      : null;
    this._kickResistantPiece(
      mesh,
      incomingDirection ? this._scratchLocalDir : null,
      localImpact,
      pressure,
    );

    if (mesh.userData.shell && mesh.userData.maxHp) {
      const frac = hpLeft / mesh.userData.maxHp;
      const shell = mesh.userData.shell;
      shell.material.opacity = 0.12 + frac * 0.26;
      shell.scale.setScalar(1.0 + (1.0 - frac) * 0.18);
    }

    return {
      type: 'damaged',
      hpLeft,
      feedbackStrength: THREE.MathUtils.clamp(pressure, 0.65, 2.2),
    };
  }

  _nearestUnusedCandidates(position, count) {
    return this._candidates
      .filter((c) => !c.used)
      .sort((a, b) => a.position.distanceToSquared(position) - b.position.distanceToSquared(position))
      .slice(0, count);
  }

  // Everything below runs in body-local space; the whole assembly rides the
  // turntable, so local dynamics stay glued to the subject.
  _kickResistantPiece(mesh, localDirection, localImpact, pressure) {
    const reaction = mesh.userData.resistReaction;
    if (!reaction) return;

    const normal = mesh.userData.localNormal;
    const tangent = this._reactionTangent;
    if (localDirection) tangent.copy(localDirection);
    else tangent.set(0, 0, 0);
    tangent.addScaledVector(normal, -tangent.dot(normal));

    if (tangent.lengthSq() < 0.0001 && localImpact) {
      tangent.copy(mesh.position).sub(localImpact);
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
      Math.max(reaction.targetTilt, reaction.currentTilt * 0.65) + tiltKick,
    );
    reaction.flutterAmplitude = Math.min(0.05, reaction.flutterAmplitude * 0.7 + flutterKick);
    reaction.liftAmplitude = Math.max(reaction.liftAmplitude, 0.003 + p * 0.0015);
    reaction.elapsed = 0;
    reaction.phase = (reaction.phase + Math.PI * 0.37) % (Math.PI * 2);
    reaction.flash = 1;
    reaction.pressure = p;
    reaction.active = true;
    mesh.material.emissiveIntensity = 3.0;
  }

  // Collect globs within the brush footprint of the aim point, facing the
  // stream (no cleaning tar through the subject).
  collectHits(worldPoint, brushRadiusWorld, incomingDirection) {
    if (!this._body) return [];
    const hits = [];
    const bodyScale = this._body.getWorldScale(this._scratchLocalPoint).x;
    for (const mesh of this._objects) {
      mesh.getWorldPosition(this._scratchWorldPos);
      const globRadiusWorld = mesh.userData.sizeMeters * bodyScale * 0.6;
      if (this._scratchWorldPos.distanceTo(worldPoint) > brushRadiusWorld * 1.4 + globRadiusWorld) continue;
      if (incomingDirection) {
        const worldNormal = this.refreshWorldNormal(mesh);
        if (worldNormal.dot(incomingDirection) > -0.1) continue; // back-face guard
      }
      hits.push(mesh);
    }
    return hits;
  }

  // Update userData.normal to the current world-space surface normal (the
  // subject rotates); returns it for convenience. Call before effects.blast().
  refreshWorldNormal(mesh) {
    this._body.getWorldQuaternion(this._scratchQuat);
    mesh.userData.normal.copy(mesh.userData.localNormal).applyQuaternion(this._scratchQuat);
    return mesh.userData.normal;
  }

  get objects() { return this._objects; }

  hitPointsFor(mesh) {
    return this._hitPoints.get(mesh) ?? (this._objects.includes(mesh) ? 1 : 0);
  }

  remove(mesh) {
    const i = this._objects.indexOf(mesh);
    if (i !== -1) this._objects.splice(i, 1);
    this._hitPoints.delete(mesh);
    // effects.blast() reparents the mesh to the scene and owns it from here.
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

      const flutterAttack = Math.min(1, reaction.elapsed * 10);
      const flutterWave = Math.sin(reaction.elapsed * RESIST_FLUTTER_SPEED + reaction.phase);
      const flutterAngle = flutterWave * reaction.flutterAmplitude * flutterAttack;
      const totalTilt = reaction.currentTilt + flutterAngle;

      this._reactionQuaternion.setFromAxisAngle(reaction.axis, totalTilt);
      m.quaternion.copy(reaction.restQuaternion).premultiply(this._reactionQuaternion);

      const lift = Math.abs(flutterWave) * reaction.liftAmplitude * flutterAttack;
      m.position.copy(reaction.restPosition)
        .addScaledVector(m.userData.localNormal, lift)
        .addScaledVector(reaction.tangent, flutterWave * reaction.liftAmplitude * 0.18 * flutterAttack);

      const baseEmissive = m.userData.baseEmissive ?? 0.12;
      m.material.emissiveIntensity = THREE.MathUtils.lerp(baseEmissive, 3.0, reaction.flash);

      const settled = reaction.currentTilt < 0.004
        && reaction.targetTilt < 0.002
        && reaction.flutterAmplitude < 0.001
        && reaction.liftAmplitude < 0.0004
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
