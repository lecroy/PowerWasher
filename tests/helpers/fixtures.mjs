// Synthetic geometry and GLB builders for the asset-pipeline tests.
// Everything is constructed in-memory so the tests never depend on real
// model files existing in the repo.

// A world-space quad (two triangles) occupying the UV rectangle
// [uMin,vMin]..[uMax,vMax]. Positions span worldSize in X/Y from `offset`,
// with the quad's own bottom at offset[1] (validator origin convention).
export function quadGeo({
  uMin = 0, vMin = 0, uMax = 1, vMax = 1,
  worldSize = 1, offset = [0, 0, 0], flipU = false,
} = {}) {
  const [ox, oy, oz] = offset;
  const positions = new Float32Array([
    ox - worldSize / 2, oy, oz,
    ox + worldSize / 2, oy, oz,
    ox + worldSize / 2, oy + worldSize, oz,
    ox - worldSize / 2, oy + worldSize, oz,
  ]);
  const [ua, ub] = flipU ? [uMax, uMin] : [uMin, uMax];
  const uvs = new Float32Array([
    ua, vMin,
    ub, vMin,
    ub, vMax,
    ua, vMax,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return { positions, uvs, indices };
}

export function mergeGeo(...geos) {
  const positions = [];
  const uvs = [];
  const indices = [];
  let base = 0;
  for (const g of geos) {
    positions.push(...g.positions);
    uvs.push(...g.uvs);
    for (const i of g.indices) indices.push(i + base);
    base += g.positions.length / 3;
  }
  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

// n×n grid plane: 2n² triangles, full-atlas UVs unless a UV window is given.
// X centered on the origin, Y from yBase upward, Z = 0.
export function planeGeo({
  n = 1, worldW = 1, worldH = 1, yBase = 0,
  uMin = 0, vMin = 0, uMax = 1, vMax = 1,
} = {}) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      positions.push((x / n - 0.5) * worldW, yBase + (y / n) * worldH, 0);
      uvs.push(uMin + (x / n) * (uMax - uMin), vMin + (y / n) * (vMax - vMin));
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }
  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

// Lat/long sphere with standard equirect UVs; bottom pole at y=0.
export function sphereGeo({ lonSegs = 16, latSegs = 8, radius = 0.5 } = {}) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let lat = 0; lat <= latSegs; lat++) {
    const theta = (lat / latSegs) * Math.PI;
    for (let lon = 0; lon <= lonSegs; lon++) {
      const phi = (lon / lonSegs) * Math.PI * 2;
      positions.push(
        radius * Math.sin(theta) * Math.cos(phi),
        radius + radius * Math.cos(theta),
        radius * Math.sin(theta) * Math.sin(phi),
      );
      uvs.push(lon / lonSegs, 1 - lat / latSegs);
    }
  }
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = lat * (lonSegs + 1) + lon;
      const b = a + 1;
      const c = a + lonSegs + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

// Header-only fakes: the validator sniffs dimensions without decoding, so a
// valid signature + size fields is all these need.
export function fakePng(width, height) {
  const bytes = new Uint8Array(33);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes[24] = 8;  // bit depth
  bytes[25] = 6;  // RGBA
  return bytes;
}

export function fakeJpeg(width, height) {
  const bytes = new Uint8Array(2 + 2 + 2 + 9);
  const dv = new DataView(bytes.buffer);
  bytes.set([0xff, 0xd8, 0xff, 0xc0]);
  dv.setUint16(4, 11, false);  // SOF0 segment length
  bytes[6] = 8;                // precision
  dv.setUint16(7, height, false);
  dv.setUint16(9, width, false);
  bytes[11] = 1;               // component count
  return bytes;
}

// Assemble a GLB from mesh-node descriptors.
//
// nodes: [{
//   name, positions, uvs (null to omit TEXCOORD_0), indices,
//   material = 0,
//   primitives = null,   // [{ indices, material }] overrides the single-prim shorthand
//   translation = null,
//   mode = null,         // primitive mode override (e.g. 1 = lines)
//   sparse = false,      // mark the POSITION accessor sparse
// }]
export function buildGLB({
  nodes,
  root = 'subject_root',
  materialCount = 1,
  texture = null,          // e.g. fakePng(512, 512) with mimeType inferred
  textureMime = 'image/png',
  animations = false,
  skins = false,
  cameras = false,
  extensionsRequired = null,
  extensionsUsed = null,
  extraScene = false,      // append a second (empty) scene
  bufferUri = null,        // give the buffer an external uri
  imageUri = null,         // external (non-embedded) image uri for material 0
  interleave = false,      // pack POSITION+TEXCOORD_0 into one strided view
  quantizedUVs = null,     // 'u8' | 'u16' — normalized integer TEXCOORD_0
} = {}) {
  const bufferViews = [];
  const accessors = [];
  const binParts = [];
  let binLen = 0;

  const addBufferView = (bytes, extra = {}) => {
    const pad = (4 - (binLen % 4)) % 4;
    if (pad) { binParts.push(new Uint8Array(pad)); binLen += pad; }
    bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: bytes.byteLength, ...extra });
    binParts.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    binLen += bytes.byteLength;
    return bufferViews.length - 1;
  };

  const addAccessor = (typedArray, type, componentType, extra = {}) => {
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const view = addBufferView(typedArray);
    accessors.push({
      bufferView: view,
      componentType,
      count: typedArray.length / comps,
      type,
      ...extra,
    });
    return accessors.length - 1;
  };

  // Interleaved layout: one stride-20 view, POSITION at offset 0 and
  // TEXCOORD_0 at offset 12 — the layout Blender/Tripo exports actually use.
  const addInterleaved = (positions, uvs) => {
    const vertCount = positions.length / 3;
    const stride = 20;
    const bytes = new Uint8Array(vertCount * stride);
    const dv = new DataView(bytes.buffer);
    for (let v2 = 0; v2 < vertCount; v2++) {
      dv.setFloat32(v2 * stride, positions[v2 * 3], true);
      dv.setFloat32(v2 * stride + 4, positions[v2 * 3 + 1], true);
      dv.setFloat32(v2 * stride + 8, positions[v2 * 3 + 2], true);
      dv.setFloat32(v2 * stride + 12, uvs[v2 * 2], true);
      dv.setFloat32(v2 * stride + 16, uvs[v2 * 2 + 1], true);
    }
    const view = addBufferView(bytes, { byteStride: stride });
    accessors.push({ bufferView: view, byteOffset: 0, componentType: 5126, count: vertCount, type: 'VEC3' });
    const posAcc = accessors.length - 1;
    accessors.push({ bufferView: view, byteOffset: 12, componentType: 5126, count: vertCount, type: 'VEC2' });
    return { posAcc, uvAcc: accessors.length - 1 };
  };

  const addQuantizedUVs = (uvs, kind) => {
    const max = kind === 'u8' ? 255 : 65535;
    const Arr = kind === 'u8' ? Uint8Array : Uint16Array;
    const componentType = kind === 'u8' ? 5121 : 5123;
    const data = new Arr(uvs.length);
    for (let i = 0; i < uvs.length; i++) data[i] = Math.round(Math.min(1, Math.max(0, uvs[i])) * max);
    return addAccessor(data, 'VEC2', componentType, { normalized: true });
  };

  const meshes = [];
  const gltfNodes = [{ name: root, children: [] }];
  for (const node of nodes) {
    let posAcc;
    let uvAcc = null;
    if (interleave && node.uvs) {
      ({ posAcc, uvAcc } = addInterleaved(node.positions, node.uvs));
    } else {
      posAcc = addAccessor(node.positions, 'VEC3', 5126);
      if (node.uvs) {
        uvAcc = quantizedUVs
          ? addQuantizedUVs(node.uvs, quantizedUVs)
          : addAccessor(node.uvs, 'VEC2', 5126);
      }
    }
    if (node.sparse) accessors[posAcc].sparse = { count: 1 };
    const primDescs = node.primitives ?? [{ indices: node.indices, material: node.material ?? 0 }];
    const primitives = primDescs.map((p) => {
      const prim = { attributes: { POSITION: posAcc } };
      if (uvAcc !== null) prim.attributes.TEXCOORD_0 = uvAcc;
      if (p.indices) prim.indices = addAccessor(p.indices instanceof Uint32Array ? p.indices : new Uint32Array(p.indices), 'SCALAR', 5125);
      if (p.material !== undefined && p.material !== null) prim.material = p.material;
      if (node.mode !== undefined && node.mode !== null) prim.mode = node.mode;
      return prim;
    });
    meshes.push({ name: node.name, primitives });
    const gltfNode = { name: node.name, mesh: meshes.length - 1 };
    if (node.translation) gltfNode.translation = node.translation;
    gltfNodes.push(gltfNode);
    gltfNodes[0].children.push(gltfNodes.length - 1);
  }

  const materials = [];
  for (let m = 0; m < materialCount; m++) {
    materials.push({ name: `mat${m}`, pbrMetallicRoughness: {} });
  }

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: gltfNodes,
    meshes,
    materials,
    buffers: [],
    bufferViews,
    accessors,
  };

  if (texture) {
    const view = addBufferView(texture);
    json.images = [{ bufferView: view, mimeType: textureMime }];
    json.samplers = [{}];
    json.textures = [{ source: 0, sampler: 0 }];
    materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  } else if (imageUri) {
    json.images = [{ uri: imageUri, mimeType: textureMime }];
    json.samplers = [{}];
    json.textures = [{ source: 0, sampler: 0 }];
    materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  }
  if (animations) json.animations = [{ channels: [], samplers: [] }];
  if (skins) json.skins = [{ joints: [] }];
  if (cameras) json.cameras = [{ type: 'perspective', perspective: { yfov: 1, znear: 0.1 } }];
  if (extensionsRequired) json.extensionsRequired = extensionsRequired;
  if (extensionsUsed) json.extensionsUsed = extensionsUsed;
  if (extraScene) json.scenes.push({ nodes: [] });

  json.buffers = binLen > 0 ? [{ byteLength: binLen }] : [];
  if (bufferUri && json.buffers.length > 0) json.buffers[0].uri = bufferUri;

  // GLB container: JSON chunk padded with spaces, BIN chunk padded with zeros.
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (binLen % 4)) % 4;
  const hasBin = binLen > 0;
  const total = 12 + 8 + jsonBytes.length + jsonPad + (hasBin ? 8 + binLen + binPad : 0);

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);

  if (hasBin) {
    const binStart = 20 + jsonBytes.length + jsonPad;
    dv.setUint32(binStart, binLen + binPad, true);
    dv.setUint32(binStart + 4, 0x004e4942, true);
    let cursor = binStart + 8;
    for (const part of binParts) {
      out.set(part, cursor);
      cursor += part.byteLength;
    }
  }
  return out;
}
