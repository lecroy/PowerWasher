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

  let excludeTriangles = null;
  if (entry.reachability?.data) {
    const reach = await entry.reachability.data();
    excludeTriangles = (reach.default ?? reach).unreachable;
  }

  const bake = bakeCoverage({
    positions,
    uvs,
    indices,
    size: entry.paint.maskSize,
    zones,
    // Manifest minY is in meters; the bake runs in world units.
    minY: entry.paint.minY !== undefined ? entry.paint.minY * WORLD_SCALE : -Infinity,
    excludeTriangles,
  });

  const grime = new SubjectGrime(entry.paint.maskSize);
  grime.setCoverage(bake);

  const material = Array.isArray(body.material) ? body.material[0] : body.material;
  if (material.map) {
    material.map.anisotropy = anisotropy;
  }
  // Stylized flat-lit look — and a guard: stripping a GLB's metallic-roughness
  // texture leaves glTF's scalar metallicFactor at its default of 1.0, which
  // renders whites as dark chrome. Subjects are never metal.
  material.metalness = 0;
  material.roughness = Math.max(0.72, material.roughness ?? 0.72);
  const oil = applyOilMaterial(material, { maskTexture: grime.maskTexture });

  // Split flappable wings out of the fused mesh (tools/find-wings.mjs data).
  // Wing meshes share the body's attributes, oil material, and mask — only
  // the index differs — so painting and completion stay seamless.
  let wings = null;
  if (entry.wings?.data) {
    const wingData = await entry.wings.data();
    wings = buildWings(body, wingData.default ?? wingData, indices);
  }

  return { entry, root, body, grime, bake, oil, wings };
}

// Carve left/right wing sub-meshes with shoulder-pivot groups. Every mesh
// carries a triMap back to ORIGINAL triangle indices so stamping keeps using
// the full-geometry bake (density, coverage).
function buildWings(body, data, originalIndices) {
  const source = body.geometry;
  const wingSet = new Set([...data.left, ...data.right]);

  const subsetGeometry = (tris) => {
    const geometry = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(source.attributes)) {
      geometry.setAttribute(name, attr);
    }
    const index = new Uint32Array(tris.length * 3);
    tris.forEach((t, i) => {
      index[i * 3] = originalIndices[t * 3];
      index[i * 3 + 1] = originalIndices[t * 3 + 1];
      index[i * 3 + 2] = originalIndices[t * 3 + 2];
    });
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return geometry;
  };

  // Body keeps everything that is not a wing.
  const bodyTris = [];
  for (let t = 0; t < originalIndices.length / 3; t++) {
    if (!wingSet.has(t)) bodyTris.push(t);
  }
  body.geometry = subsetGeometry(bodyTris);
  body.userData.triMap = Uint32Array.from(bodyTris);

  // The flap axis is the subject's nose-to-tail line expressed in body-local
  // space (the wrapper may carry a facing-fix rotation).
  const inverseRotation = new THREE.Matrix4().extractRotation(body.matrixWorld).invert();
  const forwardLocal = new THREE.Vector3(0, 0, 1).applyMatrix4(inverseRotation).normalize();

  const makeWing = (tris, pivotMeters, name) => {
    const pivotLocal = body.worldToLocal(
      new THREE.Vector3().fromArray(pivotMeters).multiplyScalar(WORLD_SCALE),
    );
    const pivot = new THREE.Group();
    pivot.name = `${name}-pivot`;
    pivot.position.copy(pivotLocal);
    const mesh = new THREE.Mesh(subsetGeometry(tris), body.material);
    mesh.name = name;
    mesh.position.copy(pivotLocal).negate();
    mesh.userData.isWingOf = body;
    mesh.userData.triMap = Uint32Array.from(tris);
    pivot.add(mesh);
    body.add(pivot);
    return { pivot, mesh };
  };

  const left = makeWing(data.left, data.pivotL, 'wing_L');
  const right = makeWing(data.right, data.pivotR, 'wing_R');

  return {
    left,
    right,
    // angle 0 = authored folded pose; positive opens the wings out/up.
    flap(angle) {
      left.pivot.quaternion.setFromAxisAngle(forwardLocal, angle);
      right.pivot.quaternion.setFromAxisAngle(forwardLocal, -angle);
    },
  };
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
