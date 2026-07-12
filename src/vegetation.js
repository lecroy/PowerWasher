import * as THREE from 'three';
import celandineDiffuseUrl from '../assets/textures/grass/runtime/celandine_diff_1k.jpg?url';
import celandineAlphaUrl from '../assets/textures/grass/runtime/celandine_alpha_1k.png?url';
import bermudaDiffuseUrl from '../assets/textures/grass/runtime/bermuda_diff_1k.jpg?url';
import bermudaAlphaUrl from '../assets/textures/grass/runtime/bermuda_alpha_1k.png?url';
import mediumDiffuseUrl from '../assets/textures/grass/runtime/medium_diff_1k.jpg?url';
import mediumAlphaUrl from '../assets/textures/grass/runtime/medium_alpha_1k.png?url';
import mossDiffuseUrl from '../assets/textures/grass/runtime/moss_diff_1k.jpg?url';
import mossAlphaUrl from '../assets/textures/grass/runtime/moss_alpha_1k.png?url';
import {
  generateVegetationLayout,
  VEGETATION_CAPACITY,
  VEGETATION_SPRITES,
  vegetationPlacementIsClear,
} from './vegetationLayout.js';

const ATLAS_COLUMNS = 4;
const ATLAS_ROWS = 4;
const ATLAS_CELL_SIZE = 512;
const ATLAS_SIZE = ATLAS_COLUMNS * ATLAS_CELL_SIZE;
const ATLAS_PADDING = 12;

const SOURCE_URLS = {
  celandine: { diffuse: celandineDiffuseUrl, alpha: celandineAlphaUrl },
  bermuda: { diffuse: bermudaDiffuseUrl, alpha: bermudaAlphaUrl },
  medium: { diffuse: mediumDiffuseUrl, alpha: mediumAlphaUrl },
  moss: { diffuse: mossDiffuseUrl, alpha: mossAlphaUrl },
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Unable to load vegetation texture: ${url}`));
    image.src = url;
  });
}

async function loadSourceImages() {
  const entries = await Promise.all(Object.entries(SOURCE_URLS).map(async ([key, urls]) => {
    const [diffuse, alpha] = await Promise.all([
      loadImage(urls.diffuse),
      loadImage(urls.alpha),
    ]);
    return [key, { diffuse, alpha }];
  }));
  return Object.fromEntries(entries);
}

function cropToAtlasCell(atlasContext, scratchContext, maskContext, images, sprite) {
  const [x0, y0, x1, y1] = sprite.crop;
  const sourceX = x0 * images.diffuse.width;
  const sourceY = y0 * images.diffuse.height;
  const sourceWidth = (x1 - x0) * images.diffuse.width;
  const sourceHeight = (y1 - y0) * images.diffuse.height;
  const available = ATLAS_CELL_SIZE - ATLAS_PADDING * 2;
  const aspect = sourceWidth / sourceHeight;
  const destinationWidth = aspect >= 1 ? available : available * aspect;
  const destinationHeight = aspect >= 1 ? available / aspect : available;
  const destinationX = (ATLAS_CELL_SIZE - destinationWidth) * 0.5;
  const destinationY = (ATLAS_CELL_SIZE - destinationHeight) * 0.5;

  scratchContext.clearRect(0, 0, ATLAS_CELL_SIZE, ATLAS_CELL_SIZE);
  maskContext.clearRect(0, 0, ATLAS_CELL_SIZE, ATLAS_CELL_SIZE);
  scratchContext.drawImage(
    images.diffuse,
    sourceX, sourceY, sourceWidth, sourceHeight,
    destinationX, destinationY, destinationWidth, destinationHeight,
  );
  maskContext.drawImage(
    images.alpha,
    sourceX, sourceY, sourceWidth, sourceHeight,
    destinationX, destinationY, destinationWidth, destinationHeight,
  );

  const color = scratchContext.getImageData(0, 0, ATLAS_CELL_SIZE, ATLAS_CELL_SIZE);
  const mask = maskContext.getImageData(0, 0, ATLAS_CELL_SIZE, ATLAS_CELL_SIZE);
  for (let offset = 0; offset < color.data.length; offset += 4) {
    const luminance = Math.max(mask.data[offset], mask.data[offset + 1], mask.data[offset + 2]);
    color.data[offset + 3] = Math.round(luminance * mask.data[offset + 3] / 255);
  }

  const column = sprite.atlasCell % ATLAS_COLUMNS;
  const row = Math.floor(sprite.atlasCell / ATLAS_COLUMNS);
  atlasContext.putImageData(color, column * ATLAS_CELL_SIZE, row * ATLAS_CELL_SIZE);
}

async function buildVegetationAtlas(maxAnisotropy) {
  const sources = await loadSourceImages();
  const atlas = document.createElement('canvas');
  atlas.width = ATLAS_SIZE;
  atlas.height = ATLAS_SIZE;
  const atlasContext = atlas.getContext('2d');
  const scratch = document.createElement('canvas');
  const mask = document.createElement('canvas');
  scratch.width = mask.width = ATLAS_CELL_SIZE;
  scratch.height = mask.height = ATLAS_CELL_SIZE;
  const scratchContext = scratch.getContext('2d', { willReadFrequently: true });
  const maskContext = mask.getContext('2d', { willReadFrequently: true });

  for (const sprite of VEGETATION_SPRITES) {
    cropToAtlasCell(
      atlasContext,
      scratchContext,
      maskContext,
      sources[sprite.source],
      sprite,
    );
  }

  const texture = new THREE.CanvasTexture(atlas);
  texture.name = 'vegetation-runtime-atlas';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = Math.min(4, maxAnisotropy);
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function createVegetationMaterial() {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    alphaTest: 0.4,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  material.name = 'vegetation-cutout-material';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 instanceUvRect;
        attribute vec3 instanceTint;
        varying vec2 vVegetationUv;
        varying vec3 vVegetationTint;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        vVegetationUv = instanceUvRect.xy + uv * instanceUvRect.zw;
        vVegetationTint = instanceTint;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vVegetationUv;
        varying vec3 vVegetationTint;`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vVegetationUv);
          float foliageLuma = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          vec3 liftedSource = pow(max(sampledDiffuseColor.rgb, vec3(0.0001)), vec3(0.55)) * 1.3;
          float detailMix = 0.22 + smoothstep(0.02, 0.42, foliageLuma) * 0.58;
          vec3 tintBase = vVegetationTint * (0.72 + sqrt(max(0.0, foliageLuma)) * 0.85);
          diffuseColor *= vec4(mix(tintBase, liftedSource, detailMix), sampledDiffuseColor.a);
        #endif`,
      );
  };
  material.customProgramCacheKey = () => 'powerwasher-vegetation-atlas-v1';
  return material;
}

