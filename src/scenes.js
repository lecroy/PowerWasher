// Staging for subject jobs. Phase 1 ships the outdoor coastal scene (buoy);
// the rescue-station set arrives with the first animal patient.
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
