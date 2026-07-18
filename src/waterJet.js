import * as THREE from 'three';

const MAX_MIST = 200;

const mistGeo = new THREE.BufferGeometry();
const mistPos   = new Float32Array(MAX_MIST * 3);
const mistAlpha = new Float32Array(MAX_MIST);
mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
mistGeo.setAttribute('alpha',    new THREE.BufferAttribute(mistAlpha, 1));

const mistMat = new THREE.ShaderMaterial({
  uniforms: {},
  vertexShader: `
    attribute float alpha;
    varying float vAlpha;
    void main() {
      vAlpha = alpha;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = max(2.0, 7.0 / -mv.z);
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: `
    varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      gl_FragColor = vec4(0.12, 0.42, 0.92, vAlpha * (1.0 - d));
    }
  `,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
});

// Jet stream shader — cylinder stretched nozzle→target
const jetVert = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const jetFrag = `
  uniform float time;
  uniform float power;
  uniform vec3 tierColor;
  uniform float skin; // 0=standard, 1=fan, 2=twin, 3=vortex
  varying vec2 vUv;

  vec3 hsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }

  void main() {
    float r = abs(vUv.x - 0.5) * 2.0;
    float edge = 1.0 - smoothstep(0.5, 1.0, r);
    float shimmer = 0.7 + 0.3 * sin(vUv.y * 18.0 - time * 12.0);

    float pattern = edge;
    if (skin > 1.5 && skin < 2.5) {
      // Twin Jet: two bright strands instead of one solid center
      float d1 = abs(vUv.x - 0.28);
      float d2 = abs(vUv.x - 0.72);
      float twinShape = max(1.0 - smoothstep(0.0, 0.22, d1), 1.0 - smoothstep(0.0, 0.22, d2));
      pattern = max(edge * 0.35, twinShape);
    } else if (skin > 2.5) {
      // Vortex: spiraling bands along the jet's length
      float spiral = 0.5 + 0.5 * sin((vUv.y * 30.0 + vUv.x * 10.0) - time * 6.0);
      pattern = edge * mix(0.55, 1.3, spiral);
    }

    float alpha = pattern * shimmer * mix(0.38, 0.6, power);

    vec3 normalCol = mix(tierColor, tierColor * 1.4, shimmer * 0.4);
    float hue = fract(time * 0.25 + vUv.y * 0.08);
    vec3 powerCol = hsl2rgb(hue, 1.0, 0.65);
    vec3 col = mix(normalCol, powerCol, power);

    gl_FragColor = vec4(col, alpha);
  }
