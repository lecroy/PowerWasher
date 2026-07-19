// Layered environment art direction for Oil Spill Hero.
//
// Both scene rigs expose the same tiny contract:
//   update(elapsedSeconds)
//   setRecovery(0..1)
//   dispose()
//
// The game owns the patient and the camera. These rigs own only atmospheric
// layers, background storytelling, and their resources.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import cleanupVesselUrl from '../assets/models/environment/cleanup-vessel/71a6c076-19ca-4074-91db-e8cdc836d692-pbr_model.glb?url';

const WORLD = 4; // matches subjectLoader.WORLD_SCALE

const SKY_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform float time;
uniform float recovery;
uniform vec3 zenithColor;
uniform vec3 horizonColor;
uniform vec3 recoveryHorizon;
varying vec3 vWorld;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amplitude = 0.55;
  for (int i = 0; i < 4; i++) {
    value += noise2(p) * amplitude;
    p = p * 2.03 + 17.17;
    amplitude *= 0.48;
  }
  return value;
}

void main() {
  vec3 dir = normalize(vWorld);
  float h = clamp(dir.y * 1.65 + 0.13, 0.0, 1.0);
  vec3 horizon = mix(horizonColor, recoveryHorizon, recovery * 0.72);
  vec3 color = mix(horizon, zenithColor, pow(h, 0.82));

  float longitude = atan(dir.z, dir.x) / 6.2831853;
  vec2 cloudUv = vec2(longitude * 8.0 - time * 0.0035, dir.y * 5.4);
  float cloudNoise = fbm(cloudUv * vec2(1.25, 1.0));
  float cloudBand = smoothstep(0.56, 0.74, cloudNoise);
  cloudBand *= smoothstep(-0.08, 0.08, dir.y) * (1.0 - smoothstep(0.58, 0.82, dir.y));
  vec3 cloudColor = mix(vec3(0.78, 0.84, 0.84), vec3(1.0, 0.95, 0.84), recovery);
  color = mix(color, cloudColor, cloudBand * 0.34);

  float haze = pow(1.0 - clamp(abs(dir.y) * 2.5, 0.0, 1.0), 4.0);
  color += vec3(0.08, 0.07, 0.04) * haze * (0.35 + recovery * 0.4);
  gl_FragColor = vec4(color, 1.0);
}
`;

const WATER_VERT = /* glsl */ `
uniform float time;
varying vec3 vWorld;
varying float vWave;

void main() {
  vec3 p = position;
  float broad = sin(p.x * 0.075 + time * 0.52) * 0.12;
  broad += sin(p.y * 0.095 - time * 0.38 + p.x * 0.025) * 0.085;
  float detail = sin(p.x * 0.31 + p.y * 0.19 + time * 0.9) * 0.025;
  p.z += broad + detail;
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  vWave = broad + detail;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const WATER_FRAG = /* glsl */ `
uniform float time;
uniform float recovery;
uniform vec3 deepColor;
uniform vec3 liteColor;
varying vec3 vWorld;
varying float vWave;

float oilPatch(vec2 p, vec2 center, vec2 scale) {
  vec2 q = (p - center) / scale;
  float warped = length(q) + sin(q.x * 4.0 + q.y * 3.0 + time * 0.18) * 0.08;
  return 1.0 - smoothstep(0.58, 1.05, warped);
}

void main() {
  vec2 p = vWorld.xz;
  float band1 = sin(p.x * 0.55 + p.y * 0.35 + time * 0.7);
  float band2 = sin(p.x * 0.22 - p.y * 0.61 + time * 0.43);
  float ripple = 0.5 + 0.25 * band1 + 0.25 * band2;
  float depthFade = smoothstep(-25.0, 18.0, p.y);
  vec3 cleanWater = mix(deepColor, liteColor, ripple * 0.54 + depthFade * 0.12 + vWave * 0.3);
  cleanWater = mix(cleanWater, cleanWater * 1.18 + vec3(0.015, 0.055, 0.06), recovery * 0.78);

  float foamBands = sin(p.x * 0.82 + p.y * 0.22 + time * 0.8);
  foamBands *= sin(p.x * 0.19 - p.y * 1.05 - time * 0.46);
  float foam = smoothstep(0.78, 0.96, foamBands) * 0.14;

  float oilMask = max(
    oilPatch(p, vec2(-11.0, -4.0), vec2(9.5, 4.4)),
    max(
      oilPatch(p, vec2(15.0, -13.0), vec2(11.0, 5.0)),
      oilPatch(p, vec2(-22.0, -19.0), vec2(13.0, 6.2))
    )
  );
  oilMask *= 1.0 - recovery * 0.88;
  float iridescence = 0.5 + 0.5 * sin(p.x * 0.42 + p.y * 0.36 + time * 0.24);
  vec3 oilColor = mix(vec3(0.055, 0.045, 0.07), vec3(0.15, 0.27, 0.22), iridescence);
  oilColor = mix(oilColor, vec3(0.24, 0.11, 0.27), 0.5 + 0.5 * sin(p.y * 0.3 - p.x * 0.25));

  vec3 color = mix(cleanWater, oilColor, oilMask * 0.82);
  color += foam * mix(vec3(0.62, 0.76, 0.77), vec3(0.86, 0.96, 0.91), recovery);

  // Little drifting wave crests instead of point sparkles: sharpened sine
  // ridges, broken into short wavelets by a slower cross-wave and scrolled
  // with time, so they read as miniature moving waves rather than specks.
  float c1r = pow(max(0.0, sin(p.x * 0.9 + p.y * 0.35 + time * 0.9)), 26.0);
  float c1seg = smoothstep(0.35, 0.85, sin(p.x * 0.6 - p.y * 0.9 - time * 0.5) * 0.5 + 0.5);
  float c2r = pow(max(0.0, sin(p.x * 0.4 - p.y * 1.1 - time * 0.7)), 26.0);
  float c2seg = smoothstep(0.35, 0.85, sin(p.x * 1.1 + p.y * 0.5 + time * 0.4) * 0.5 + 0.5);
  float crests = c1r * c1seg + c2r * c2seg * 0.85;
  color += crests * mix(vec3(0.7, 0.82, 0.85), vec3(0.92, 0.98, 0.95), recovery)
    * (0.28 + recovery * 0.35);
  gl_FragColor = vec4(color, 1.0);
}
`;

const COAST_WINDOW_FRAG = /* glsl */ `
uniform float time;
uniform float recovery;
varying vec2 vUv;
void main() {
  float horizon = smoothstep(0.39, 0.42, vUv.y);
  vec3 sea = mix(vec3(0.08, 0.31, 0.39), vec3(0.18, 0.56, 0.61), recovery);
  float ripple = sin(vUv.x * 62.0 + time * 0.35) * sin(vUv.y * 90.0 - time * 0.22);
  sea += ripple * 0.012;
  vec3 skyLow = mix(vec3(0.68, 0.77, 0.76), vec3(0.96, 0.78, 0.5), recovery * 0.55);
  vec3 skyHigh = vec3(0.42, 0.67, 0.76);
  vec3 sky = mix(skyLow, skyHigh, smoothstep(0.4, 1.0, vUv.y));
  float cloud = smoothstep(0.6, 0.72, sin(vUv.x * 13.0 + time * 0.02) * 0.25 + sin(vUv.x * 28.0 - time * 0.03) * 0.2 + vUv.y * 0.55);
  sky = mix(sky, vec3(0.93, 0.91, 0.82), cloud * 0.28);
  gl_FragColor = vec4(mix(sea, sky, horizon), 1.0);
}
`;

const SIMPLE_UV_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WATER_RIPPLE_FRAG = /* glsl */ `
uniform float time;
uniform float recovery;
varying vec2 vUv;
void main() {
  vec2 q = (vUv - 0.5) * vec2(1.0, 0.78);
  float radius = length(q);
  float angle = atan(q.y, q.x);
  float breakup = 0.62 + 0.38 * sin(angle * 7.0 + time * 0.45);
  float ringA = 1.0 - smoothstep(0.008, 0.018, abs(radius - 0.205));
  float ringB = 1.0 - smoothstep(0.007, 0.016, abs(radius - 0.315));
  float ringC = 1.0 - smoothstep(0.006, 0.014, abs(radius - 0.415));
  float ring = (ringA * 0.8 + ringB * 0.55 + ringC * 0.3) * breakup;
  vec3 color = mix(vec3(0.28, 0.62, 0.68), vec3(0.76, 0.91, 0.84), recovery);
  gl_FragColor = vec4(color, ring * (0.12 + recovery * 0.05));
}
`;

function materialKit() {
  return {
    rescue: new THREE.MeshStandardMaterial({ color: 0x2a9aa0, roughness: 0.62, metalness: 0.08 }),
    rescueDark: new THREE.MeshStandardMaterial({ color: 0x164e56, roughness: 0.82 }),
    safety: new THREE.MeshStandardMaterial({ color: 0xf17832, roughness: 0.7 }),
    safetyLight: new THREE.MeshStandardMaterial({ color: 0xffc45e, roughness: 0.66 }),
    canvas: new THREE.MeshStandardMaterial({ color: 0xd9c5a4, roughness: 0.96, side: THREE.DoubleSide }),
    canvasShadow: new THREE.MeshStandardMaterial({ color: 0xa89170, roughness: 0.98, side: THREE.DoubleSide }),
    white: new THREE.MeshStandardMaterial({ color: 0xe9eee6, roughness: 0.78 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x163036, roughness: 0.88 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x536a6a, roughness: 0.48, metalness: 0.55 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x172024, roughness: 0.94 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x876746, roughness: 0.88 }),
    sand: new THREE.MeshStandardMaterial({ color: 0xbba46f, roughness: 1 }),
    wetSand: new THREE.MeshStandardMaterial({ color: 0x756f55, roughness: 0.96 }),
    rope: new THREE.MeshStandardMaterial({ color: 0xd2bd7c, roughness: 0.92 }),
    canvasSeam: new THREE.MeshStandardMaterial({ color: 0x786b56, roughness: 0.94 }),
    label: new THREE.MeshStandardMaterial({ color: 0xdde7d9, roughness: 0.9 }),
    sorbent: new THREE.MeshStandardMaterial({ color: 0xa8b29c, roughness: 0.98 }),
    rock: new THREE.MeshStandardMaterial({ color: 0x536d69, roughness: 0.98, flatShading: true }),
    rockLight: new THREE.MeshStandardMaterial({ color: 0x71857d, roughness: 0.98, flatShading: true }),
    foliage: new THREE.MeshStandardMaterial({ color: 0x3d6d58, roughness: 0.94, flatShading: true }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x9bd8da,
      roughness: 0.18,
      metalness: 0,
      transmission: 0.3,
      transparent: true,
      opacity: 0.72,
      thickness: 0.25,
    }),
    lamp: new THREE.MeshStandardMaterial({
      color: 0xffefbd,
      emissive: 0xffc86a,
      emissiveIntensity: 2.2,
      roughness: 0.38,
    }),
  };
}

