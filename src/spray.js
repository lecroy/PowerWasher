// Pointer → subject targeting. Raycasts the actual subject mesh (the old
// version intersected a hardcoded math plane) and reports the hit point, UV,
// face index, and world normal — everything the grime stamp, water jet, and
// impact effects need. The aim cursor is a circular brush decal that hugs the
// surface at the hit normal.
import * as THREE from 'three';
import { brushWorldRadius } from './subjectGrime.js';

const CURSOR_LIFT = 0.05; // world units off the surface, avoids z-fighting

export class Spray {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2(0, 0);
    this.active = false;
    this.cursorPos = new THREE.Vector3(); // exposed for waterJet targeting
    this.hasSurfaceHit = false;
    this.hitNormal = new THREE.Vector3(0, 0, 1);

    this._subject = null;
    this._brushRadius = brushWorldRadius(null);
    this._cursorPulse = 1.0;
    this._normalMatrix = new THREE.Matrix3();
    this._quat = new THREE.Quaternion();
    this._zAxis = new THREE.Vector3(0, 0, 1);

    // Brush cursor: outer ring at the brush radius + bright inner dot.
    const ringGeo = new THREE.RingGeometry(0.82, 1.0, 40);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x2299ee,
      emissive: 0x2266cc,
      emissiveIntensity: 1.5,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.cursor = new THREE.Mesh(ringGeo, ringMat);
    this.cursor.renderOrder = 10;
    scene.add(this.cursor);

    const dotGeo = new THREE.CircleGeometry(0.22, 24);
    const dotMat = ringMat.clone();
    dotMat.emissive = new THREE.Color(0x3388ee);
    dotMat.emissiveIntensity = 2.2;
    dotMat.opacity = 0.85;
    this.innerRing = new THREE.Mesh(dotGeo, dotMat);
    this.innerRing.renderOrder = 11;
    scene.add(this.innerRing);
  }

  // mesh: the subject's paintable "body" mesh.
  setSubject(mesh) {
    this._subject = mesh;
    this.hasSurfaceHit = false;
    this.cursor.visible = false;
    this.innerRing.visible = false;
  }

  // composed: composeTierShape() result — wider nozzles get a wider brush.
  setTier(composed) {
    this._brushRadius = brushWorldRadius(composed);
  }

  setMouse(x, y) {
    this.ndc.set(
      (x / window.innerWidth) * 2 - 1,
      -(y / window.innerHeight) * 2 + 1,
    );
  }

  setActive(active) {
    this.active = active;
  }

  get brushRadius() {
    return this._brushRadius;
  }

  // Returns the surface hit for this frame, or null. Recursive: tar globs are
  // children of the body, so the nearest hit may be a glob shielding the
  // surface beneath it (isBody: false — no painting through tar). Call after
  // all subject transforms have been applied and updateMatrixWorld() has run,
  // so the stamp lands exactly where the cursor shows.
  update(delta) {
    let hit = null;
    if (this._subject) {
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const intersections = this.raycaster.intersectObject(this._subject, true);
      const first = intersections[0];
      if (first && first.face) {
        // An armored crust's wireframe shell resolves to its glob.
        let object = first.object;
        if (object.userData.globParent) object = object.userData.globParent;
        this._normalMatrix.getNormalMatrix(first.object.matrixWorld);
        this.hitNormal.copy(first.face.normal).applyMatrix3(this._normalMatrix).normalize();
        // Split wings paint like the body they came from.
        const isBody = object === this._subject || object.userData.isWingOf === this._subject;
        hit = {
          object,
          isBody,
          point: first.point,
          uv: first.uv ?? null,
          // Sub-meshes carry a map back to the full-geometry triangle index
          // (the bake's frame of reference).
          faceIndex: object.userData.triMap
            ? object.userData.triMap[first.faceIndex]
            : first.faceIndex,
          normal: this.hitNormal,
        };
      }
    }

    this.hasSurfaceHit = !!hit;
    if (!hit) {
      // Keep a jet target on the aim ray even when the stream misses the
      // subject — water still has to shoot somewhere.
      this.raycaster.setFromCamera(this.ndc, this.camera);
      this.cursorPos.copy(this.raycaster.ray.origin)
        .addScaledVector(this.raycaster.ray.direction, 22);
    }
    if (hit) {
      this.cursorPos.copy(hit.point);
      this.cursor.position.copy(hit.point).addScaledVector(hit.normal, CURSOR_LIFT);
      this.innerRing.position.copy(this.cursor.position);
      this._quat.setFromUnitVectors(this._zAxis, hit.normal);
      this.cursor.quaternion.copy(this._quat);
      this.innerRing.quaternion.copy(this._quat);
      this.cursor.visible = true;
      this.innerRing.visible = true;
    } else {
      this.cursor.visible = false;
      this.innerRing.visible = false;
    }

    if (this.active) {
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
    // A compact reticle at the impact point — marking the aim, not the whole
    // brush footprint, which would swallow small patients.
    const scale = this._cursorPulse * this._brushRadius * 0.42;
    this.cursor.scale.setScalar(scale);
    this.innerRing.scale.setScalar(scale * 0.8);

    return hit;
  }
}
