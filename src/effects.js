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

// ── Debris shard pool (chunky grime pieces that fly, tumble, and settle) ─────
const SHARD_POOL_SIZE = 220;
const shardGeo = new THREE.IcosahedronGeometry(0.08, 0);
const shardMat = new THREE.MeshStandardMaterial({
  roughness: 0.95,
  metalness: 0.05,
  flatShading: true,
});

// ── Ooze / drip pool (thick, dirt-colored viscous drips — normal blending,
// not additive, so the grime color reads true instead of glowing white) ──────
const OOZE_POOL_SIZE = 360;
const oozePositions = new Float32Array(OOZE_POOL_SIZE * 3);
const oozeAlphas    = new Float32Array(OOZE_POOL_SIZE);
const oozeColors    = new Float32Array(OOZE_POOL_SIZE * 3);
const oozeGeo = new THREE.BufferGeometry();
oozeGeo.setAttribute('position', new THREE.BufferAttribute(oozePositions, 3));
oozeGeo.setAttribute('alpha',    new THREE.BufferAttribute(oozeAlphas, 1));
oozeGeo.setAttribute('color',    new THREE.BufferAttribute(oozeColors, 3));

const oozeMat = new THREE.ShaderMaterial({
  uniforms: {},
  vertexShader: `
    attribute float alpha;
    attribute vec3 color;
    varying float vAlpha;
    varying vec3 vColor;
    void main() {
      vAlpha = alpha;
      vColor = color;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = max(3.0, 11.0 * (1.0 / -mv.z));
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: `
    varying float vAlpha;
    varying vec3 vColor;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      float edge = smoothstep(1.0, 0.55, d);
      gl_FragColor = vec4(vColor, vAlpha * edge * 0.92);
    }
  `,
  transparent: true,
  depthWrite: false,
  blending: THREE.NormalBlending,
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

    // Debris shard pool (flying grime chunks)
    this._shards = [];
    this._shardDummy = new THREE.Object3D();
    this._shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, SHARD_POOL_SIZE);
    this._shardMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(SHARD_POOL_SIZE * 3), 3);
    this._shardMesh.count = 0;
    this._shardMesh.frustumCulled = false;
    scene.add(this._shardMesh);

    // Ooze / drip particle system
    this._ooze = [];
    this._oozePoints = new THREE.Points(oozeGeo, oozeMat);
    this._oozePoints.renderOrder = 6;
    scene.add(this._oozePoints);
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

    // Chunky debris shards flying off, and thick oozing drips — both tinted
    // to this piece's actual grime color, scaled by size class.
    const sizeClass = mesh.userData.sizeClass || 'small';
    const shardCount = sizeClass === 'large' ? 8 : sizeClass === 'medium' ? 5 : 3;
    const oozeCount  = sizeClass === 'large' ? 10 : sizeClass === 'medium' ? 7 : 4;
    this._burstShards(worldPos, n, shardCount, dirtColor);
    this._burstOoze(worldPos, n, oozeCount, dirtColor);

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

  _burstShards(pos, normal, count, dirtColor) {
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3()
        .addScaledVector(normal, THREE.MathUtils.randFloat(1.5, 4))
        .add(new THREE.Vector3(
          THREE.MathUtils.randFloat(-3, 3),
          THREE.MathUtils.randFloat(1.5, 4.5),
          THREE.MathUtils.randFloat(-2, 2)
        ));
      this._shards.push({
        pos: pos.clone(),
        vel,
        angVel: new THREE.Vector3(
          THREE.MathUtils.randFloat(-10, 10),
          THREE.MathUtils.randFloat(-10, 10),
          THREE.MathUtils.randFloat(-10, 10)
        ),
        rot: new THREE.Euler(
          Math.random() * Math.PI * 2,
          Math.random() * Math.PI * 2,
          Math.random() * Math.PI * 2
        ),
        scale: THREE.MathUtils.randFloat(0.6, 1.5),
        color: dirtColor.clone().multiplyScalar(THREE.MathUtils.randFloat(0.7, 1.2)),
        life: THREE.MathUtils.randFloat(0.5, 0.9),
        maxLife: 0.9,
      });
    }
    if (this._shards.length > SHARD_POOL_SIZE) this._shards.splice(0, this._shards.length - SHARD_POOL_SIZE);
  }

  _burstOoze(pos, normal, count, dirtColor) {
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3()
        .addScaledVector(normal, THREE.MathUtils.randFloat(0.5, 2))
        .add(new THREE.Vector3(
          THREE.MathUtils.randFloat(-1.2, 1.2),
          THREE.MathUtils.randFloat(0.3, 1.8),
          THREE.MathUtils.randFloat(-1, 1)
        ));
      this._ooze.push({
        pos: pos.clone(),
        vel,
        color: dirtColor.clone().multiplyScalar(THREE.MathUtils.randFloat(0.8, 1.1)),
        life: THREE.MathUtils.randFloat(0.6, 1.1),
        maxLife: 1.1,
      });
    }
    if (this._ooze.length > OOZE_POOL_SIZE) this._ooze.splice(0, this._ooze.length - OOZE_POOL_SIZE);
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

    // Debris shards — tumble under gravity+drag, hold size, then shrink to
    // settle away in the final part of their life.
    {
      for (let i = this._shards.length - 1; i >= 0; i--) {
        const s = this._shards[i];
        s.life -= delta;
        if (s.life <= 0) { this._shards.splice(i, 1); continue; }
        s.vel.y -= 11 * delta;
        s.vel.multiplyScalar(Math.max(0, 1 - 2.2 * delta));
        s.pos.addScaledVector(s.vel, delta);
        s.rot.x += s.angVel.x * delta;
        s.rot.y += s.angVel.y * delta;
        s.rot.z += s.angVel.z * delta;
      }
      const dummy = this._shardDummy;
      for (let i = 0; i < this._shards.length; i++) {
        const s = this._shards[i];
        const t = Math.max(0, s.life / s.maxLife);
        const shrink = t > 0.3 ? 1 : t / 0.3;
        dummy.position.copy(s.pos);
        dummy.rotation.set(s.rot.x, s.rot.y, s.rot.z);
        dummy.scale.setScalar(s.scale * shrink);
        dummy.updateMatrix();
        this._shardMesh.setMatrixAt(i, dummy.matrix);
        this._shardMesh.setColorAt(i, s.color);
      }
      this._shardMesh.count = this._shards.length;
      this._shardMesh.instanceMatrix.needsUpdate = true;
      if (this._shardMesh.instanceColor) this._shardMesh.instanceColor.needsUpdate = true;
    }

    // Ooze / drips — heavier fall + drag than the water droplets, colored to
    // the grime itself, so they read as thick oozing/dripping rather than splash.
    if (this._ooze.length > 0) {
      if (this._ooze.length > OOZE_POOL_SIZE) this._ooze.splice(0, this._ooze.length - OOZE_POOL_SIZE);

      const pos = oozeGeo.attributes.position;
      const alpha = oozeGeo.attributes.alpha;
      const color = oozeGeo.attributes.color;
      let idx = 0;

      for (let i = this._ooze.length - 1; i >= 0; i--) {
        const d = this._ooze[i];
        d.life -= delta;
        d.vel.y -= 4 * delta;
        d.vel.multiplyScalar(Math.max(0, 1 - 1.6 * delta));
        d.pos.addScaledVector(d.vel, delta);
        if (d.life <= 0) { this._ooze.splice(i, 1); continue; }
        if (idx >= OOZE_POOL_SIZE) continue;
        pos.setXYZ(idx, d.pos.x, d.pos.y, d.pos.z);
        alpha.setX(idx, Math.max(0, d.life / d.maxLife));
        color.setXYZ(idx, d.color.r, d.color.g, d.color.b);
        idx++;
      }
      for (let i = idx; i < OOZE_POOL_SIZE; i++) {
        pos.setXYZ(i, 0, -999, 0);
        alpha.setX(i, 0);
      }
      pos.needsUpdate = true;
      alpha.needsUpdate = true;
      color.needsUpdate = true;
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