function mesh(geometry, material, name) {
  const result = new THREE.Mesh(geometry, material);
  result.name = name;
  return result;
}

function disposeObject(root) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  root.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
    objectMaterials.filter(Boolean).forEach((material) => {
      materials.add(material);
      Object.values(material).forEach((value) => {
        if (value?.isTexture) textures.add(value);
      });
      Object.values(material.uniforms || {}).forEach((uniform) => {
        if (uniform?.value?.isTexture) textures.add(uniform.value);
      });
    });
  });
  textures.forEach((texture) => texture.dispose());
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}

function disposeGeometryOnly(root) {
  root.traverse((object) => object.geometry?.dispose?.());
}

function fitCleanupVessel(model) {
  model.updateMatrixWorld(true);
  const initialBox = new THREE.Box3().setFromObject(model);
  const initialSize = initialBox.getSize(new THREE.Vector3());
  const scale = 8.2 / Math.max(initialSize.x, initialSize.z, 0.001);
  model.scale.setScalar(scale);
  model.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(model);
  const center = box.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.y -= box.min.y;
  model.position.z -= center.z;
  model.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    const source = object.material;
    const list = Array.isArray(source) ? source : [source];
    list.forEach((material) => {
      if (!material) return;
      material.envMapIntensity = 0.8;
      material.needsUpdate = true;
    });
  });
}

function createSky(group, {
  zenith = 0x71c6f0,
  horizon = 0xffefce,
  recoveryHorizon = 0xffd39b,
  radius = 80,
} = {}) {
  const uniforms = {
    time: { value: 0 },
    recovery: { value: 0 },
    zenithColor: { value: new THREE.Color(zenith) },
    horizonColor: { value: new THREE.Color(horizon) },
    recoveryHorizon: { value: new THREE.Color(recoveryHorizon) },
  };
  const sky = mesh(
    new THREE.SphereGeometry(radius, 32, 16),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }),
    'layer-far-sky',
  );
  group.add(sky);
  return uniforms;
}

function createFacetedRock(material, position, scale, rotation = 0) {
  const rock = mesh(new THREE.DodecahedronGeometry(1, 0), material, 'coast-rock');
  rock.position.copy(position);
  rock.scale.copy(scale);
  rock.rotation.set(0.2, rotation, -0.08);
  return rock;
}

function createShoreBand(material, {
  front = -42.5,
  depth = 10,
  y = 0.02,
  phase = 0,
  name = 'shore-band',
} = {}) {
  const segments = 28;
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const x = THREE.MathUtils.lerp(-52, 52, t);
    const edge = front + Math.sin(x * 0.17 + phase) * 0.8 + Math.sin(x * 0.055 - phase) * 1.15;
    positions.push(x, y, edge, x, y + 0.18, edge - depth);
    uvs.push(t, 0, t, 1);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return mesh(geometry, material, name);
}