`;

const JET_SKIN_INDEX = { standard: 0, fan: 1, twin: 2, vortex: 3 };

export class WaterJet {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.active = false;
    this._time = 0;
    this._mists = [];

    // Tiered visuals, defaulted to tier-0. Updated via setTier().
    this._mistPerFrame = 4;
    this._mistSpread = 0.08;

    // Nozzle anchor: attach to camera so it moves with view. When a physical
    // wand is present, setNozzleProvider() overrides this with the wand tip.
    this._nozzleOffset = new THREE.Vector3(0, -1.1, -1.8);
    this._nozzleWorld = new THREE.Vector3();
    this._nozzleProvider = null;

    // Jet cylinder mesh
    const geo = new THREE.CylinderGeometry(0.04, 0.12, 1, 8, 6, true);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: 0 },
        power: { value: 0 },
        tierColor: { value: new THREE.Vector3(0.02, 0.18, 0.75) },
        skin: { value: 0 },
      },
      vertexShader: jetVert,
      fragmentShader: jetFrag,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this._power = 0;
    this._jetMesh = new THREE.Mesh(geo, mat);
    this._jetMesh.renderOrder = 8;
    this._jetMesh.visible = false;
    scene.add(this._jetMesh);
    this._jetMat = mat;

    // Mist points
    this._mistPoints = new THREE.Points(mistGeo, mistMat);
    this._mistPoints.renderOrder = 9;
    scene.add(this._mistPoints);
  }

  setActive(active) {
    this.active = active;
  }

  setPower(val) {
    this._power = val;
    this._jetMat.uniforms.power.value = val;
  }

  // fn(outVector3) -> outVector3 filled with the world-space nozzle position
  // (the sprayer rig's wand tip).
  setNozzleProvider(fn) {
    this._nozzleProvider = fn;
  }

  _resolveNozzle() {
    if (this._nozzleProvider) return this._nozzleProvider(this._nozzleWorld);
    return this._nozzleWorld.copy(this._nozzleOffset)
      .applyQuaternion(this.camera.quaternion)
      .add(this.camera.position);
  }

  // World-space direction of the rendered stream, from nozzle to impact.
  // Callers pass an output vector so held-spray feedback stays allocation-free.
  getFlowDirection(targetPos, out) {
    const nozzle = this._resolveNozzle();
    if (!targetPos) return out.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    return out.copy(targetPos).sub(nozzle).normalize();
  }

  // tier: current NOZZLE_TIERS entry (see progression.js)
  setTier(tier) {
    this._jetMesh.geometry.dispose();
    this._jetMesh.geometry = new THREE.CylinderGeometry(
      tier.jetRadiusTop, tier.jetRadiusBottom, 1, 8, 6, true
    );
    this._jetMat.uniforms.tierColor.value.set(...tier.jetColor);
    this._jetMat.uniforms.skin.value = JET_SKIN_INDEX[tier.jetSkin] ?? 0;
    this._mistPerFrame = tier.mistPerFrame;
    this._mistSpread = tier.mistSpread;
  }

  update(delta, sprayActive, targetPos) {
    this._time += delta;
    this._jetMat.uniforms.time.value = this._time;
    this.active = sprayActive;

    // Nozzle world position (wand tip when the sprayer rig is loaded)
    const nozzle = this._resolveNozzle();

    if (this.active && targetPos) {
      const dir = targetPos.clone().sub(nozzle);
      const len = dir.length();

      this._jetMesh.visible = true;
      this._jetMesh.position.copy(nozzle).addScaledVector(dir.clone().normalize(), len * 0.5);
      this._jetMesh.scale.set(1, len, 1);

      // Orient cylinder along dir
      this._jetMesh.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        dir.clone().normalize()
      );

      // Emit mist particles along jet
      for (let i = 0; i < this._mistPerFrame; i++) {
        const t = Math.random();
        const spread = this._mistSpread;
        const pos = nozzle.clone().lerp(targetPos, t);
        pos.x += (Math.random() - 0.5) * spread;
        pos.y += (Math.random() - 0.5) * spread;
        pos.z += (Math.random() - 0.5) * spread;
        const vel = dir.clone().normalize().multiplyScalar(Math.random() * 0.5)
          .add(new THREE.Vector3(
            (Math.random() - 0.5) * 0.3,
            (Math.random() - 0.5) * 0.3,
            (Math.random() - 0.5) * 0.3
          ));
        this._mists.push({ pos, vel, life: THREE.MathUtils.randFloat(0.1, 0.28), maxLife: 0.28 });
      }
    } else {
      this._jetMesh.visible = false;
    }

    // Update mist
    if (this._mists.length > MAX_MIST) this._mists.splice(0, this._mists.length - MAX_MIST);
    const pAttr = mistGeo.attributes.position;
    const aAttr = mistGeo.attributes.alpha;
    let idx = 0;
    for (let i = this._mists.length - 1; i >= 0; i--) {
      const m = this._mists[i];
      m.life -= delta;
      m.pos.addScaledVector(m.vel, delta);
      if (m.life <= 0) { this._mists.splice(i, 1); continue; }
      if (idx >= MAX_MIST) continue;
      pAttr.setXYZ(idx, m.pos.x, m.pos.y, m.pos.z);
      aAttr.setX(idx, Math.max(0, m.life / m.maxLife) * 0.6);
      idx++;
    }
    for (let i = idx; i < MAX_MIST; i++) {
      pAttr.setXYZ(i, 0, -999, 0);
      aAttr.setX(i, 0);
    }
    pAttr.needsUpdate = true;
    aAttr.needsUpdate = true;
  }
}
