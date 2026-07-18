import * as THREE from 'three';

const POPUP_LIFE = 1.2;
const DEFAULT_NORMAL = new THREE.Vector3(0, Math.sin(0.35), Math.cos(0.35));
const MIN_IMPACT_PRESSURE = 0.82;
const MAX_IMPACT_PRESSURE = 2.11;
const SURFACE_IMPACT_CAPACITY = 384;
const SURFACE_IMPACT_RATE_MIN = 120;
const SURFACE_IMPACT_RATE_MAX = 210;
// Let the time-based emitter catch up through a low-FPS frame without turning
// a brief hitch into an unbounded burst.
const SURFACE_IMPACT_SPAWN_CAP = 20;
const SURFACE_IMPACT_GRAVITY = 5.5;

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

// Continuous contact spray is separate from debris-destruction droplets. Its
// fixed pool is compacted into one dynamic Points draw every frame, so a held
// trigger never allocates particles or grows scene resources.
const impactPointVertexShader = `
  attribute vec3 velocity;
  attribute float alpha;
  attribute float size;
  uniform float aspect;
  uniform float pixelRatio;
  varying float vAlpha;
  varying vec2 vDirection;

  void main() {
    vAlpha = alpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec4 clip = projectionMatrix * mv;
    vec4 tipMv = modelViewMatrix * vec4(position + velocity * 0.035, 1.0);
    vec4 tipClip = projectionMatrix * tipMv;
    vec2 projected = tipClip.xy / max(0.0001, abs(tipClip.w))
      - clip.xy / max(0.0001, abs(clip.w));
    projected.x *= aspect;
    float projectedLength = length(projected);
    vDirection = projectedLength > 0.00001
      ? projected / projectedLength
      : vec2(1.0, 0.0);
    gl_PointSize = clamp(size * pixelRatio, 3.0, 22.0);
    gl_Position = clip;
  }
`;

const impactPointFragmentShader = `
  varying float vAlpha;
  varying vec2 vDirection;

  void main() {
    vec2 q = gl_PointCoord - 0.5;
    vec2 side = vec2(-vDirection.y, vDirection.x);
    vec2 streak = vec2(dot(q, vDirection) / 0.50, dot(q, side) / 0.18);
    float d = length(streak);
    if (d > 1.0) discard;
    float feather = 1.0 - smoothstep(0.68, 1.0, d);
    float core = 1.0 - smoothstep(0.0, 0.42, d);
    vec3 color = mix(vec3(0.38, 0.76, 1.0), vec3(0.88, 0.98, 1.0), core);
    gl_FragColor = vec4(color, vAlpha * feather);
  }
`;

const impactHaloVertexShader = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const impactHaloFragmentShader = `
  uniform float time;
  uniform float opacity;
  uniform float strength;
  varying vec2 vUv;

  void main() {
    vec2 q = vUv * 2.0 - 1.0;
    float r = length(q);
    if (r > 1.0) discard;

    // Keep the contact bloom densest under the jet and let it thin smoothly
    // toward the edge. None of these radial bands is hollow or travels, so the
    // splash cannot resolve into the previous rotating spiral.
    float core = exp(-30.0 * r * r);
    float body = exp(-6.0 * r * r);
    float fringe = exp(-2.0 * r * r)
      * (1.0 - smoothstep(0.52, 1.0, r));
    float radial = core * 0.62 + body * 0.32 + fringe * 0.10;

    // Low-amplitude, stationary spokes keep the edge organic without coupling
    // polar angle to radius. Local +X remains the projected downstream axis,
    // but that preference is deliberately subtle and absent from the core.
    float angle = atan(q.y, q.x + 0.00001);
    float spokes = 0.94
      + 0.04 * cos(angle * 12.0)
      + 0.02 * cos(angle * 18.0);
    float directionCos = q.x / max(r, 0.001);
    float directionMask = smoothstep(0.16, 0.50, r);
    float downstream = mix(
      1.0,
      0.92 + 0.08 * smoothstep(-0.80, 0.80, directionCos),
      directionMask
    );
    float flicker = 0.96 + 0.04 * sin(time * 24.0);
    float shape = radial * spokes * downstream * flicker;
    float alpha = clamp(
      shape * opacity * mix(0.76, 1.0, strength),
      0.0,
      1.0
    );
    float centerWeight = clamp(core + body * 0.25, 0.0, 1.0);
    vec3 color = mix(
      vec3(0.38, 0.74, 1.0),
      vec3(0.90, 0.98, 1.0),
      centerWeight
    );
    gl_FragColor = vec4(color, alpha);
  }
`;