function createShoreCleanupKit(materials) {
  const root = new THREE.Group();
  root.name = 'shore-cleanup-detail-kit';

  const grassGeometry = new THREE.ConeGeometry(0.22, 0.86, 3);
  const grass = new THREE.InstancedMesh(grassGeometry, materials.foliage, 26);
  grass.name = 'dune-grass-clumps';
  const grassDummy = new THREE.Object3D();
  for (let i = 0; i < grass.count; i++) {
    const x = -45 + ((i * 17) % 90);
    grassDummy.position.set(x, 0.75 + (i % 3) * 0.08, -46.2 - (i % 4) * 1.25);
    grassDummy.rotation.set((i % 2) * 0.08, i * 1.37, (i % 3 - 1) * 0.08);
    grassDummy.scale.set(0.75 + (i % 4) * 0.12, 0.8 + (i % 5) * 0.08, 0.7);
    grassDummy.updateMatrix();
    grass.setMatrixAt(i, grassDummy.matrix);
  }
  grass.instanceMatrix.needsUpdate = true;
  root.add(grass);

  const driftGeometry = new THREE.CylinderGeometry(0.09, 0.13, 2.1, 7);
  const driftwood = new THREE.InstancedMesh(driftGeometry, materials.wood, 9);
  driftwood.name = 'shore-driftwood';
  const driftDummy = new THREE.Object3D();
  for (let i = 0; i < driftwood.count; i++) {
    driftDummy.position.set(-39 + i * 9.1, 0.32, -43.7 - (i % 3) * 0.65);
    driftDummy.rotation.set(Math.PI / 2 + (i % 2) * 0.12, i * 0.53, 0.35 + (i % 4) * 0.25);
    driftDummy.scale.setScalar(0.7 + (i % 3) * 0.14);
    driftDummy.updateMatrix();
    driftwood.setMatrixAt(i, driftDummy.matrix);
  }
  driftwood.instanceMatrix.needsUpdate = true;
  root.add(driftwood);

  // Sorbent bales and sealed drums make the distant shore read as an active
  // cleanup staging area, not an empty scenic backdrop.
  const baleGeometry = new THREE.BoxGeometry(1.45, 0.72, 0.85, 2, 1, 1);
  for (let i = 0; i < 4; i++) {
    const bale = mesh(baleGeometry, materials.sorbent, 'sorbent-bale');
    bale.position.set(10.5 + (i % 2) * 1.55, 0.55 + Math.floor(i / 2) * 0.75, -44.8);
    bale.rotation.y = (i % 2 ? -1 : 1) * 0.08;
    const strap = mesh(new THREE.BoxGeometry(0.16, 0.78, 0.9), materials.rescueDark, 'sorbent-bale-strap');
    strap.position.copy(bale.position);
    strap.position.z += 0.02;
    strap.rotation.copy(bale.rotation);
    root.add(bale, strap);
  }

  const drumGeometry = new THREE.CylinderGeometry(0.42, 0.42, 0.95, 10);
  const drums = new THREE.InstancedMesh(drumGeometry, materials.rescue, 4);
  drums.name = 'sealed-recovery-drums';
  const drumDummy = new THREE.Object3D();
  for (let i = 0; i < drums.count; i++) {
    drumDummy.position.set(17.8 + (i % 2) * 0.95, 0.62 + Math.floor(i / 2) * 0.95, -45.2);
    drumDummy.rotation.set(0, i * 0.35, 0);
    drumDummy.updateMatrix();
    drums.setMatrixAt(i, drumDummy.matrix);
  }
  drums.instanceMatrix.needsUpdate = true;
  root.add(drums);

  // A short timber service pier supplies scale and another depth plane.
  const pier = new THREE.Group();
  pier.name = 'shore-service-pier';
  pier.position.set(-10.5, 0.35, -39.5);
  const deck = mesh(new THREE.BoxGeometry(3.0, 0.3, 8.5), materials.wood, 'pier-deck');
  pier.add(deck);
  const postGeometry = new THREE.CylinderGeometry(0.16, 0.2, 2.4, 7);
  const posts = new THREE.InstancedMesh(postGeometry, materials.wood, 8);
  posts.name = 'pier-posts';
  const postDummy = new THREE.Object3D();
  for (let i = 0; i < posts.count; i++) {
    postDummy.position.set(i % 2 ? 1.25 : -1.25, -0.85, 3.2 - Math.floor(i / 2) * 2.15);
    postDummy.rotation.set(0, i * 0.13, (i % 2 ? 1 : -1) * 0.04);
    postDummy.updateMatrix();
    posts.setMatrixAt(i, postDummy.matrix);
  }
  posts.instanceMatrix.needsUpdate = true;
  pier.add(posts);
  root.add(pier);

  return root;
}

function createCoastline(materials) {
  const coastline = new THREE.Group();
  coastline.name = 'layer-far-coastline';
  const wetEdge = createShoreBand(materials.wetSand, {
    front: -41.8,
    depth: 1.35,
    y: 0.035,
    phase: 0.3,
    name: 'wet-shore-edge',
  });
  const beach = createShoreBand(materials.sand, {
    front: -42.7,
    depth: 11,
    y: 0.05,
    phase: 0.15,
    name: 'far-beach-strip',
  });
  coastline.add(wetEdge, beach);
  const placements = [
    [-39, 2.5, -48, 10, 5.5, 8],
    [-31, 3.1, -50, 9, 6.4, 8],
    [-21, 1.8, -51, 8, 4.1, 7],
    [20, 1.5, -52, 10, 3.6, 8],
    [31, 2.6, -49, 10, 5.5, 7],
    [41, 3.3, -52, 12, 7.2, 9],
  ];
  placements.forEach(([x, y, z, sx, sy, sz], index) => {
    coastline.add(createFacetedRock(
      index % 2 ? materials.rock : materials.rockLight,
      new THREE.Vector3(x, y, z),
      new THREE.Vector3(sx, sy, sz),
      index * 0.73,
    ));
  });

  // Lighthouse: a readable scale anchor and recovery beacon.
  const lighthouse = new THREE.Group();
  lighthouse.name = 'lighthouse';
  lighthouse.position.set(-25, 6.1, -43);
  const tower = mesh(new THREE.CylinderGeometry(1.05, 1.45, 8.2, 12), materials.white, 'lighthouse-tower');
  const stripe = mesh(new THREE.CylinderGeometry(1.22, 1.28, 1.0, 12), materials.safety, 'lighthouse-stripe');
  stripe.position.y = 0.5;
  const gallery = mesh(new THREE.CylinderGeometry(1.55, 1.55, 0.22, 16), materials.dark, 'lighthouse-gallery');
  gallery.position.y = 4.15;
  const lantern = mesh(new THREE.CylinderGeometry(0.78, 0.78, 0.9, 12), materials.glass, 'lighthouse-lantern');
  lantern.position.y = 4.7;
  const lamp = mesh(new THREE.SphereGeometry(0.28, 10, 8), materials.lamp, 'lighthouse-beacon');
  lamp.position.y = 4.7;
  const roof = mesh(new THREE.ConeGeometry(1.2, 1.1, 12), materials.safety, 'lighthouse-roof');
  roof.position.y = 5.7;
  lighthouse.add(tower, stripe, gallery, lantern, lamp, roof);
  coastline.add(lighthouse);

  // Rescue camp silhouettes on the opposite shoreline.
  const camp = new THREE.Group();
  camp.name = 'shore-response-camp';
  camp.position.set(27, 1.1, -42);
  for (let i = 0; i < 3; i++) {
    const tent = mesh(new THREE.ConeGeometry(2.2 - i * 0.18, 2.7, 4), i === 1 ? materials.safety : materials.canvas, 'shore-tent');
    tent.position.set((i - 1) * 4.0, 1.35, i * 0.75);
    tent.rotation.y = Math.PI * 0.25;
    camp.add(tent);
  }
  const mast = mesh(new THREE.CylinderGeometry(0.06, 0.06, 5.5, 6), materials.metal, 'camp-radio-mast');
  mast.position.set(5.2, 2.8, 0);
  const flag = mesh(new THREE.PlaneGeometry(1.5, 0.65), materials.safety, 'camp-flag');
  flag.position.set(5.95, 5.1, 0);
  camp.add(mast, flag);
  coastline.add(camp);

  const cleanupKit = createShoreCleanupKit(materials);
  coastline.add(cleanupKit);

  return { root: coastline, lighthouseLamp: lamp, campFlag: flag, pier: cleanupKit.getObjectByName('shore-service-pier') };
}

