import * as THREE from 'three';

const HIT_INTERVAL = 0.09; // ~11 hits/sec

// Default (tier-0) hit area: oriented lens matching the nozzle sliver.
// Long axis = surface X = world (1,0,0); short axis = surface Y.
// Overridden per-tier via Spray.setTier() — see progression.js.
const DEFAULT_HIT_HALF_L = 0.85; // world units — half-length along horizontal axis
const DEFAULT_HIT_HALF_H = 0.12; // world units — half-height (narrow sliver)

const SURFACE_NORMAL = new THREE.Vector3(0, Math.sin(0.35), Math.cos(0.35));
// Surface local-Y in world space (surface X-rotation tilts this axis):
const SURFACE_TY = new THREE.Vector3(0, Math.cos(0.35), -Math.sin(0.35));
const SURFACE_PLANE = new THREE.Plane().setFromNormalAndCoplanarPoint(
  SURFACE_NORMAL,
  new THREE.Vector3(0, 0, 0)
);

// Nozzle lens: filled lens / eye shape — pointed at both ends along X.
// halfL = half-length, halfW = half-height at the widest point.
function makeLensGeo(halfL, halfW) {
  const shape = new THREE.Shape();
  shape.moveTo(-halfL, 0);
  shape.quadraticCurveTo(0,  halfW * 2,  halfL, 0);
  shape.quadraticCurveTo(0, -halfW * 2, -halfL, 0);
  return new THREE.ShapeGeometry(shape, 24);
}

export class Spray {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2(0, 0);
    this.active = false;
    this.cooldown = 0;
    this._planeHit = new THREE.Vector3();
    this.cursorPos = new THREE.Vector3(); // exposed for waterJet
    this.hasSurfaceHit = false;

    // Tiered hit-lens dimensions, defaulted to tier-0. Updated via setTier().
    this._hitHalfL = DEFAULT_HIT_HALF_L;
    this._hitHalfH = DEFAULT_HIT_HALF_H;
    this._tierScaleL = 1.0; // cursor decal scale factor from current tier
    this._tierScaleH = 1.0;
    this._cursorPulse = 1.0; // press/release pulse animation state

    // Outer lens — wide halo, low opacity
    const outerGeo = makeLensGeo(0.32, 0.042);
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0x2299ee,
      emissive: 0x2266cc,
      emissiveIntensity: 1.5,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.cursor = new THREE.Mesh(outerGeo, lensMat);
    this.cursor.renderOrder = 10;
    scene.add(this.cursor);

    // Inner lens — tighter, brighter core
    const innerGeo = makeLensGeo(0.18, 0.022);
    const innerMat = lensMat.clone();
    innerMat.emissive = new THREE.Color(0x3388ee);
    innerMat.emissiveIntensity = 2.2;
    innerMat.opacity = 0.85;
    this.innerRing = new THREE.Mesh(innerGeo, innerMat);
    this.innerRing.renderOrder = 11;
    scene.add(this.innerRing);
  }

  // tier: current NOZZLE_TIERS entry (see progression.js)
  setTier(tier) {
    this._hitHalfL = tier.hitHalfL;
    this._hitHalfH = tier.hitHalfH;
    // Cursor decal scale factor so the widened hit-lens reads on screen;
    // applied on top of the press/release pulse animation in update().
    this._tierScaleL = tier.hitHalfL / DEFAULT_HIT_HALF_L;
    this._tierScaleH = tier.hitHalfH / DEFAULT_HIT_HALF_H;
  }

  setMouse(x, y) {
    this.ndc.set(
      (x / window.innerWidth) * 2 - 1,
      -(y / window.innerHeight) * 2 + 1
    );
  }

  setActive(active) {
    this.active = active;
    if (!active) this.cooldown = 0;
  }

  update(delta, dirtSystem) {
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hitPlane = this.raycaster.ray.intersectPlane(SURFACE_PLANE, this._planeHit);
    this.hasSurfaceHit = !!hitPlane;
    if (hitPlane) {
      const surfacePos = this._planeHit.clone().addScaledVector(SURFACE_NORMAL, 0.06);
      this.cursor.position.copy(surfacePos);
      this.cursor.rotation.x = -0.35;
      this.innerRing.position.copy(surfacePos);
      this.innerRing.rotation.x = -0.35;
      this.cursor.visible = true;
      this.innerRing.visible = true;
      this.cursorPos.copy(this._planeHit);
    } else {
      this.cursor.visible = false;
      this.innerRing.visible = false;
    }

    if (this.active) {
      // Snap scale on press, ease to steady
      const target = 1.15;
      this._cursorPulse += (target - this._cursorPulse) * 0.25;
      this.cursor.material.opacity = 0.85;
      this.cursor.material.emissiveIntensity = 1.8;
      this.innerRing.material.opacity = 1.0;
      this.innerRing.material.emissiveIntensity = 2.4;
    } else {
      this._cursorPulse = 1.0;
      this.cursor.material.opacity = 0.40;
      this.cursor.material.emissiveIntensity = 0.8;
      this.innerRing.material.opacity = 0.55;
      this.innerRing.material.emissiveIntensity = 1.2;
    }
    // Tier scale (nozzle width) composes with the press/release pulse.
    this.cursor.scale.set(this._cursorPulse * this._tierScaleL, this._cursorPulse * this._tierScaleH, 1);
    this.innerRing.scale.set(this._cursorPulse * this._tierScaleL, this._cursorPulse * this._tierScaleH, 1);

    this.cooldown = Math.max(0, this.cooldown - delta);
    if (!this.active || this.cooldown > 0) return [];

    // Area hit: collect all dirt whose centre falls within the lens shape.
    // Project world-space delta onto surface X and Y, then test the lens equation:
    //   |dY| ≤ hitHalfH × (1 − (dX / hitHalfL)²)
    const hits = [];
    if (!hitPlane) return hits;

    for (const obj of dirtSystem.objects) {
      const worldPos = new THREE.Vector3();
      obj.getWorldPosition(worldPos);
      const d = worldPos.clone().sub(this._planeHit);
      const dX = d.x;                 // surface X = world (1,0,0)
      const dY = d.dot(SURFACE_TY);   // surface Y = tilted axis
      const nx = dX / this._hitHalfL;
      if (Math.abs(nx) > 1.0) continue;
      if (Math.abs(dY) <= this._hitHalfH * (1.0 - nx * nx)) hits.push(obj);
    }

    if (hits.length === 0) return hits;
    this.cooldown = HIT_INTERVAL;
    return hits;
  }
}
