import * as THREE from 'three';

const POPUP_LIFE = 1.2;
const DEFAULT_NORMAL = new THREE.Vector3(0, Math.sin(0.35), Math.cos(0.35));
const MIN_IMPACT_PRESSURE = 0.82;
const MAX_IMPACT_PRESSURE = 2.11;

const SIZE_RESPONSE = {
  small:  { mass: 1.12, spin: 14, ring: 0.9,  droplets: 12, shake: 0.025 },
  medium: { mass: 1.0,  spin: 11, ring: 1.15, droplets: 18, shake: 0.04 },
  large:  { mass: 0.82, spin: 8,  ring: 1.55, droplets: 26, shake: 0.065 },
};

function easeOutCubic(t) {
  return 1 - Math.pow(1 - THREE.MathUtils.clamp(t, 0, 1), 3);
}

function disposeMeshTree(root) {
  root.traverse((child) => {
    child.geometry?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material?.dispose();
  });
}

// Shockwave ring pool
const RING_POOL_SIZE = 12;
const ringGeo = new THREE.RingGeometry(0.1, 0.18, 24);

function makeRingMesh() {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xaaddff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(ringGeo, mat.clone());
  m.visible = false;
  return m;
}

// Shared droplet particle geometry (one quad per droplet)
const MAX_DROPLETS = 600;
const dropPositions = new Float32Array(MAX_DROPLETS * 3);
const dropAlphas    = new Float32Array(MAX_DROPLETS);
const dropGeo = new THREE.BufferGeometry();
dropGeo.setAttribute('position', new THREE.BufferAttribute(dropPositions, 3));
dropGeo.setAttribute('alpha', new THREE.BufferAttribute(dropAlphas, 1));