function createCloudLayers(materials) {
  const root = new THREE.Group();
  root.name = 'layer-mid-clouds';
  const cloudMaterial = materials.white.clone();
  cloudMaterial.transparent = true;
  cloudMaterial.opacity = 0.42;
  cloudMaterial.depthWrite = false;
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const clusters = [];
  const placements = [
    [-31, 17, -39, 6.2],
    [-9, 21, -48, 4.8],
    [18, 18.5, -43, 6.7],
    [38, 23, -56, 5.5],
  ];
  placements.forEach(([x, y, z, scale], index) => {
    const cluster = new THREE.Group();
    cluster.name = 'cloud-cluster';
    for (let i = 0; i < 5; i++) {
      const puff = mesh(geometry, cloudMaterial, 'cloud-puff');
      puff.position.set((i - 2) * 0.75, Math.sin(i * 1.9) * 0.25, (i % 2) * 0.2);
      puff.scale.set(1.2 + (i % 2) * 0.4, 0.55 + (i % 3) * 0.08, 0.75);
      cluster.add(puff);
    }
    cluster.position.set(x, y, z);
    cluster.scale.setScalar(scale);
    cluster.userData.baseX = x;
    cluster.userData.phase = index * 1.7;
    root.add(cluster);
    clusters.push(cluster);
  });
  return { root, clusters };
}

function createBirdFlock() {
  const root = new THREE.Group();
  root.name = 'layer-motion-gulls';
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-0.35, 0, 0),
    new THREE.Vector3(0, 0.16, 0),
    new THREE.Vector3(0.35, 0, 0),
  ]);
  const material = new THREE.LineBasicMaterial({ color: 0xe9f4ed, transparent: true, opacity: 0.72 });
  const birds = [];
  for (let i = 0; i < 8; i++) {
    const bird = new THREE.Line(geometry, material);
    bird.name = 'distant-gull';
    bird.position.set((i - 3.5) * 2.2, Math.sin(i * 1.7) * 0.8, (i % 3) * -1.1);
    bird.scale.setScalar(0.8 + (i % 3) * 0.22);
    root.add(bird);
    birds.push(bird);
  }
  root.position.set(10, 13.5, -34);
  return { root, birds, material, geometry };
}

function createProceduralSkimmer(materials) {
  const root = new THREE.Group();
  root.name = 'cleanup-skimmer-fallback';
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-3.8, -0.65);
  hullShape.lineTo(3.7, -0.45);
  hullShape.lineTo(4.6, 0.15);
  hullShape.lineTo(2.7, 0.72);
  hullShape.lineTo(-3.4, 0.72);
  hullShape.closePath();
  const hull = mesh(
    new THREE.ExtrudeGeometry(hullShape, { depth: 1.8, bevelEnabled: true, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 1 }),
    materials.rescueDark,
    'skimmer-hull',
  );
  hull.rotation.x = Math.PI / 2;
  hull.position.z = -0.9;
  root.add(hull);
  const deck = mesh(new THREE.BoxGeometry(5.8, 0.24, 1.65), materials.white, 'skimmer-deck');
  deck.position.set(-0.3, 0.75, 0);
  const cabin = mesh(new THREE.BoxGeometry(2.1, 1.35, 1.45), materials.white, 'skimmer-cabin');
  cabin.position.set(0.8, 1.5, 0);
  const window = mesh(new THREE.BoxGeometry(1.4, 0.55, 1.49), materials.glass, 'skimmer-window');
  window.position.set(1.25, 1.65, 0);
  const roof = mesh(new THREE.BoxGeometry(2.45, 0.18, 1.75), materials.safety, 'skimmer-roof');
  roof.position.set(0.8, 2.25, 0);
  const mast = mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.2, 6), materials.metal, 'skimmer-mast');
  mast.position.set(0.5, 3.0, 0);
  const radar = mesh(new THREE.BoxGeometry(1.2, 0.08, 0.18), materials.safetyLight, 'skimmer-radar');
  radar.position.set(0.5, 4.05, 0);
  root.add(deck, cabin, window, roof, mast, radar);
  root.scale.setScalar(0.82);
  return root;
}

function createFloatingDebris(materials) {
  const root = new THREE.Group();
  root.name = 'layer-near-floating-debris';
  const geometry = new THREE.BoxGeometry(0.5, 0.06, 0.18);
  const debris = new THREE.InstancedMesh(geometry, materials.wood, 9);
  debris.name = 'floating-driftwood';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < debris.count; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    dummy.position.set(side * (8 + (i % 5) * 4), 0.16, 6 - Math.floor(i / 2) * 5.2);
    dummy.rotation.set(0, i * 1.31, (i % 3 - 1) * 0.12);
    dummy.scale.set(0.65 + (i % 4) * 0.17, 1, 0.8 + (i % 2) * 0.4);
    dummy.updateMatrix();
    debris.setMatrixAt(i, dummy.matrix);
  }
  debris.instanceMatrix.needsUpdate = true;
  root.add(debris);

  const padGeometry = new THREE.BoxGeometry(0.58, 0.028, 0.34);
  const pads = new THREE.InstancedMesh(padGeometry, materials.sorbent, 4);
  pads.name = 'floating-sorbent-pads';
  for (let i = 0; i < pads.count; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    dummy.position.set(side * (13 + (i % 2) * 7), 0.13, -6 - Math.floor(i / 2) * 8.5);
    dummy.rotation.set(0, i * 0.91, (i % 2 ? 1 : -1) * 0.04);
    dummy.scale.set(0.8 + (i % 3) * 0.16, 1, 0.78 + (i % 2) * 0.16);
    dummy.updateMatrix();
    pads.setMatrixAt(i, dummy.matrix);
  }
  pads.instanceMatrix.needsUpdate = true;
  root.add(pads);
  return root;
}

function createBuoyRipples() {
  const uniforms = {
    time: { value: 0 },
    recovery: { value: 0 },
  };
  const ripples = mesh(
    new THREE.PlaneGeometry(11, 11),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: SIMPLE_UV_VERT,
      fragmentShader: WATER_RIPPLE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    'buoy-water-ripples',
  );
  ripples.rotation.x = -Math.PI / 2;
  ripples.position.y = 0.12;
  ripples.renderOrder = 2;
  return { root: ripples, uniforms };
}

function createTentRibs(materials) {
  const root = new THREE.Group();
  root.name = 'tent-structure';
  const ribs = [];
  for (let z = -8; z <= 6; z += 3.5) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-7.2, 0.2, z),
      new THREE.Vector3(-6.2, 4.8, z),
      new THREE.Vector3(0, 7.4, z),
      new THREE.Vector3(6.2, 4.8, z),
      new THREE.Vector3(7.2, 0.2, z),
    ]);
    const rib = mesh(new THREE.TubeGeometry(curve, 32, 0.075, 6, false), materials.metal, 'tent-rib');
    root.add(rib);
    ribs.push(rib);
  }
  for (const [x, y] of [[-7.15, 0.35], [7.15, 0.35], [0, 7.35]]) {
    const rail = mesh(new THREE.CylinderGeometry(0.065, 0.065, 14, 6), materials.metal, 'tent-longitudinal-rail');
    rail.position.set(x, y, -1);
    rail.rotation.x = Math.PI / 2;
    root.add(rail);
  }
  return { root, ribs };
}

