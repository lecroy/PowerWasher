// First-person sprayer wand: the physical end of the pressure washer, held
// bottom-right in frame (PowerWash-style composition), aiming at the spray
// target with a little lag and weight, kicking while the trigger is down.
// The water jet's origin rides the wand tip so the stream flows from real
// hardware, and the tier accent tints with the equipped nozzle — the upgrade
// path made visible in the player's hands.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// Camera-space rest pose: the GRIP sits below the viewport's bottom edge so
// the lance extends INTO frame from off-screen (reference composition) —
// never floating in mid-air. Aim rotation pivots at the grip, keeping it
// hidden at every angle.
const REST_POSITION = new THREE.Vector3(0.68, -0.98, -1.1);
const WAND_LENGTH = 1.6; // world units, grip to nozzle tip
const AIM_LAG = 9;       // higher = snappier tracking

export class SprayerRig {
  constructor(camera) {
    this.camera = camera;
    this.group = new THREE.Group();
    this.group.name = 'sprayer-rig';
    this.group.position.copy(REST_POSITION);
    camera.add(this.group);

    this._loaded = false;
    this._tipLocal = new THREE.Vector3(0, 0, -WAND_LENGTH);
    this._materials = [];
    this._clock = 0;
    this._recoil = 0;
    this._aimQuat = new THREE.Quaternion();
    this._targetQuat = new THREE.Quaternion();
    this._scratch = new THREE.Vector3();
    this._forward = new THREE.Vector3(0, 0, -1);
  }

  // url: resolved ?url asset path. Generated models arrive with arbitrary
  // orientation — the longest bbox axis is the barrel; align it to -Z with
  // the tip forward, grip at the group origin.
  async load(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const wand = gltf.scene;

    const bounds = new THREE.Box3().setFromObject(wand);
    const size = bounds.getSize(new THREE.Vector3());
    const axes = ['x', 'y', 'z'];
    const longest = axes[[size.x, size.y, size.z].indexOf(Math.max(size.x, size.y, size.z))];

    const holder = new THREE.Group();
    holder.add(wand);
    // Rotate the barrel axis onto -Z. (Tip direction is ambiguous from bounds
    // alone; setYaw flips below handle per-asset polarity if needed.)
    if (longest === 'x') holder.rotation.y = Math.PI / 2;
    else if (longest === 'y') holder.rotation.x = -Math.PI / 2;

    // Scale to the target length and center: grip end at origin, tip at -Z.
    const scale = WAND_LENGTH / Math.max(size.x, size.y, size.z);
    holder.scale.setScalar(scale);
    holder.updateMatrixWorld(true);
    const scaled = new THREE.Box3().setFromObject(holder);
    const center = scaled.getCenter(new THREE.Vector3());
    holder.position.sub(center).add(new THREE.Vector3(0, 0, -WAND_LENGTH / 2));

    wand.traverse((obj) => {
      if (!obj.isMesh) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        if (material) this._materials.push(material);
      }
    });

    this.group.add(holder);
    this._holder = holder;
    this._loaded = true;
    return this;
  }

  // Flip the barrel 180° around Y if the generated model's tip points the
  // wrong way (bounds alone can't tell grip from nozzle — checked visually).
  flipBarrel() {
    if (this._holder) this._holder.rotation.y += Math.PI;
  }

  get loaded() {
    return this._loaded;
  }

  // World-space nozzle tip — the water jet's origin.
  nozzleWorld(out) {
    this.camera.updateMatrixWorld();
    this.group.updateWorldMatrix(true, false);
    return out.copy(this._tipLocal).applyMatrix4(this.group.matrixWorld);
  }

  // composed: composeTierShape() result — accents glow in the tier's color.
  setTier(composed) {
    const [r, g, b] = composed.jetColor ?? [0.02, 0.18, 0.75];
    for (const material of this._materials) {
      if (!material.emissive) continue;
      material.emissive.setRGB(r, g, b);
      // Subtle — an accent glow, not a full-body tint.
      material.emissiveIntensity = 0.07;
    }
  }

  update(rawDelta, { aimWorld = null, spraying = false } = {}) {
    if (!this._loaded) return;
    this._clock += rawDelta;

    // Aim: rotate toward the spray target in camera space, with lag so the
    // wand feels like it has mass.
    if (aimWorld) {
      this.camera.updateMatrixWorld();
      this._scratch.copy(aimWorld);
      this.camera.worldToLocal(this._scratch);
      this._scratch.sub(this.group.position).normalize();
      this._targetQuat.setFromUnitVectors(this._forward, this._scratch);
    }
    this._aimQuat.slerp(this._targetQuat, Math.min(1, rawDelta * AIM_LAG));
    this.group.quaternion.copy(this._aimQuat);

    // Recoil + trigger vibration while spraying; gentle idle bob otherwise.
    const recoilTarget = spraying ? 0.045 : 0;
    this._recoil += (recoilTarget - this._recoil) * Math.min(1, rawDelta * 12);
    const vibration = spraying ? Math.sin(this._clock * 70) * 0.006 : 0;
    const bob = Math.sin(this._clock * 1.7) * 0.006;
    this.group.position.set(
      REST_POSITION.x + vibration * 0.6,
      REST_POSITION.y + bob + vibration,
      REST_POSITION.z + this._recoil,
    );
  }
}