const dropMat = new THREE.ShaderMaterial({
  uniforms: {},
  vertexShader: `
    attribute float alpha;
    varying float vAlpha;
    void main() {
      vAlpha = alpha;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = max(2.0, 5.0 * (1.0 / -mv.z));
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: `
    varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      gl_FragColor = vec4(0.75, 0.92, 1.0, vAlpha * (1.0 - d * 0.6));
    }
  `,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
});

export class Effects {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.blasts = [];
    this.popups = [];

    // Shockwave ring pool
    this._rings = [];
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const r = makeRingMesh();
      scene.add(r);
      this._rings.push({ mesh: r, life: 0, active: false });
    }

    // Droplet particle system
    this._droplets = [];
    this._points = new THREE.Points(dropGeo, dropMat);
    this._points.renderOrder = 5;
    scene.add(this._points);
  }

  blast(mesh, points, multiplier = 1, feedback = {}) {
    const {
      pressure = 1,
      incomingDirection = null,
    } = feedback;

    // Detach from dirt group, re-parent to scene at world position
    const worldPos = new THREE.Vector3();
    const worldQuaternion = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();
    mesh.getWorldPosition(worldPos);
    mesh.getWorldQuaternion(worldQuaternion);
    mesh.getWorldScale(worldScale);
    mesh.removeFromParent();
    this.scene.add(mesh);
    mesh.position.copy(worldPos);
    mesh.quaternion.copy(worldQuaternion);
    mesh.scale.copy(worldScale);

    const n = mesh.userData.normal || DEFAULT_NORMAL;
    const sizeResponse = SIZE_RESPONSE[mesh.userData.sizeClass] || SIZE_RESPONSE.medium;
    const p = THREE.MathUtils.clamp(pressure, 0.65, 2.2);
    const force01 = THREE.MathUtils.clamp(
      (p - MIN_IMPACT_PRESSURE) / (MAX_IMPACT_PRESSURE - MIN_IMPACT_PRESSURE),
      0,
      1
    );

    // Reflect the incoming jet off the surface, then bias it outward so even
    // shallow camera angles produce an unmistakable fly-away silhouette.
    const launchDirection = new THREE.Vector3();
    if (incomingDirection?.lengthSq() > 0.0001) {
      launchDirection.copy(incomingDirection).normalize().reflect(n).normalize();
    } else {
      launchDirection.copy(n);
    }
    launchDirection.lerp(n, 0.35).normalize();

    const hingeAxis = new THREE.Vector3().crossVectors(n, incomingDirection || launchDirection);
    if (hingeAxis.lengthSq() < 0.0001) hingeAxis.set(1, 0, 0).cross(n);
    hingeAxis.normalize();

    const speed = THREE.MathUtils.randFloat(5.5, 7.0) * p * sizeResponse.mass;
    const jitterScale = Math.sqrt(p);
    const velocity = launchDirection.clone().multiplyScalar(speed)
      .addScaledVector(hingeAxis, THREE.MathUtils.randFloat(-0.7, 0.7) * jitterScale);
    velocity.y += THREE.MathUtils.randFloat(0.35, 0.9) * jitterScale;

    const spin = sizeResponse.spin * THREE.MathUtils.lerp(0.85, 1.35, force01);
    const angular = hingeAxis.clone().multiplyScalar(spin)
      .add(new THREE.Vector3(
        THREE.MathUtils.randFloatSpread(spin * 0.32),
        THREE.MathUtils.randFloatSpread(spin * 0.32),
        THREE.MathUtils.randFloatSpread(spin * 0.32)
      ));

    const maxLife = THREE.MathUtils.lerp(0.9, 0.66, force01);
    const popScale = 1.24 + force01 * 0.22;
    const baseScale = worldScale.clone();
    mesh.scale.copy(baseScale).multiplyScalar(1.04);

    const fadeMaterials = [];
    mesh.traverse((child) => {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        fadeMaterials.push({ material, baseOpacity: material.opacity ?? 1 });
        material.transparent = true;
        material.depthWrite = false;
      }
    });
    mesh.material.opacity = 1;
    mesh.material.emissiveIntensity = 2.0;

    this.blasts.push({
      mesh,
      velocity,
      launchVelocity: velocity.clone(),
      angular,
      age: 0,
      life: maxLife,
      maxLife,
      baseScale,
      popScale,
      pressure: p,
      initialSpeed: velocity.length(),
      baseEmissive: mesh.userData.baseEmissive ?? 0.18,
      fadeMaterials,
    });

    // Shockwave ring
    const ringScale = sizeResponse.ring * THREE.MathUtils.lerp(0.9, 1.25, force01);
    this._fireRing(worldPos, n, ringScale, force01);

    // Droplet burst
    const dropletCount = Math.min(
      40,
      Math.round(sizeResponse.droplets * THREE.MathUtils.lerp(0.9, 1.35, force01))
    );
    this._burstDroplets(
      worldPos,
      n,
      dropletCount,
      THREE.MathUtils.lerp(0.85, 1.5, force01)
    );

    // Score popup
    const v = worldPos.clone().project(this.camera);
    const sx = (v.x + 1) / 2 * window.innerWidth;
    const sy = -(v.y - 1) / 2 * window.innerHeight;

    const el = document.createElement('div');
    el.className = 'score-popup';
    if (multiplier >= 8) el.dataset.tier = '8';
    else if (multiplier >= 5) el.dataset.tier = '5';
    else if (multiplier >= 3) el.dataset.tier = '3';
    el.textContent = '+' + (points * multiplier);
    if (multiplier > 1) el.textContent += ' ×' + multiplier + '!';
    el.style.left = sx + 'px';
    el.style.top = sy + 'px';
    document.body.appendChild(el);
    this.popups.push({ el, life: POPUP_LIFE });

    return Math.min(
      0.1,
      sizeResponse.shake * THREE.MathUtils.lerp(0.85, 1.5, force01)
    );
  }

  _fireRing(pos, normal, scale, force01) {
    const slot = this._rings.find(r => !r.active);
    if (!slot) return;
    slot.mesh.position.copy(pos).addScaledVector(normal, 0.05);
    slot.mesh.rotation.x = -0.35;
    slot.startScale = 0.3 * scale;
    slot.mesh.scale.setScalar(slot.startScale);
    slot.mesh.material.opacity = 0.9;
    slot.mesh.visible = true;
    slot.maxLife = THREE.MathUtils.lerp(0.24, 0.18, force01);
    slot.life = slot.maxLife;
    slot.active = true;
    slot.maxScale = 2.4 * scale;
  }

  _burstDroplets(pos, normal, count, velocityScale) {
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3()
        .addScaledVector(normal, THREE.MathUtils.randFloat(1, 4) * velocityScale)
        .add(new THREE.Vector3(
          THREE.MathUtils.randFloat(-2.5, 2.5) * velocityScale,
          THREE.MathUtils.randFloat(0.5, 3) * velocityScale,
          THREE.MathUtils.randFloat(-1, 1) * velocityScale
        ));
      const life = THREE.MathUtils.randFloat(0.2, 0.45);
      this._droplets.push({
        pos: pos.clone(),
        vel,
        life,
        maxLife: life,
      });
    }
  }

  update(delta) {
    // Blasts
    for (let i = this.blasts.length - 1; i >= 0; i--) {
      const b = this.blasts[i];
      b.age += delta;
      b.life -= delta;

      // Three-beat pop: fast expansion, tiny settle, then a compact fly-away.
      let scaleFactor;
      if (b.age < 0.045) {
        scaleFactor = THREE.MathUtils.lerp(1, b.popScale, easeOutCubic(b.age / 0.045));
      } else if (b.age < 0.11) {
        scaleFactor = THREE.MathUtils.lerp(b.popScale, 0.92, easeOutCubic((b.age - 0.045) / 0.065));
      } else {
        const flightT = THREE.MathUtils.clamp((b.age - 0.11) / (b.maxLife - 0.11), 0, 1);
        scaleFactor = THREE.MathUtils.lerp(0.92, 0.25, Math.pow(flightT, 1.35));
      }
      b.mesh.scale.copy(b.baseScale).multiplyScalar(scaleFactor);

      b.velocity.y -= 9.8 * delta;
      b.mesh.position.addScaledVector(b.velocity, delta);
      b.mesh.rotation.x += b.angular.x * delta;
      b.mesh.rotation.y += b.angular.y * delta;
      b.mesh.rotation.z += b.angular.z * delta;

      const flightProgress = THREE.MathUtils.clamp(b.age / b.maxLife, 0, 1);
      const opacityFactor = flightProgress < 0.65
        ? 1
        : 1 - easeOutCubic((flightProgress - 0.65) / 0.35);
      for (const entry of b.fadeMaterials) {
        entry.material.opacity = entry.baseOpacity * opacityFactor;
      }
      const flash = 1 - easeOutCubic(b.age / 0.09);
      b.mesh.material.emissiveIntensity = THREE.MathUtils.lerp(
        b.baseEmissive,
        2.0,
        flash
      );

      if (b.life <= 0) {
        this.scene.remove(b.mesh);
        disposeMeshTree(b.mesh);
        this.blasts.splice(i, 1);
      }
    }

    // Shockwave rings
    for (const r of this._rings) {
      if (!r.active) continue;
      r.life -= delta;
      const t = Math.max(0, r.life / r.maxLife);
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(r.startScale, r.maxScale, 1 - t));
      r.mesh.material.opacity = t * 0.85;
      if (r.life <= 0) {
        r.mesh.visible = false;
        r.active = false;
      }
    }

    // Droplets
    if (this._droplets.length > 0) {
      // Trim to budget
      if (this._droplets.length > MAX_DROPLETS) this._droplets.splice(0, this._droplets.length - MAX_DROPLETS);

      const pos = dropGeo.attributes.position;
      const alpha = dropGeo.attributes.alpha;
      let idx = 0;

      for (let i = this._droplets.length - 1; i >= 0; i--) {
        const d = this._droplets[i];
        d.life -= delta;
        d.vel.y -= 6 * delta;
        d.pos.addScaledVector(d.vel, delta);
        if (d.life <= 0) { this._droplets.splice(i, 1); continue; }
        if (idx >= MAX_DROPLETS) continue;
        pos.setXYZ(idx, d.pos.x, d.pos.y, d.pos.z);
        alpha.setX(idx, Math.max(0, d.life / d.maxLife));
        idx++;
      }
      // Zero out remaining slots
      for (let i = idx; i < MAX_DROPLETS; i++) {
        pos.setXYZ(i, 0, -999, 0);
        alpha.setX(i, 0);
      }
      pos.needsUpdate = true;
      alpha.needsUpdate = true;
    }

    // Score popups
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= delta;
      const k = Math.max(0, p.life / POPUP_LIFE);
      p.el.style.opacity = String(k);
      p.el.style.transform = `translate(-50%, -50%) translateY(${-(1 - k) * 80}px) scale(${0.7 + 0.3 * Math.min(1, (POPUP_LIFE - p.life) * 8)})`;
      if (p.life <= 0) {
        p.el.remove();
        this.popups.splice(i, 1);
      }
    }
  }
}