function createTentCanvasDetails(materials) {
  const root = new THREE.Group();
  root.name = 'tent-canvas-construction-details';
  const verticalGeometry = new THREE.BoxGeometry(0.055, 6.8, 0.13);
  const verticalSeams = new THREE.InstancedMesh(verticalGeometry, materials.canvasSeam, 10);
  verticalSeams.name = 'canvas-vertical-seams';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < verticalSeams.count; i++) {
    const right = i >= 5;
    dummy.position.set(right ? 7.02 : -7.02, 3.65, -7 + (i % 5) * 3.3);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    verticalSeams.setMatrixAt(i, dummy.matrix);
  }
  verticalSeams.instanceMatrix.needsUpdate = true;
  root.add(verticalSeams);

  const tieGeometry = new THREE.BoxGeometry(0.16, 0.22, 0.42);
  const ties = new THREE.InstancedMesh(tieGeometry, materials.rescueDark, 16);
  ties.name = 'canvas-rib-fasteners';
  for (let i = 0; i < ties.count; i++) {
    const right = i % 2 === 0;
    dummy.position.set(right ? 6.92 : -6.92, 2.05 + (i % 4) * 0.95, -7 + Math.floor(i / 4) * 4.1);
    dummy.rotation.set(0, 0, right ? -0.12 : 0.12);
    dummy.updateMatrix();
    ties.setMatrixAt(i, dummy.matrix);
  }
  ties.instanceMatrix.needsUpdate = true;
  root.add(ties);

  const patchGeometry = new THREE.PlaneGeometry(1.65, 1.05);
  const patchA = mesh(patchGeometry, materials.canvas, 'canvas-repair-patch');
  patchA.position.set(-6.99, 3.25, 2.5);
  patchA.rotation.y = Math.PI / 2;
  patchA.rotation.z = -0.08;
  const patchB = mesh(patchGeometry, materials.canvasShadow, 'canvas-repair-patch');
  patchB.position.set(6.99, 4.35, -2.6);
  patchB.rotation.y = -Math.PI / 2;
  patchB.rotation.z = 0.12;
  patchB.scale.set(0.72, 0.72, 1);
  root.add(patchA, patchB);
  return root;
}

function createToteGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-0.48, -0.3);
  shape.lineTo(0.48, -0.3);
  shape.lineTo(0.43, 0.31);
  shape.lineTo(-0.43, 0.31);
  shape.closePath();
  const handle = new THREE.Path();
  handle.moveTo(-0.18, 0.07);
  handle.lineTo(0.18, 0.07);
  handle.lineTo(0.16, 0.18);
  handle.lineTo(-0.16, 0.18);
  handle.closePath();
  shape.holes.push(handle);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.72,
    bevelEnabled: true,
    bevelSegments: 1,
    bevelSize: 0.035,
    bevelThickness: 0.035,
  });
  geometry.translate(0, 0, -0.36);
  return geometry;
}

function createSupplyShelf(materials, x, z, mirror = 1) {
  const root = new THREE.Group();
  root.name = 'field-supply-shelf';
  root.position.set(x, 0, z);
  root.rotation.y = mirror < 0 ? 0.15 : -0.15;
  const postGeometry = new THREE.BoxGeometry(0.12, 4.4, 0.12);
  const shelfGeometry = new THREE.BoxGeometry(2.8, 0.12, 1.05);
  for (const px of [-1.3, 1.3]) {
    const post = mesh(postGeometry, materials.metal, 'shelf-post');
    post.position.set(px, 2.2, 0);
    root.add(post);
  }
  for (const y of [0.35, 1.55, 2.75, 4.05]) {
    const shelf = mesh(shelfGeometry, materials.metal, 'shelf-deck');
    shelf.position.y = y;
    root.add(shelf);
  }
  const braceGeometry = new THREE.BoxGeometry(2.82, 0.08, 0.1);
  const braceA = mesh(braceGeometry, materials.metal, 'shelf-cross-brace');
  braceA.position.set(0, 2.15, 0.5);
  braceA.rotation.z = 0.9;
  const braceB = braceA.clone();
  braceB.rotation.z = -0.9;
  root.add(braceA, braceB);

  const toteGeometry = createToteGeometry();
  const toteLayout = mirror > 0
    ? [[-0.62, 0.74, 0.03], [0.62, 0.74, -0.04], [-0.48, 1.94, -0.02], [0.62, 3.13, 0.04]]
    : [[0.58, 0.74, -0.02], [-0.62, 1.94, 0.05], [0.58, 3.13, -0.05]];
  toteLayout.forEach(([tx, ty, turn], index) => {
    const tote = mesh(toteGeometry, index % 2 ? materials.rescue : materials.safety, 'handled-supply-tote');
    tote.position.set(tx, ty, 0);
    tote.rotation.y = turn;
    root.add(tote);
    if (index < 2) {
      const label = mesh(new THREE.PlaneGeometry(0.34, 0.16), materials.label, 'supply-tote-label');
      label.position.set(tx, ty - 0.08, 0.405);
      label.rotation.y = turn;
      root.add(label);
    }
  });

  if (mirror < 0) {
    const canisterGeometry = new THREE.CylinderGeometry(0.25, 0.29, 0.68, 10);
    for (let i = 0; i < 3; i++) {
      const canister = mesh(canisterGeometry, i === 1 ? materials.sorbent : materials.rescueDark, 'soap-canister');
      canister.position.set(-0.75 + i * 0.72, 0.76, 0.02);
      const cap = mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.1, 8), materials.safetyLight, 'soap-canister-cap');
      cap.position.copy(canister.position);
      cap.position.y += 0.39;
      root.add(canister, cap);
    }
  } else {
    const rolledPad = mesh(new THREE.CylinderGeometry(0.31, 0.31, 1.4, 12), materials.sorbent, 'rolled-sorbent-pad');
    rolledPad.rotation.z = Math.PI / 2;
    rolledPad.position.set(0.1, 3.24, 0);
    root.add(rolledPad);
  }
  return root;
}

function createRecoveryBoard(materials) {
  const root = new THREE.Group();
  root.name = 'recovery-board';
  const board = mesh(new THREE.BoxGeometry(4.4, 2.6, 0.15), materials.wood, 'release-wall-board');
  root.add(board);
  const cardGeometry = new THREE.PlaneGeometry(0.7, 0.85);
  const cards = new THREE.InstancedMesh(cardGeometry, materials.label, 8);
  cards.name = 'release-cards';
  const photoGeometry = new THREE.PlaneGeometry(0.52, 0.42);
  const photos = new THREE.InstancedMesh(photoGeometry, materials.rescueDark, 8);
  photos.name = 'release-card-photos';
  const pinGeometry = new THREE.SphereGeometry(0.055, 7, 5);
  const pins = new THREE.InstancedMesh(pinGeometry, materials.safety, 8);
  pins.name = 'release-card-pins';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 8; i++) {
    const x = -1.55 + (i % 4) * 1.02;
    const y = 0.55 - Math.floor(i / 4) * 1.12;
    const turn = (i % 3 - 1) * 0.07;
    dummy.position.set(x, y, 0.085);
    dummy.rotation.set(0, 0, turn);
    dummy.updateMatrix();
    cards.setMatrixAt(i, dummy.matrix);
    cards.setColorAt(i, new THREE.Color(i % 3 === 0 ? 0xf1bd63 : 0xd8dfd1));
    dummy.position.set(x, y + 0.08, 0.098);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    photos.setMatrixAt(i, dummy.matrix);
    photos.setColorAt(i, new THREE.Color(i % 2 ? 0x245d62 : 0x394c46));
    dummy.position.set(x, y + 0.32, 0.12);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    pins.setMatrixAt(i, dummy.matrix);
  }
  cards.instanceMatrix.needsUpdate = true;
  cards.instanceColor.needsUpdate = true;
  photos.instanceMatrix.needsUpdate = true;
  photos.instanceColor.needsUpdate = true;
  pins.instanceMatrix.needsUpdate = true;
  root.add(cards, photos, pins);
  return root;
}

