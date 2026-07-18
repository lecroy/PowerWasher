// Procedural crude-oil layer over any GLB's own material.
//
// Patches a MeshStandardMaterial via onBeforeCompile instead of replacing it:
// the model keeps its albedo/PBR lighting, and the oil is composited on top
// from a single-channel clean mask (0 = oily, 255 = clean — same convention as
// the old surface mask). No authored "dirty texture" exists anywhere; the oily
// look is darkening + wet gloss + drip-streak noise + a thin-film rainbow at
// glancing angles, all derived in-shader. Cleaning reveals the model's real
// colors underneath.
import * as THREE from 'three';

const OIL_PARS_FRAGMENT = /* glsl */ `
uniform sampler2D oilMask;
uniform float oilMaskTexel;
uniform vec3 oilTint;
uniform float oilRoughness;
uniform float oilSheen;
uniform float oilTime;
uniform float oilDebugMask;
varying vec2 vOilUv;
varying vec3 vOilWorldPos;
float oilClean;
float oilDrip;

float oilHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float oilValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(oilHash(i), oilHash(i + vec2(1.0, 0.0)), f.x),
    mix(oilHash(i + vec2(0.0, 1.0)), oilHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float oilNoise(vec2 p) {
  return 0.65 * oilValueNoise(p) + 0.35 * oilValueNoise(p * 2.7);
}
vec3 oilHsl2rgb(vec3 hsl) {
  vec3 rgb = clamp(abs(mod(hsl.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  float c = (1.0 - abs(2.0 * hsl.z - 1.0)) * hsl.y;
  return (rgb - 0.5) * c + hsl.z;
}
`;

// Sampled with a 4-tap half-texel dilation so 1-2 texel seam gutters between
// UV islands read as their cleanest painted neighbor instead of as a
// permanent oily hairline.
const OIL_CLEAN_FRAGMENT = /* glsl */ `
float oilRaw = texture2D(oilMask, vOilUv).r;
oilRaw = max(oilRaw, texture2D(oilMask, vOilUv + vec2(oilMaskTexel, 0.0)).r);
oilRaw = max(oilRaw, texture2D(oilMask, vOilUv - vec2(oilMaskTexel, 0.0)).r);
oilRaw = max(oilRaw, texture2D(oilMask, vOilUv + vec2(0.0, oilMaskTexel)).r);
oilRaw = max(oilRaw, texture2D(oilMask, vOilUv - vec2(0.0, oilMaskTexel)).r);
oilClean = smoothstep(0.28, 0.52, oilRaw);
// Y-stretched noise in world space -> vertical drip streaks, no texture asset.
oilDrip = oilNoise(vec2(vOilWorldPos.x + vOilWorldPos.z, vOilWorldPos.y * 0.25) * 3.5);
vec3 oiledColor = diffuseColor.rgb * (oilTint * 1.8) + oilTint * 0.35;
oiledColor *= 0.82 + 0.36 * oilDrip;
diffuseColor.rgb = mix(oiledColor, diffuseColor.rgb, oilClean);
`;

const OIL_ROUGHNESS_FRAGMENT = /* glsl */ `
roughnessFactor = mix(oilRoughness, roughnessFactor, oilClean);
`;

const OIL_SHEEN_FRAGMENT = /* glsl */ `
{
  vec3 oilViewDir = normalize(vViewPosition);
  float oilFresnel = pow(1.0 - saturate(dot(normal, oilViewDir)), 3.0);
  float oilAmount = 1.0 - oilClean;
  vec3 oilRainbow = oilHsl2rgb(vec3(
    fract(oilFresnel * 2.0 + oilDrip * 1.5 + oilTime * 0.02),
    0.7,
    0.55
  ));
  totalEmissiveRadiance += oilRainbow * oilFresnel * oilAmount * oilSheen;
  // Debug overlay (?debug=paint): green = clean, red = oily, per texel.
  totalEmissiveRadiance += mix(vec3(0.55, 0.0, 0.0), vec3(0.0, 0.55, 0.0), oilClean) * oilDebugMask;
}
`;

/**
 * @param {THREE.MeshStandardMaterial} material  the GLB's own material (mutated)
 * @param {Object} opts
 * @param {THREE.DataTexture} opts.maskTexture  single-channel clean mask
 * @returns uniforms object shared with the compiled program:
 *          { oilTint, oilRoughness, oilSheen, oilTime, oilDebugMask }
 */
export function applyOilMaterial(material, { maskTexture }) {
  const uniforms = {
    oilMask: { value: maskTexture },
    oilMaskTexel: { value: 1 / maskTexture.image.width },
    oilTint: { value: new THREE.Color(0.05, 0.045, 0.035) },
    oilRoughness: { value: 0.14 },
    oilSheen: { value: 0.55 },
    oilTime: { value: 0 },
    oilDebugMask: { value: 0 },
  };

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vOilUv;\nvarying vec3 vOilWorldPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvOilUv = uv;\nvOilWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${OIL_PARS_FRAGMENT}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${OIL_CLEAN_FRAGMENT}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${OIL_ROUGHNESS_FRAGMENT}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${OIL_SHEEN_FRAGMENT}`);
  };
  // One shader variant per oil-patched material, shared across recompiles.
  material.customProgramCacheKey = () => 'powerwasher-oil';
  material.needsUpdate = true;
  return uniforms;
}
