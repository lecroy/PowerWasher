import * as THREE from 'three';

const BLAST_LIFE = 1.0;
const POPUP_LIFE = 1.2;
const DEFAULT_NORMAL = new THREE.Vector3(0, Math.sin(0.35), Math.cos(0.35));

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

  blast(mesh, points, multiplier = 1) {
    // Detach from dirt group, re-parent to scene at world position
    const worldPos = new THREE.Vector3();
    mesh.getWorldPosition(worldPos);
    mesh.removeFromParent();
    this.scene.add(mesh);
    mesh.position.copy(worldPos);

    const n = mesh.userData.normal || DEFAULT_NORMAL;
    const isLarge = mesh.userData.sizeClass === 'large';

    // Squash anticipation (punch scale up, then launch)
    mesh.scale.setScalar(1.35);

    const velocity = new THREE.Vector3()
      .addScaledVector(n, THREE.MathUtils.randFloat(4, 7))
      .add(new THREE.Vector3(0, THREE.MathUtils.randFloat(2.5, 4.5), 0))
      .add(new THREE.Vector3(THREE.MathUtils.randFloat(-2, 2), 0, THREE.MathUtils.randFloat(-0.5, 1.5)));

    const angular = {
      x: THREE.MathUtils.randFloat(-9, 9),
      y: THREE.MathUtils.randFloat(-9, 9),
      z: THREE.MathUtils.randFloat(-9, 9),
    };

    mesh.material.transparent = true;
    mesh.material.depthWrite = false;
    mesh.material.opacity = 1;
    mesh.material.emissiveIntensity = 2.0;

    this.blasts.push({ mesh, velocity, angular, life: BLAST_LIFE, punchTimer: 0.05 });

    // Shockwave ring
    this._fireRing(worldPos, n, isLarge ? 1.8 : 1.0);

    // Droplet burst
    const dirtColor = mesh.material.color ? mesh.material.color : new THREE.Color(0xffffff);
    this._burstDroplets(worldPos, n, isLarge ? 30 : 18, dirtColor);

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

    return isLarge ? 0.08 : 0.04; // camera shake amount
  }

  _fireRing(pos, normal, scale) {
    const slot = this._rings.find(r => !r.active);
    if (!slot) return;
    slot.mesh.position.copy(pos).addScaledVector(normal, 0.05);
    slot.mesh.rotation.x = -0.35;
    slot.mesh.scale.setScalar(0.3 * scale);
    slot.mesh.material.opacity = 0.9;
    slot.mesh.visible = true;
    slot.life = 0.25;
    slot.active = true;
    slot.maxScale = 2.4 * scale;
  }

  _burstDroplets(pos, normal, count, dirtColor) {
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3()
        .addScaledVector(normal, THREE.MathUtils.randFloat(1, 4))
        .add(new THREE.Vector3(
          THREE.MathUtils.randFloat(-2.5, 2.5),
          THREE.MathUtils.randFloat(0.5, 3),
          THREE.MathUtils.randFloat(-1, 1)
        ));
      this._droplets.push({
        pos: pos.clone(),
        vel,
        life: THREE.MathUtils.randFloat(0.2, 0.45),
        maxLife: 0.45,
      });
    }
  }

  update(delta) {
    // Blasts
    for (let i = this.blasts.length - 1; i >= 0; i--) {
      const b = this.blasts[i];
      b.life -= delta;

      // Punch scale settle
      if (b.punchTimer > 0) {
        b.punchTimer -= delta;
      } else {
        const t = Math.max(0, b.life / BLAST_LIFE);
        b.mesh.scale.setScalar(0.5 + 0.5 * t);
      }

      b.velocity.y -= 9.8 * delta;
      b.mesh.position.addScaledVector(b.velocity, delta);
      b.mesh.rotation.x += b.angular.x * delta;
      b.mesh.rotation.y += b.angular.y * delta;
      b.mesh.rotation.z += b.angular.z * delta;

      const t = Math.max(0, b.life / BLAST_LIFE);
      b.mesh.material.opacity = t;
      b.mesh.material.emissiveIntensity = t * 2.0;

      if (b.life <= 0) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        b.mesh.material.dispose();
        this.blasts.splice(i, 1);
      }
    }

    // Shockwave rings
    for (const r of this._rings) {
      if (!r.active) continue;
      r.life -= delta;
      const t = Math.max(0, r.life / 0.25);
      const s = THREE.MathUtils.lerp(r.maxScale, 0.3, t); // expands outward
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(r.maxScale, 0.3 * (r.maxScale / 2.4), 1 - t));
      // Simpler: just lerp scale 0.3 → maxScale as t goes 1→0
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(0.3, r.maxScale, 1 - t));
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