function createHangingLamp(materials, x, y, z) {
  const root = new THREE.Group();
  root.name = 'hanging-field-lamp';
  root.position.set(x, y, z);
  const cable = mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 6), materials.rubber, 'lamp-cable');
  cable.position.y = 1.1;
  const shade = mesh(new THREE.ConeGeometry(0.58, 0.48, 12, 1, true), materials.rescueDark, 'lamp-shade');
  shade.rotation.x = Math.PI;
  const bulb = mesh(new THREE.SphereGeometry(0.19, 10, 7), materials.lamp, 'lamp-bulb');
  bulb.position.y = -0.22;
  root.add(cable, shade, bulb);
  return { root, bulb };
}

function createWallHoseReel(materials) {
  const root = new THREE.Group();
  root.name = 'mounted-wash-hose-reel';
  root.position.set(5.95, 3.35, -6.95);
  root.rotation.y = -0.18;
  const coil = mesh(new THREE.TorusGeometry(0.72, 0.105, 9, 28), materials.rescueDark, 'hose-coil');
  const hub = mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.34, 10), materials.metal, 'hose-reel-hub');
  hub.rotation.x = Math.PI / 2;
  const plate = mesh(new THREE.BoxGeometry(1.82, 1.82, 0.12), materials.canvasSeam, 'hose-reel-wall-plate');
  plate.position.z = -0.18;
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.55, -0.45, 0),
    new THREE.Vector3(0.85, -1.1, 0.08),
    new THREE.Vector3(0.5, -2.15, 0.12),
    new THREE.Vector3(1.0, -3.05, 0.18),
  ]);
  const tail = mesh(new THREE.TubeGeometry(curve, 18, 0.065, 7, false), materials.rubber, 'wash-hose-tail');
  const nozzle = mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.58, 8), materials.safetyLight, 'hose-nozzle');
  nozzle.position.set(1.0, -3.25, 0.18);
  nozzle.rotation.z = -0.45;
  root.add(plate, coil, hub, tail, nozzle);
  return root;
}

function createWashStationDetails(materials, tableTopY) {
  const root = new THREE.Group();
  root.name = 'wash-table-functional-details';
  const rim = mesh(new THREE.TorusGeometry(1.43, 0.038, 8, 48), materials.rescue, 'wash-pad-rim');
  rim.rotation.x = Math.PI / 2;
  rim.position.y = tableTopY + 0.095;
  root.add(rim);

  const drain = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.025, 18), materials.metal, 'wash-pad-drain');
  drain.position.set(0.72, tableTopY + 0.095, 0.47);
  root.add(drain);
  const holeGeometry = new THREE.CylinderGeometry(0.026, 0.026, 0.035, 6);
  const holes = new THREE.InstancedMesh(holeGeometry, materials.rubber, 7);
  holes.name = 'drain-holes';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < holes.count; i++) {
    const angle = (i / holes.count) * Math.PI * 2;
    const radius = i === 0 ? 0 : 0.12;
    dummy.position.set(0.72 + Math.cos(angle) * radius, tableTopY + 0.115, 0.47 + Math.sin(angle) * radius);
    dummy.updateMatrix();
    holes.setMatrixAt(i, dummy.matrix);
  }
  holes.instanceMatrix.needsUpdate = true;
  root.add(holes);

  const recoveryTank = mesh(new THREE.CylinderGeometry(0.72, 0.82, 1.25, 12), materials.rescueDark, 'under-table-recovery-tank');
  recoveryTank.position.set(-0.15, 0.73, -0.1);
  const tankBand = mesh(new THREE.TorusGeometry(0.77, 0.055, 7, 24), materials.metal, 'recovery-tank-band');
  tankBand.rotation.x = Math.PI / 2;
  tankBand.position.set(-0.15, 0.84, -0.1);
  root.add(recoveryTank, tankBand);

  const pedalBase = mesh(new THREE.BoxGeometry(0.72, 0.14, 0.48), materials.metal, 'wash-table-foot-pedal');
  pedalBase.position.set(1.05, 0.12, 1.55);
  pedalBase.rotation.y = -0.12;
  const pedalTop = mesh(new THREE.BoxGeometry(0.48, 0.06, 0.24), materials.safety, 'wash-table-foot-pedal-top');
  pedalTop.position.copy(pedalBase.position);
  pedalTop.position.y += 0.1;
  pedalTop.rotation.copy(pedalBase.rotation);
  root.add(pedalBase, pedalTop);
  return root;
}

function createStationCoastalDetails(materials) {
  const root = new THREE.Group();
  root.name = 'station-exterior-coastal-details';
  root.position.z = -9.35;
  const pierDeck = mesh(new THREE.BoxGeometry(4.5, 0.16, 0.52), materials.wood, 'distant-station-pier');
  pierDeck.position.set(-3.4, 1.05, 0);
  root.add(pierDeck);
  const postGeometry = new THREE.CylinderGeometry(0.08, 0.1, 1.7, 6);
  const posts = new THREE.InstancedMesh(postGeometry, materials.wood, 5);
  posts.name = 'distant-station-pier-posts';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < posts.count; i++) {
    dummy.position.set(-5.1 + i * 0.86, 0.45, 0.02);
    dummy.rotation.set(0, i * 0.17, (i % 2 ? 1 : -1) * 0.03);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);
  }
  posts.instanceMatrix.needsUpdate = true;
  root.add(posts);

  const hullShape = new THREE.Shape();
  hullShape.moveTo(-1.2, 0);
  hullShape.lineTo(1.4, 0);
  hullShape.lineTo(0.9, -0.48);
  hullShape.lineTo(-0.8, -0.48);
  hullShape.closePath();
  const skiff = mesh(new THREE.ShapeGeometry(hullShape), materials.rescueDark, 'distant-rescue-skiff');
  skiff.position.set(3.6, 1.2, 0.02);
  const console = mesh(new THREE.BoxGeometry(0.65, 0.5, 0.1), materials.white, 'distant-skiff-console');
  console.position.set(3.85, 1.42, 0.04);
  const beacon = mesh(new THREE.SphereGeometry(0.09, 8, 6), materials.lamp, 'distant-skiff-beacon');
  beacon.position.set(3.85, 1.75, 0.06);
  root.add(skiff, console, beacon);
  return root;
}

function createResponderSilhouette(materials, x, z, scale = 1) {
  const root = new THREE.Group();
  root.name = 'responder-silhouette';
  root.position.set(x, 0.2, z);
  root.scale.setScalar(scale);
  const silhouetteMaterial = materials.rescueDark.clone();
  silhouetteMaterial.transparent = true;
  silhouetteMaterial.opacity = 0.34;
  const body = mesh(new THREE.CapsuleGeometry(0.38, 1.4, 6, 8), silhouetteMaterial, 'responder-body');
  body.position.y = 1.3;
  const head = mesh(new THREE.SphereGeometry(0.34, 10, 7), silhouetteMaterial, 'responder-head');
  head.position.y = 2.55;
  const vest = mesh(new THREE.BoxGeometry(0.86, 0.7, 0.32), materials.safety, 'responder-vest');
  vest.position.set(0, 1.52, 0.18);
  const helmet = mesh(new THREE.SphereGeometry(0.38, 10, 6), materials.rope, 'responder-helmet');
  helmet.position.set(0, 2.68, 0.02);
  helmet.scale.y = 0.48;
  const armGeometry = new THREE.CylinderGeometry(0.1, 0.13, 0.92, 7);
  const leftArm = mesh(armGeometry, silhouetteMaterial, 'responder-arm');
  leftArm.position.set(-0.47, 1.48, 0);
  leftArm.rotation.z = -0.35;
  const rightArm = leftArm.clone();
  rightArm.position.x = 0.47;
  rightArm.rotation.z = 0.48;
  const pack = mesh(new THREE.BoxGeometry(0.72, 0.92, 0.3), materials.rescueDark, 'responder-equipment-pack');
  pack.position.set(0, 1.55, -0.3);
  root.add(body, head, vest, helmet, leftArm, rightArm, pack);
  return root;
}