function makeSurfaceImpactPoints() {
  const positions = new Float32Array(SURFACE_IMPACT_CAPACITY * 3);
  const velocities = new Float32Array(SURFACE_IMPACT_CAPACITY * 3);
  const alphas = new Float32Array(SURFACE_IMPACT_CAPACITY);
  const sizes = new Float32Array(SURFACE_IMPACT_CAPACITY);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    'velocity',
    new THREE.BufferAttribute(velocities, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    'alpha',
    new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    'size',
    new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      aspect: { value: 1 },
      pixelRatio: { value: 1 },
    },
    vertexShader: impactPointVertexShader,
    fragmentShader: impactPointFragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.visible = false;
  points.frustumCulled = false;
  points.renderOrder = 9;
  return { points, geometry, material };
}

function makeSurfaceImpactHalo() {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      opacity: { value: 0 },
      strength: { value: 0 },
    },
    vertexShader: impactHaloVertexShader,
    fragmentShader: impactHaloFragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  return { mesh, material };
}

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

    // Fixed continuous-impact simulation state. Particle state and render
    // buffers are separate so live slots can be compacted into drawRange
    // without moving or allocating simulation records.
    this._surfaceImpactPositions = new Float32Array(SURFACE_IMPACT_CAPACITY * 3);
    this._surfaceImpactVelocities = new Float32Array(SURFACE_IMPACT_CAPACITY * 3);
    this._surfaceImpactLife = new Float32Array(SURFACE_IMPACT_CAPACITY);
    this._surfaceImpactMaxLife = new Float32Array(SURFACE_IMPACT_CAPACITY);
    this._surfaceImpactSizes = new Float32Array(SURFACE_IMPACT_CAPACITY);
    this._surfaceImpactCursor = 0;
    this._surfaceImpactCarry = 0;
    this._surfaceImpactActive = false;
    this._surfaceImpactActiveCount = 0;
    this._surfaceImpactEmitted = 0;
    this._surfaceImpactStrength = 0;

    this._surfaceImpactOrigin = new THREE.Vector3();
    this._surfaceImpactNormal = DEFAULT_NORMAL.clone().normalize();
    this._surfaceImpactIncoming = this._surfaceImpactNormal.clone().negate();
    this._surfaceImpactReflected = this._surfaceImpactNormal.clone();
    this._surfaceImpactDownstream = new THREE.Vector3(0, Math.cos(0.35), -Math.sin(0.35));
    this._surfaceImpactSide = new THREE.Vector3().crossVectors(
      this._surfaceImpactNormal,
      this._surfaceImpactDownstream,
    ).normalize();
    this._surfaceImpactScratch = new THREE.Vector3();
    this._surfaceImpactBasis = new THREE.Matrix4();

    const impactRenderer = makeSurfaceImpactPoints();
    this._surfaceImpactPoints = impactRenderer.points;
    this._surfaceImpactGeometry = impactRenderer.geometry;
    this._surfaceImpactMaterial = impactRenderer.material;
    scene.add(this._surfaceImpactPoints);

    const haloRenderer = makeSurfaceImpactHalo();
    this._surfaceImpactHalo = haloRenderer.mesh;
    this._surfaceImpactHaloMaterial = haloRenderer.material;
    this._surfaceImpactHaloOpacity = 0;
    scene.add(this._surfaceImpactHalo);
  }

  // Continuous surface-contact feedback. Call once per frame, including with
  // active=false after release, so emission stops immediately while the last
  // airborne droplets and contact halo finish their bounded fade.
  surfaceImpact(active, position, normal, incomingDirection, pressure = 1, delta = 0) {
    const valid = !!active && !!position && !!normal;
    this._surfaceImpactActive = valid;
    if (!valid) {
      this._surfaceImpactCarry = 0;
      return;
    }

    this._surfaceImpactOrigin.copy(position);
    this._surfaceImpactNormal.copy(normal);
    if (this._surfaceImpactNormal.lengthSq() < 0.0001) {
      this._surfaceImpactNormal.copy(DEFAULT_NORMAL);
    }
    this._surfaceImpactNormal.normalize();

    if (incomingDirection?.lengthSq() > 0.0001) {
      this._surfaceImpactIncoming.copy(incomingDirection).normalize();
    } else {
      this._surfaceImpactIncoming.copy(this._surfaceImpactNormal).negate();
    }

    const incomingNormal = this._surfaceImpactIncoming.dot(this._surfaceImpactNormal);
    this._surfaceImpactReflected.copy(this._surfaceImpactIncoming)
      .reflect(this._surfaceImpactNormal)
      .normalize();
    const reflectedOutward = this._surfaceImpactReflected.dot(this._surfaceImpactNormal);
    if (reflectedOutward < 0.02) {
      this._surfaceImpactReflected.addScaledVector(
        this._surfaceImpactNormal,
        0.02 - reflectedOutward,
      ).normalize();
    }

    // Reflection preserves the incident tangential component. Use that
    // downstream projection as the fan axis so this near-head-on camera does
    // not send the whole visual straight back toward the viewer.
    this._surfaceImpactScratch.copy(this._surfaceImpactIncoming)
      .addScaledVector(this._surfaceImpactNormal, -incomingNormal);
    if (this._surfaceImpactScratch.lengthSq() < 0.0001) {
      this._surfaceImpactScratch.copy(this._surfaceImpactDownstream)
        .addScaledVector(
          this._surfaceImpactNormal,
          -this._surfaceImpactDownstream.dot(this._surfaceImpactNormal),
        );
    }
    if (this._surfaceImpactScratch.lengthSq() < 0.0001) {
      this._surfaceImpactScratch.set(0, 1, 0)
        .addScaledVector(this._surfaceImpactNormal, -this._surfaceImpactNormal.y);
    }
    if (this._surfaceImpactScratch.lengthSq() < 0.0001) {
      this._surfaceImpactScratch.set(1, 0, 0)
        .addScaledVector(this._surfaceImpactNormal, -this._surfaceImpactNormal.x);
    }
    this._surfaceImpactDownstream.copy(this._surfaceImpactScratch).normalize();
    this._surfaceImpactSide.crossVectors(
      this._surfaceImpactNormal,
      this._surfaceImpactDownstream,
    ).normalize();

    const p = THREE.MathUtils.clamp(pressure, 0.65, 2.2);
    this._surfaceImpactStrength = THREE.MathUtils.clamp(
      (p - MIN_IMPACT_PRESSURE) / (MAX_IMPACT_PRESSURE - MIN_IMPACT_PRESSURE),
      0,
      1,
    );

    // Orient local +X downstream, local +Y sideways, and local +Z off the
    // surface. A small normal offset prevents contact-plane z-fighting.
    this._surfaceImpactHalo.position.copy(this._surfaceImpactOrigin)
      .addScaledVector(this._surfaceImpactNormal, 0.045);
    this._surfaceImpactBasis.makeBasis(
      this._surfaceImpactDownstream,
      this._surfaceImpactSide,
      this._surfaceImpactNormal,
    );
    this._surfaceImpactHalo.quaternion.setFromRotationMatrix(this._surfaceImpactBasis);
    const haloRadius = THREE.MathUtils.lerp(0.78, 1.1, this._surfaceImpactStrength);
    this._surfaceImpactHalo.scale.set(haloRadius * 1.05, haloRadius, 1);
    const frameDelta = THREE.MathUtils.clamp(Number(delta) || 0, 0, 0.1);
    const haloTarget = THREE.MathUtils.lerp(0.62, 0.88, this._surfaceImpactStrength);
    const haloResponse = 1 - Math.exp(-28 * frameDelta);
    this._surfaceImpactHaloOpacity += (
      haloTarget - this._surfaceImpactHaloOpacity
    ) * haloResponse;
    this._surfaceImpactHaloMaterial.uniforms.strength.value = this._surfaceImpactStrength;
    this._surfaceImpactHalo.visible = true;

    const emissionRate = THREE.MathUtils.lerp(
      SURFACE_IMPACT_RATE_MIN,
      SURFACE_IMPACT_RATE_MAX,
      this._surfaceImpactStrength,
    );
    this._surfaceImpactCarry = Math.min(
      SURFACE_IMPACT_SPAWN_CAP + 0.999,
      this._surfaceImpactCarry + emissionRate * frameDelta,
    );
    const emitCount = Math.min(
      SURFACE_IMPACT_SPAWN_CAP,
      Math.floor(this._surfaceImpactCarry),
    );
    this._surfaceImpactCarry -= emitCount;
    for (let i = 0; i < emitCount; i++) this._spawnSurfaceImpactParticle();
  }

  _spawnSurfaceImpactParticle() {
    let slot = -1;
    for (let offset = 0; offset < SURFACE_IMPACT_CAPACITY; offset++) {
      const candidate = (this._surfaceImpactCursor + offset) % SURFACE_IMPACT_CAPACITY;
      if (this._surfaceImpactLife[candidate] <= 0) {
        slot = candidate;
        break;
      }
    }
    // The configured rate/lifetime stays far below capacity, but overwriting
    // the oldest cursor slot provides a hard safety bound after a long stall.
    if (slot < 0) slot = this._surfaceImpactCursor;
    this._surfaceImpactCursor = (slot + 1) % SURFACE_IMPACT_CAPACITY;

    const crown = Math.random() >= 0.82;
    const angle = crown
      ? THREE.MathUtils.randFloatSpread(Math.PI * 2)
      : (Math.random() + Math.random() - 1) * 0.70;
    const lift = crown
      ? THREE.MathUtils.randFloat(0.40, 0.85)
      : THREE.MathUtils.randFloat(0.28, 0.58);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let dx = this._surfaceImpactDownstream.x * cos
      + this._surfaceImpactSide.x * sin
      + this._surfaceImpactNormal.x * lift;
    let dy = this._surfaceImpactDownstream.y * cos
      + this._surfaceImpactSide.y * sin
      + this._surfaceImpactNormal.y * lift;
    let dz = this._surfaceImpactDownstream.z * cos
      + this._surfaceImpactSide.z * sin
      + this._surfaceImpactNormal.z * lift;
    let invLength = 1 / Math.max(0.0001, Math.hypot(dx, dy, dz));
    dx *= invLength;
    dy *= invLength;
    dz *= invLength;

    // All particles must leave the surface. The radial crown may point behind
    // the impact, but this normal correction keeps even its widest samples
    // visibly airborne rather than clipping into the plane.
    const outward = dx * this._surfaceImpactNormal.x
      + dy * this._surfaceImpactNormal.y
      + dz * this._surfaceImpactNormal.z;
    if (outward < 0.08) {
      const correction = 0.08 - outward;
      dx += this._surfaceImpactNormal.x * correction;
      dy += this._surfaceImpactNormal.y * correction;
      dz += this._surfaceImpactNormal.z * correction;
      invLength = 1 / Math.max(0.0001, Math.hypot(dx, dy, dz));
      dx *= invLength;
      dy *= invLength;
      dz *= invLength;
    }

    const speed = THREE.MathUtils.randFloat(4.8, 7.4)
      * THREE.MathUtils.lerp(0.85, 1.25, this._surfaceImpactStrength);
    const sideJitter = THREE.MathUtils.randFloatSpread(0.18);
    const downstreamJitter = THREE.MathUtils.randFloat(0, 0.08);
    const normalOffset = THREE.MathUtils.randFloat(0.05, 0.075);
    const p3 = slot * 3;
    this._surfaceImpactPositions[p3] = this._surfaceImpactOrigin.x
      + this._surfaceImpactSide.x * sideJitter
      + this._surfaceImpactDownstream.x * downstreamJitter
      + this._surfaceImpactNormal.x * normalOffset;
    this._surfaceImpactPositions[p3 + 1] = this._surfaceImpactOrigin.y
      + this._surfaceImpactSide.y * sideJitter
      + this._surfaceImpactDownstream.y * downstreamJitter
      + this._surfaceImpactNormal.y * normalOffset;
    this._surfaceImpactPositions[p3 + 2] = this._surfaceImpactOrigin.z
      + this._surfaceImpactSide.z * sideJitter
      + this._surfaceImpactDownstream.z * downstreamJitter
      + this._surfaceImpactNormal.z * normalOffset;
    this._surfaceImpactVelocities[p3] = dx * speed;
    this._surfaceImpactVelocities[p3 + 1] = dy * speed;
    this._surfaceImpactVelocities[p3 + 2] = dz * speed;
    const life = THREE.MathUtils.randFloat(0.20, 0.42);
    this._surfaceImpactLife[slot] = life;
    this._surfaceImpactMaxLife[slot] = life;
    this._surfaceImpactSizes[slot] = THREE.MathUtils.randFloat(6.5, 10.5)
      * THREE.MathUtils.lerp(0.94, 1.12, this._surfaceImpactStrength);
    this._surfaceImpactEmitted++;
  }

  _updateSurfaceImpactParticles(delta) {
    const step = THREE.MathUtils.clamp(Number(delta) || 0, 0, 0.1);
    const geometry = this._surfaceImpactGeometry;
    const renderPositions = geometry.attributes.position.array;
    const renderVelocities = geometry.attributes.velocity.array;
    const renderAlphas = geometry.attributes.alpha.array;
    const renderSizes = geometry.attributes.size.array;
    let renderCount = 0;

    for (let slot = 0; slot < SURFACE_IMPACT_CAPACITY; slot++) {
      let life = this._surfaceImpactLife[slot];
      if (life <= 0) continue;
      life -= step;
      if (life <= 0) {
        this._surfaceImpactLife[slot] = 0;
        continue;
      }
      this._surfaceImpactLife[slot] = life;

      const p3 = slot * 3;
      this._surfaceImpactVelocities[p3 + 1] -= SURFACE_IMPACT_GRAVITY * step;
      let vx = this._surfaceImpactVelocities[p3];
      let vy = this._surfaceImpactVelocities[p3 + 1];
      let vz = this._surfaceImpactVelocities[p3 + 2];
      const outward = vx * this._surfaceImpactNormal.x
        + vy * this._surfaceImpactNormal.y
        + vz * this._surfaceImpactNormal.z;
      if (outward < 0.04) {
        const correction = 0.04 - outward;
        vx += this._surfaceImpactNormal.x * correction;
        vy += this._surfaceImpactNormal.y * correction;
        vz += this._surfaceImpactNormal.z * correction;
        this._surfaceImpactVelocities[p3] = vx;
        this._surfaceImpactVelocities[p3 + 1] = vy;
        this._surfaceImpactVelocities[p3 + 2] = vz;
      }
      this._surfaceImpactPositions[p3] += vx * step;
      this._surfaceImpactPositions[p3 + 1] += vy * step;
      this._surfaceImpactPositions[p3 + 2] += vz * step;

      const r3 = renderCount * 3;
      renderPositions[r3] = this._surfaceImpactPositions[p3];
      renderPositions[r3 + 1] = this._surfaceImpactPositions[p3 + 1];
      renderPositions[r3 + 2] = this._surfaceImpactPositions[p3 + 2];
      renderVelocities[r3] = vx;
      renderVelocities[r3 + 1] = vy;
      renderVelocities[r3 + 2] = vz;
      const remaining = life / this._surfaceImpactMaxLife[slot];
      const age = 1 - remaining;
      const fadeIn = Math.min(1, age / 0.10);
      renderAlphas[renderCount] = 0.82 * fadeIn * Math.pow(remaining, 1.25);
      renderSizes[renderCount] = this._surfaceImpactSizes[slot];
      renderCount++;
    }

    geometry.setDrawRange(0, renderCount);
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.velocity.needsUpdate = true;
    geometry.attributes.alpha.needsUpdate = true;
    geometry.attributes.size.needsUpdate = true;
    this._surfaceImpactActiveCount = renderCount;
    this._surfaceImpactPoints.visible = renderCount > 0;
    this._surfaceImpactMaterial.uniforms.aspect.value = Math.max(0.01, this.camera.aspect || 1);
    this._surfaceImpactMaterial.uniforms.pixelRatio.value = typeof window === 'undefined'
      ? 1
      : Math.min(window.devicePixelRatio || 1, 2);
  }

  _updateSurfaceImpactHalo(delta) {
    const step = THREE.MathUtils.clamp(Number(delta) || 0, 0, 0.1);
    const uniforms = this._surfaceImpactHaloMaterial.uniforms;
    uniforms.time.value += step;
    if (!this._surfaceImpactActive) {
      this._surfaceImpactHaloOpacity *= Math.exp(-9 * step);
    }
    uniforms.opacity.value = this._surfaceImpactHaloOpacity;
    if (this._surfaceImpactHaloOpacity < 0.008) {
      this._surfaceImpactHaloOpacity = 0;
      uniforms.opacity.value = 0;
      this._surfaceImpactHalo.visible = false;
    }
  }

  resetSurfaceImpact() {
    this._surfaceImpactActive = false;
    this._surfaceImpactCarry = 0;
    this._surfaceImpactCursor = 0;
    this._surfaceImpactActiveCount = 0;
    this._surfaceImpactEmitted = 0;
    this._surfaceImpactStrength = 0;
    this._surfaceImpactLife.fill(0);
    this._surfaceImpactGeometry.setDrawRange(0, 0);
    this._surfaceImpactPoints.visible = false;
    this._surfaceImpactHaloOpacity = 0;
    this._surfaceImpactHaloMaterial.uniforms.time.value = 0;
    this._surfaceImpactHaloMaterial.uniforms.opacity.value = 0;
    this._surfaceImpactHaloMaterial.uniforms.strength.value = 0;
    this._surfaceImpactHalo.visible = false;
  }

  surfaceImpactInfo() {
    let activeCount = 0;
    let downstreamSum = 0;
    let reflectedSum = 0;
    let outwardSum = 0;
    let minOutward = 1;
    let negativeSide = 0;
    let positiveSide = 0;
    for (let slot = 0; slot < SURFACE_IMPACT_CAPACITY; slot++) {
      if (this._surfaceImpactLife[slot] <= 0) continue;
      const p3 = slot * 3;
      const vx = this._surfaceImpactVelocities[p3];
      const vy = this._surfaceImpactVelocities[p3 + 1];
      const vz = this._surfaceImpactVelocities[p3 + 2];
      const speed = Math.hypot(vx, vy, vz);
      if (speed <= 0.0001) continue;
      const invSpeed = 1 / speed;
      const downstream = (
        vx * this._surfaceImpactDownstream.x
        + vy * this._surfaceImpactDownstream.y
        + vz * this._surfaceImpactDownstream.z
      ) * invSpeed;
      const reflected = (
        vx * this._surfaceImpactReflected.x
        + vy * this._surfaceImpactReflected.y
        + vz * this._surfaceImpactReflected.z
      ) * invSpeed;
      const outward = (
        vx * this._surfaceImpactNormal.x
        + vy * this._surfaceImpactNormal.y
        + vz * this._surfaceImpactNormal.z
      ) * invSpeed;
      const side = (
        vx * this._surfaceImpactSide.x
        + vy * this._surfaceImpactSide.y
        + vz * this._surfaceImpactSide.z
      ) * invSpeed;
      downstreamSum += downstream;
      reflectedSum += reflected;
      outwardSum += outward;
      minOutward = Math.min(minOutward, outward);
      if (side < -0.001) negativeSide++;
      else if (side > 0.001) positiveSide++;
      activeCount++;
    }
    const divisor = Math.max(1, activeCount);
    return {
      active: this._surfaceImpactActive,
      strength: this._surfaceImpactStrength,
      origin: this._surfaceImpactOrigin.toArray(),
      normal: this._surfaceImpactNormal.toArray(),
      incoming: this._surfaceImpactIncoming.toArray(),
      reflected: this._surfaceImpactReflected.toArray(),
      downstream: this._surfaceImpactDownstream.toArray(),
      activeCount,
      capacity: SURFACE_IMPACT_CAPACITY,
      emitted: this._surfaceImpactEmitted,
      meanDownstreamAlignment: activeCount > 0 ? downstreamSum / divisor : 0,
      meanReflectedAlignment: activeCount > 0 ? reflectedSum / divisor : 0,
      meanOutwardAlignment: activeCount > 0 ? outwardSum / divisor : 0,
      minOutwardAlignment: activeCount > 0 ? minOutward : 0,
      sideSigns: {
        negative: negativeSide,
        positive: positiveSide,
      },
      haloVisible: this._surfaceImpactHalo.visible
        && this._surfaceImpactHaloOpacity >= 0.008,
      haloScale: this._surfaceImpactHalo.scale.toArray(),
      haloAspectRatio: this._surfaceImpactHalo.scale.y > 0
        ? this._surfaceImpactHalo.scale.x / this._surfaceImpactHalo.scale.y
        : 1,
    };
  }

  // Celebration burst for release moments: shockwave ring + droplet spray at
  // a world position, with no mesh launch attached.
  celebrationBurst(position, normal, strength = 1) {
    this._fireRing(position, normal, 1.2 * strength, Math.min(1, strength));
    this._burstDroplets(position, normal, Math.min(40, Math.round(26 * strength)), 1.25 * strength);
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
    this._updateSurfaceImpactParticles(delta);
    this._updateSurfaceImpactHalo(delta);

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
