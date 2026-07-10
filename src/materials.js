import * as THREE from 'three';

import mudDiffUrl   from '../assets/textures/grime/mud_cracked_dry_03_diff_1k.jpg?url';
import mudNorUrl     from '../assets/textures/grime/mud_cracked_dry_03_nor_gl_1k.jpg?url';
import mudRoughUrl   from '../assets/textures/grime/mud_cracked_dry_03_rough_1k.jpg?url';
import rustDiffUrl   from '../assets/textures/grime/rusty_metal_02_diff_1k.jpg?url';
import rustNorUrl    from '../assets/textures/grime/rusty_metal_02_nor_gl_1k.jpg?url';
import rustRoughUrl  from '../assets/textures/grime/rusty_metal_02_rough_1k.jpg?url';

const _tLoader = new THREE.TextureLoader();
function _loadTex(url) {
  const t = _tLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Grime themes: each entry pairs a "grime" texture set (shown at wear=0)
// with a "clean" texture set (fully revealed at wear=1). Only one theme is
// active at a time (see getActiveGrimeTheme) — the registry exists so a
// future map/level can add an entry without touching the wear-blend shader
// in getArmoredMaterial() below.
export const GRIME_THEMES = {
  scrapyard: {
    grime: { diff: _loadTex(mudDiffUrl),  nor: _loadTex(mudNorUrl),  rough: _loadTex(mudRoughUrl) },
    clean: { diff: _loadTex(rustDiffUrl), nor: _loadTex(rustNorUrl), rough: _loadTex(rustRoughUrl) },
  },
};

export function getActiveGrimeTheme() {
  return 'scrapyard'; // hardcoded seam — no map-switcher exists yet
}

// One shared material per theme, cached, so texture/shader memory doesn't
// scale with the number of armored chunks on screen. IMPORTANT: this
// material's `wear` uniform and `emissiveIntensity` are shared state — do
// NOT set them directly per-chunk. Use attachWearUpdater() instead, which
// rewrites them immediately before each chunk's own draw call.
const _materialCache = new Map();

export function getArmoredMaterial(themeKey = getActiveGrimeTheme()) {
  if (_materialCache.has(themeKey)) return _materialCache.get(themeKey);

  const theme = GRIME_THEMES[themeKey];
  const material = new THREE.MeshStandardMaterial({
    map: theme.grime.diff,
    normalMap: theme.grime.nor,
    roughnessMap: theme.grime.rough,
    metalness: 0.15,
    roughness: 1.0,
    emissive: 0xffffff,
    emissiveIntensity: 0,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCleanDiff  = { value: theme.clean.diff };
    shader.uniforms.uCleanNor   = { value: theme.clean.nor };
    shader.uniforms.uCleanRough = { value: theme.clean.rough };
    shader.uniforms.uWear       = { value: 0 };
    material.userData.shader = shader; // stashed so attachWearUpdater() can reach it later

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCleanDiff;
        uniform sampler2D uCleanNor;
        uniform sampler2D uCleanRough;
        uniform float uWear;`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D( map, vMapUv );
          vec4 cleanDiffuseColor = texture2D( uCleanDiff, vMapUv );
          sampledDiffuseColor = mix( sampledDiffuseColor, cleanDiffuseColor, uWear );
          diffuseColor *= sampledDiffuseColor;
        #endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );
          vec4 cleanTexelRoughness = texture2D( uCleanRough, vRoughnessMapUv );
          texelRoughness = mix( texelRoughness, cleanTexelRoughness, uWear );
          roughnessFactor *= texelRoughness.g;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_OBJECTSPACE
          normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          #ifdef FLIP_SIDED
            normal = - normal;
          #endif
          #ifdef DOUBLE_SIDED
            normal = normal * faceDirection;
          #endif
          normal = normalize( normalMatrix * normal );
        #elif defined( USE_NORMALMAP_TANGENTSPACE )
          vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          vec3 cleanMapN = texture2D( uCleanNor, vNormalMapUv ).xyz * 2.0 - 1.0;
          mapN = normalize( mix( mapN, cleanMapN, uWear ) );
          mapN.xy *= normalScale;
          normal = normalize( tbn * mapN );
        #elif defined( USE_BUMPMAP )
          normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
        #endif`
      );
  };

  _materialCache.set(themeKey, material);
  return material;
}

// Wires a mesh's per-instance wear/flash state into the (shared) armored
// material. Call this once per armored mesh, right after creating it.
// The shared material has ONE uWear/emissiveIntensity value at any instant —
// this hook rewrites that value immediately before THIS mesh's draw call, so
// each chunk still wears/flashes independently despite sharing GPU resources
// with every other armored chunk. Relies on mesh.userData.wear and
// mesh.userData.emissiveFlash, which dirtSystem.js's hit()/update() maintain.
export function attachWearUpdater(mesh, material) {
  mesh.onBeforeRender = () => {
    const shader = material.userData.shader;
    if (shader) shader.uniforms.uWear.value = mesh.userData.wear || 0;
    material.emissiveIntensity = mesh.userData.emissiveFlash || 0;
  };
}