export function buildOutdoorScene(scene) {
  const group = new THREE.Group();
  group.name = 'outdoor-scene';
  const materials = materialKit();
  const skyUniforms = createSky(group);

  // A soft morning sun; bloom supplies the halo, authored geometry supplies
  // the world around it.
  const sun = mesh(
    new THREE.CircleGeometry(4.6, 32),
    new THREE.MeshBasicMaterial({ color: 0xfff0bf, fog: false }),
    'sun-disc',
  );
  sun.position.set(-24, 26, -58);
  sun.lookAt(0, 4, 14);
  group.add(sun);

  const waterUniforms = {
    time: { value: 0 },
    recovery: { value: 0 },
    deepColor: { value: new THREE.Color(0x155168) },
    liteColor: { value: new THREE.Color(0x4eacc0) },
  };
  const water = mesh(
    new THREE.PlaneGeometry(160, 160, 96, 96),
    new THREE.ShaderMaterial({
      uniforms: waterUniforms,
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      side: THREE.DoubleSide,
    }),
    'layer-play-water',
  );
  water.rotation.x = -Math.PI / 2;
  group.add(water);

  const coastline = createCoastline(materials);
  group.add(coastline.root);

  const clouds = createCloudLayers(materials);
  group.add(clouds.root);

  const buoyRipples = createBuoyRipples();
  group.add(buoyRipples.root);

  let skimmer = createProceduralSkimmer(materials);
  skimmer.position.set(18, 0.8, -27);
  skimmer.rotation.set(0.04, -0.65, 0.02);
  group.add(skimmer);

  let vesselLoadCancelled = false;
  new GLTFLoader().load(cleanupVesselUrl, ({ scene: vesselModel }) => {
    if (vesselLoadCancelled || !group.parent) {
      disposeObject(vesselModel);
      return;
    }
    fitCleanupVessel(vesselModel);
    const authoredVessel = new THREE.Group();
    authoredVessel.name = 'cleanup-skimmer-authored';
    authoredVessel.add(vesselModel);
    authoredVessel.position.copy(skimmer.position);
    authoredVessel.rotation.copy(skimmer.rotation);
    group.add(authoredVessel);
    group.remove(skimmer);
    disposeGeometryOnly(skimmer);
    skimmer = authoredVessel;
  }, undefined, () => {
    // The compact procedural vessel remains a deliberate offline fallback.
  });

  const birds = createBirdFlock();
  group.add(birds.root);

  const debris = createFloatingDebris(materials);
  group.add(debris);

  const priorBackground = scene.background;
  const priorFog = scene.fog;
  const contaminatedFog = new THREE.Color(0xc9dfe0);
  const recoveredFog = new THREE.Color(0xd7ebe1);
  scene.background = new THREE.Color(0xbfe4e8);
  scene.fog = new THREE.FogExp2(contaminatedFog, 0.0115);
  scene.add(group);

  let recoveryTarget = 0;
  let recovery = 0;
  return {
    group,
    subjectBaseY: 0,
    setRecovery(value) {
      recoveryTarget = THREE.MathUtils.clamp(value, 0, 1);
    },
    update(elapsed) {
      recovery += (recoveryTarget - recovery) * 0.035;
      skyUniforms.time.value = elapsed;
      skyUniforms.recovery.value = recovery;
      waterUniforms.time.value = elapsed;
      waterUniforms.recovery.value = recovery;
      buoyRipples.uniforms.time.value = elapsed;
      buoyRipples.uniforms.recovery.value = recovery;
      scene.fog.color.lerpColors(contaminatedFog, recoveredFog, recovery);
      scene.fog.density = THREE.MathUtils.lerp(0.0115, 0.0085, recovery);
      debris.position.y = Math.sin(elapsed * 1.45) * 0.05;
      skimmer.position.y = 0.82 + Math.sin(elapsed * 0.72) * 0.12;
      skimmer.rotation.z = Math.sin(elapsed * 0.72 + 0.4) * 0.025;
      skimmer.position.x = 18 + Math.sin(elapsed * 0.08) * 1.8;
      skimmer.getObjectByName('skimmer-radar')?.rotation.set(0, elapsed * 1.2, 0);
      clouds.clusters.forEach((cloud, index) => {
        cloud.position.x = cloud.userData.baseX + Math.sin(elapsed * 0.025 + cloud.userData.phase) * (2.2 + index * 0.3);
      });
      birds.root.position.x = 10 + Math.sin(elapsed * 0.12) * 12;
      birds.root.position.y = 13.5 + Math.sin(elapsed * 0.42) * 0.6;
      birds.birds.forEach((bird, index) => {
        bird.scale.y = 0.65 + Math.sin(elapsed * 3.2 + index) * 0.35;
      });
      coastline.campFlag.rotation.y = Math.sin(elapsed * 2.1) * 0.16;
      materials.lamp.emissiveIntensity = 1.7 + recovery * 3.2 + Math.sin(elapsed * 1.5) * 0.15;
    },
    dispose() {
      vesselLoadCancelled = true;
      scene.remove(group);
      disposeObject(group);
      scene.background = priorBackground;
      scene.fog = priorFog;
    },
  };
}

