// Loads a subject GLB, normalizes it to world scale, applies the procedural
// oil layer, and bakes the UV coverage that drives completion.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bakeCoverage } from './uvCoverage.js';
import { applyOilMaterial } from '../oilMaterial.js';
import { SubjectGrime } from '../subjectGrime.js';

// World units per meter. Subjects are authored in meters (the acceptance
// spec), but the renderer, effects, and jet are tuned to the legacy world
// scale — a 1.4 m buoy becomes 5.6 world units tall so all of that existing
// tuning carries over unchanged.
export const WORLD_SCALE = 4;

const loader = new GLTFLoader();

export async function loadSubject(entry, { anisotropy = 4 } = {}) {
  const url = await entry.glb();
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  root.name = entry.id;

  const body = root.getObjectByName('body');
  if (!body || !body.isMesh) {
    throw new Error(`subject "${entry.id}": no mesh node named "body" (run npm run validate:assets)`);
  }

  // Normalize: uniform scale so the model's height matches the manifest,
  // then convert to world units. The validator already gates ±20%.
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const height = Math.max(1e-6, bounds.max.y - bounds.min.y);
  root.scale.multiplyScalar((entry.targetDims[1] / height) * WORLD_SCALE);
  root.updateMatrixWorld(true);

  // Subject-space geometry (post-scale, relative to subject_root) feeds the
  // coverage bake: zone volumes and brush densities both live in this space.
  const geometry = body.geometry;
  const posAttr = geometry.attributes.position;
  const uvAttr = geometry.attributes.uv;
  if (!uvAttr) {
    throw new Error(`subject "${entry.id}": body mesh has no UVs`);
  }
  const positions = new Float32Array(posAttr.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(body.matrixWorld);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
  }
  // Extract UVs through the attribute API, never via .array: interleaved
  // GLBs (Tripo among them) back the attribute with the whole mixed vertex
  // buffer, and raw-array reads would bake the coverage mask from garbage —
  // painting then never overlaps the completion samples and the level can
  // never finish.
  const uvs = new Float32Array(uvAttr.count * 2);
  for (let i = 0; i < uvAttr.count; i++) {
    uvs[i * 2] = uvAttr.getX(i);
    uvs[i * 2 + 1] = uvAttr.getY(i);
  }
  const indices = geometry.index
    ? geometry.index.array
    : Uint32Array.from({ length: posAttr.count }, (_, i) => i);

  const worldScale = WORLD_SCALE;
  const zones = entry.zones?.map((zone) => ({
    ...zone,
    box: zone.box.map((corner) => corner.map((c) => c * worldScale)),
  })) ?? null;

  const bake = bakeCoverage({
    positions,
    uvs,
    indices,
    size: entry.paint.maskSize,
    zones,
  });

  const grime = new SubjectGrime(entry.paint.maskSize);
  grime.setCoverage(bake);

  const material = Array.isArray(body.material) ? body.material[0] : body.material;
  if (material.map) {
    material.map.anisotropy = anisotropy;
  }
  const oil = applyOilMaterial(material, { maskTexture: grime.maskTexture });

  return { entry, root, body, grime, bake, oil };
}

export function disposeSubject(subject) {
  if (!subject) return;
  subject.root.removeFromParent();
  subject.root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      if (!material) continue;
      material.map?.dispose();
      material.dispose();
    }
  });
  subject.grime.dispose();
}