export class VegetationSystem {
  constructor(surfaceMesh, renderer) {
    this.group = new THREE.Group();
    this.group.name = 'vegetation-edge-layer';
    surfaceMesh.add(this.group);

    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.geometry.name = 'vegetation-instance-quad';
    this.uvRects = new THREE.InstancedBufferAttribute(
      new Float32Array(VEGETATION_CAPACITY * 4),
      4,
    );
    this.tints = new THREE.InstancedBufferAttribute(
      new Float32Array(VEGETATION_CAPACITY * 3),
      3,
    );
    this.uvRects.setUsage(THREE.DynamicDrawUsage);
    this.tints.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('instanceUvRect', this.uvRects);
    this.geometry.setAttribute('instanceTint', this.tints);

    this.material = createVegetationMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, VEGETATION_CAPACITY);
    this.mesh.name = 'vegetation-instances';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.group.add(this.mesh);

    this._dummy = new THREE.Object3D();
    this._tint = new THREE.Color();
    this._layout = null;
    this._region = null;
    this._allFootprintsOutside = true;
    this._pan = new THREE.Vector2();
    this._atlasReady = false;
    this._atlasError = null;
    this.ready = buildVegetationAtlas(renderer.capabilities.getMaxAnisotropy())
      .then((texture) => {
        this.material.map = texture;
        this.material.needsUpdate = true;
        this._atlasReady = true;
        this.mesh.visible = this.mesh.count > 0;
        return texture;
      })
      .catch((error) => {
        this._atlasError = error.message;
        console.warn('Vegetation atlas could not be prepared; continuing without edge plants.', error);
        return null;
      });
  }

  setLevel(level) {
    this._region = level.region;
    this._layout = generateVegetationLayout(level);
    this._allFootprintsOutside = this._layout.placements.every((placement) => (
      vegetationPlacementIsClear(this._region, placement)
    ));
    for (let index = 0; index < this._layout.placements.length; index++) {
      const placement = this._layout.placements[index];
      const sprite = VEGETATION_SPRITES[placement.spriteIndex];
      this._dummy.position.set(placement.x, placement.y, placement.z);
      this._dummy.rotation.set(0, 0, placement.rotation);
      this._dummy.scale.set(placement.width, placement.height, 1);
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(index, this._dummy.matrix);

      const column = sprite.atlasCell % ATLAS_COLUMNS;
      const row = Math.floor(sprite.atlasCell / ATLAS_COLUMNS);
      this.uvRects.setXYZW(
        index,
        column / ATLAS_COLUMNS,
        1 - (row + 1) / ATLAS_ROWS,
        1 / ATLAS_COLUMNS,
        1 / ATLAS_ROWS,
      );
      this._tint.setHex(sprite.tint).multiplyScalar(placement.brightness);
      this.tints.setXYZ(index, this._tint.r, this._tint.g, this._tint.b);
    }
    this.mesh.count = this._layout.placements.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.uvRects.needsUpdate = true;
    this.tints.needsUpdate = true;
    this.mesh.visible = this._atlasReady && this.mesh.count > 0;
  }

  setPan(x, y) {
    this._pan.set(x, y);
    this.group.position.set(-x, -y, 0);
  }

  debugInfo() {
    const layout = this._layout;
    return {
      ready: this._atlasReady,
      error: this._atlasError,
      seed: layout?.seed ?? null,
      layoutSignature: layout?.signature ?? null,
      candidateCount: layout?.candidateCount ?? 0,
      targetCount: layout?.targetCount ?? 0,
      instanceCount: layout?.instanceCount ?? 0,
      capacity: VEGETATION_CAPACITY,
      minClearance: layout?.minClearance ?? null,
      allFootprintsOutside: this._allFootprintsOutside,
      activeSprites: layout?.activeSprites || [],
      rejections: layout ? { ...layout.rejections } : null,
      pan: this._pan.toArray(),
      render: {
        drawCalls: this.mesh.count > 0 ? 1 : 0,
        gpuTextures: this._atlasReady ? 1 : 0,
        atlasSize: ATLAS_SIZE,
        triangles: this.mesh.count * 2,
        meshId: this.mesh.uuid,
        geometryId: this.geometry.uuid,
        materialId: this.material.uuid,
        textureId: this.material.map?.uuid ?? null,
      },
      footprintSample: layout?.placements.slice(0, 8).map((placement) => ({
        x: placement.x,
        y: placement.y,
        radius: placement.radius,
        clearance: placement.clearance,
      })) || [],
    };
  }
}