export function buildStationScene(scene) {
  const group = new THREE.Group();
  group.name = 'station-scene';
  const materials = materialKit();
  const skyUniforms = createSky(group, {
    zenith: 0xc5b89f,
    horizon: 0xa99a83,
    recoveryHorizon: 0xe1c695,
    radius: 52,
  });

  const floor = mesh(
    new THREE.CircleGeometry(40, 40),
    new THREE.MeshStandardMaterial({ color: 0x657d79, roughness: 0.93 }),
    'station-floor',
  );
  floor.rotation.x = -Math.PI / 2;
  group.add(floor);

  const walkway = mesh(new THREE.PlaneGeometry(5.2, 20), materials.rubber, 'station-walkway');
  walkway.rotation.x = -Math.PI / 2;
  walkway.position.set(0, 0.015, -1.5);
  group.add(walkway);

  const floorPanelGeometry = new THREE.BoxGeometry(2.25, 0.035, 2.4);
  const floorPanels = new THREE.InstancedMesh(floorPanelGeometry, materials.canvasShadow, 6);
  floorPanels.name = 'station-anti-slip-floor-panels';
  const floorDummy = new THREE.Object3D();
  for (let i = 0; i < floorPanels.count; i++) {
    const side = i % 2 ? 1 : -1;
    floorDummy.position.set(side * 4.3, 0.035, 2.8 - Math.floor(i / 2) * 3.2);
    floorDummy.rotation.set(0, side * 0.035, 0);
    floorDummy.updateMatrix();
    floorPanels.setMatrixAt(i, floorDummy.matrix);
  }
  floorPanels.instanceMatrix.needsUpdate = true;
  group.add(floorPanels);

  // A real tent silhouette: ribs, side canvas, and an open coastal view.
  const ribs = createTentRibs(materials);
  group.add(ribs.root);
  const leftCanvas = mesh(new THREE.PlaneGeometry(15, 8), materials.canvasShadow, 'tent-canvas-left');
  leftCanvas.position.set(-7.1, 3.7, -1);
  leftCanvas.rotation.set(0, Math.PI / 2, 0);
  const rightCanvas = leftCanvas.clone();
  rightCanvas.name = 'tent-canvas-right';
  rightCanvas.position.x = 7.1;
  const canvasDetails = createTentCanvasDetails(materials);
  group.add(leftCanvas, rightCanvas, canvasDetails);

  const coastWindowUniforms = { time: { value: 0 }, recovery: { value: 0 } };
  const coastWindow = mesh(
    new THREE.PlaneGeometry(13.2, 8.2),
    new THREE.ShaderMaterial({
      uniforms: coastWindowUniforms,
      vertexShader: SIMPLE_UV_VERT,
      fragmentShader: COAST_WINDOW_FRAG,
      fog: false,
    }),
    'tent-open-coast-view',
  );
  coastWindow.position.set(0, 3.9, -9.65);
  group.add(coastWindow);

  const coastalDetails = createStationCoastalDetails(materials);
  group.add(coastalDetails);

  const flapLeft = mesh(new THREE.PlaneGeometry(4.4, 8.5), materials.canvas, 'tent-flap-left');
  flapLeft.position.set(-5.4, 4.1, -9.25);
  flapLeft.rotation.y = -0.28;
  const flapRight = flapLeft.clone();
  flapRight.name = 'tent-flap-right';
  flapRight.position.x = 5.4;
  flapRight.rotation.y = 0.28;
  group.add(flapLeft, flapRight);

  // Washing table: the stage anchor, now nested in a working field station.
  const TABLE_TOP_M = 0.55;
  const top = mesh(new THREE.CylinderGeometry(1.5, 1.62, 0.26, 28), materials.wood, 'washing-table-top');
  top.position.y = TABLE_TOP_M * WORLD - 0.13;
  group.add(top);
  const padMaterial = new THREE.MeshStandardMaterial({ color: 0x315c58, roughness: 0.94, metalness: 0 });
  const pad = mesh(new THREE.CylinderGeometry(1.42, 1.48, 0.08, 28), padMaterial, 'washing-table-pad');
  pad.position.y = TABLE_TOP_M * WORLD + 0.04;
  group.add(pad);
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const leg = mesh(new THREE.CylinderGeometry(0.14, 0.17, TABLE_TOP_M * WORLD, 10), materials.wood, 'washing-table-leg');
    leg.position.set(x, TABLE_TOP_M * WORLD / 2 - 0.13, z);
    group.add(leg);
  }
  const tableDetails = createWashStationDetails(materials, TABLE_TOP_M * WORLD);
  group.add(tableDetails);

  const shelfLeft = createSupplyShelf(materials, -5.15, -3.7, 1);
  const shelfRight = createSupplyShelf(materials, 5.15, -4.5, -1);
  group.add(shelfLeft, shelfRight);

  const board = createRecoveryBoard(materials);
  board.position.set(-4.2, 4.7, -8.55);
  board.rotation.y = 0.06;
  group.add(board);

  const towelColors = [0xe0d7c5, 0x72aeb6, 0xe0d7c5];
  towelColors.forEach((color, index) => {
    const towel = mesh(
      new THREE.BoxGeometry(1.0, 0.24, 0.75),
      new THREE.MeshStandardMaterial({ color, roughness: 0.96 }),
      'folded-towel',
    );
    towel.position.set(-3.5, 0.14 + index * 0.25, -1.8);
    towel.rotation.y = (index - 1) * 0.18;
    group.add(towel);
  });

  const bucket = mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.7, 16), materials.safety, 'wash-bucket');
  bucket.position.set(3.45, 0.36, -1.8);
  const bucketHandle = mesh(new THREE.TorusGeometry(0.43, 0.035, 6, 20, Math.PI), materials.metal, 'wash-bucket-handle');
  bucketHandle.position.set(3.45, 0.68, -1.8);
  bucketHandle.rotation.x = Math.PI / 2;
  group.add(bucket, bucketHandle);

  const hoseReel = createWallHoseReel(materials);
  group.add(hoseReel);

  const lampA = createHangingLamp(materials, -2.8, 5.7, -1.2);
  const lampB = createHangingLamp(materials, 3.3, 6.1, -3.8);
  group.add(lampA.root, lampB.root);

  const responderA = createResponderSilhouette(materials, -1.8, -9.25, 0.9);
  const responderB = createResponderSilhouette(materials, 2.1, -9.3, 0.78);
  group.add(responderA, responderB);

  const fan = new THREE.Group();
  fan.name = 'ventilation-fan';
  fan.position.set(5.7, 4.9, -7.6);
  const fanHub = mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.4, 10), materials.metal, 'fan-hub');
  fanHub.rotation.x = Math.PI / 2;
  fan.add(fanHub);
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2;
    const blade = mesh(new THREE.BoxGeometry(0.24, 1.15, 0.08), materials.rescue, 'fan-blade');
    blade.position.set(-Math.sin(angle) * 0.55, Math.cos(angle) * 0.55, 0);
    blade.rotation.z = angle;
    fan.add(blade);
  }
  group.add(fan);

  const warmLight = new THREE.PointLight(0xffcf82, 1.8, 15, 2);
  warmLight.name = 'station-practical-light';
  warmLight.position.set(0, 5.8, 0.5);
  group.add(warmLight);

  const priorBackground = scene.background;
  const priorFog = scene.fog;
  scene.background = new THREE.Color(0xcbb99a);
  scene.fog = new THREE.FogExp2(0xb9aa91, 0.017);
  scene.add(group);

  let recoveryTarget = 0;
  let recovery = 0;
  return {
    group,
    subjectBaseY: TABLE_TOP_M * WORLD,
    setRecovery(value) {
      recoveryTarget = THREE.MathUtils.clamp(value, 0, 1);
    },
    update(elapsed) {
      recovery += (recoveryTarget - recovery) * 0.04;
      skyUniforms.time.value = elapsed;
      skyUniforms.recovery.value = recovery;
      coastWindowUniforms.time.value = elapsed;
      coastWindowUniforms.recovery.value = recovery;
      fan.rotation.z = elapsed * 2.4;
      lampA.root.rotation.z = Math.sin(elapsed * 0.75) * 0.025;
      lampB.root.rotation.z = Math.sin(elapsed * 0.68 + 1.5) * 0.02;
      responderA.position.x = -1.8 + Math.sin(elapsed * 0.42) * 0.18;
      responderB.rotation.z = Math.sin(elapsed * 0.55 + 1.1) * 0.035;
      materials.lamp.emissiveIntensity = 2.0 + recovery * 2.6;
      warmLight.intensity = 1.55 + recovery * 1.35;
      flapLeft.rotation.z = Math.sin(elapsed * 0.8) * 0.018;
      flapRight.rotation.z = -Math.sin(elapsed * 0.8 + 0.4) * 0.018;
    },
    dispose() {
      scene.remove(group);
      disposeObject(group);
      scene.background = priorBackground;
      scene.fog = priorFog;
    },
  };
}
