// Staging for subject jobs: the outdoor coastal scene (buoy, boats) and the
// rescue-station tent (animal patients). main.js swaps rigs when a patient's
// stage differs from the current one.
import * as THREE from 'three';

const SKY_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 zenithColor;
uniform vec3 horizonColor;
varying vec3 vWorld;
void main() {
  float h = clamp(normalize(vWorld).y * 1.6 + 0.12, 0.0, 1.0);
  gl_FragColor = vec4(mix(horizonColor, zenithColor, pow(h, 0.8)), 1.0);
}
`;

const WATER_VERT = /* glsl */ `
varying vec2 vXZ;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vXZ = world.xz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

// Flat plane with faked ripple shading: two moving sine bands perturb a
// pseudo-normal, lerping between deep and sky-lit water colors.
const WATER_FRAG = /* glsl */ `
uniform float time;
uniform vec3 deepColor;
uniform vec3 liteColor;
varying vec2 vXZ;
void main() {
  float band1 = sin(vXZ.x * 0.55 + vXZ.y * 0.35 + time * 0.7);
  float band2 = sin(vXZ.x * 0.22 - vXZ.y * 0.61 + time * 0.43);
  float ripple = 0.5 + 0.25 * band1 + 0.25 * band2;
  float sparkle = smoothstep(0.965, 1.0, sin(vXZ.x * 2.1 + time * 1.3) * sin(vXZ.y * 1.7 - time * 0.9));
  vec3 color = mix(deepColor, liteColor, ripple * 0.6) + sparkle * 0.1;
  gl_FragColor = vec4(color, 1.0);
}
`;

// The rescue station: a warm tent interior with a washing table front and
// center. All procedural — soft two-tone dome, wood table, towel stack,
// bucket — in the stylized-cute register. The subject sits on the table;
// subjectBaseY tells main.js where the tabletop is (world units).
export function buildStationScene(scene) {
  const group = new THREE.Group();
  group.name = 'station-scene';

  const domeUniforms = {
    zenithColor: { value: new THREE.Color(0xe8d8bd) },   // warm canvas
    horizonColor: { value: new THREE.Color(0xcfbda2) },
  };
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(50, 24, 12),
    new THREE.ShaderMaterial({
      uniforms: domeUniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  group.add(dome);

  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(40, 36),
    new THREE.MeshStandardMaterial({ color: 0x7e938f, roughness: 0.95 }),
  );
  floor.rotation.x = -Math.PI / 2;
  group.add(floor);

  // Washing table: rounded top on four legs. Tabletop at 0.55m.
  const TABLE_TOP_M = 0.55;
  const WORLD = 4; // matches subjectLoader.WORLD_SCALE
  const wood = new THREE.MeshStandardMaterial({ color: 0x8a6d4c, roughness: 0.88 });
  const top = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.62, 0.26, 28), wood);
  top.position.y = TABLE_TOP_M * WORLD - 0.13;
  group.add(top);
  const legMat = new THREE.MeshStandardMaterial({ color: 0x6b5138, roughness: 0.85 });
  for (const [x, z] of [[-1.0, -1.0], [1.0, -1.0], [-1.0, 1.0], [1.0, 1.0]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, TABLE_TOP_M * WORLD, 10), legMat);
    leg.position.set(x, TABLE_TOP_M * WORLD / 2 - 0.13, z);
    group.add(leg);
  }

  // Set dressing: towel stack and a bucket, off to the sides.
  const towelColors = [0xd9d2c2, 0x8fb8c4, 0xd9d2c2];
  towelColors.forEach((color, i) => {
    const towel = new THREE.Mesh(
      new THREE.BoxGeometry(1.0, 0.24, 0.75),
      new THREE.MeshStandardMaterial({ color, roughness: 0.95 }),
    );
    towel.position.set(-3.4, 0.14 + i * 0.25, -2.6);
    towel.rotation.y = (i - 1) * 0.18;
    group.add(towel);
  });
  const bucket = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.34, 0.7, 16),
    new THREE.MeshStandardMaterial({ color: 0xd8574a, roughness: 0.5, metalness: 0.15 }),
  );
  bucket.position.set(3.5, 0.36, -2.2);
  group.add(bucket);

  const priorBackground = scene.background;
  const priorFog = scene.fog;
  scene.background = new THREE.Color(0xdccbaf);
  scene.fog = new THREE.Fog(0xd9c8ac, 26, 58);
  scene.add(group);

  return {
    group,
    subjectBaseY: TABLE_TOP_M * WORLD,
    update() {},
    dispose() {
      scene.remove(group);
      group.traverse((obj) => {
        obj.geometry?.dispose();
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const material of materials) material?.dispose();
      });
      scene.background = priorBackground;
      scene.fog = priorFog;
    },
  };
}

export function buildOutdoorScene(scene) {
  const group = new THREE.Group();
  group.name = 'outdoor-scene';

  const skyUniforms = {
    zenithColor: { value: new THREE.Color(0x71c6f0) },
    horizonColor: { value: new THREE.Color(0xffefce) },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(70, 24, 12),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  group.add(sky);

  // A soft morning sun; bloom supplies the halo.
  const sun = new THREE.Mesh(
    new THREE.CircleGeometry(4.6, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff3d0, fog: false }),
  );
  sun.position.set(-24, 26, -58);
  sun.lookAt(0, 4, 14);
  group.add(sun);

  const waterUniforms = {
    time: { value: 0 },
    deepColor: { value: new THREE.Color(0x2b7f9e) },
    liteColor: { value: new THREE.Color(0x66c0d8) },
  };
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(160, 160),
    new THREE.ShaderMaterial({
      uniforms: waterUniforms,
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
    }),
  );
  water.rotation.x = -Math.PI / 2;
  group.add(water);

  const priorBackground = scene.background;
  const priorFog = scene.fog;
  scene.background = new THREE.Color(0xbfe4f2);
  scene.fog = new THREE.Fog(0xd8ecf4, 28, 68);
  scene.add(group);

  return {
    group,
    subjectBaseY: 0, // subjects float at the waterline
    update(elapsed) {
      waterUniforms.time.value = elapsed;
    },
    dispose() {
      scene.remove(group);
      sky.geometry.dispose();
      sky.material.dispose();
      sun.geometry.dispose();
      sun.material.dispose();
      water.geometry.dispose();
      water.material.dispose();
      scene.background = priorBackground;
      scene.fog = priorFog;
    },
  };
}
