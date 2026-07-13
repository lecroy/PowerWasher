import * as THREE from 'three';
import concreteUrl    from '../assets/textures/concrete_floor_02_diff_4k.jpg?url';
import polystyreneUrl from '../assets/textures/polystyrene_diff_4k.jpg?url';
import grassUrl       from '../assets/textures/grass/forest_leaves_02_diffuse_4k.jpg?url';
import {
  regionContains,
  REGION_MASK_W,
  REGION_MASK_H,
  REGION_WORLD_W,
  REGION_WORLD_H,
} from './levels.js';

// Mask covers surface-local coords: X ∈ [-80, 80], Y ∈ [-60, 60]
const MASK_SIZE = 1024;
const MASK_W    = REGION_WORLD_W;
const MASK_H    = REGION_WORLD_H;

// Completion tracking samples the clean mask on a coarse grid instead of all
// ~1M texels: one probe every CLEAN_SAMPLE_STRIDE texels in each direction is
// far finer than the stamp lens, so no cleanable spot can slip between probes.
const CLEAN_SAMPLE_STRIDE = 2;
// A texel counts as clean once it crosses the shader's smoothstep(0.28, 0.52)
// upper edge — the point where the surface *looks* fully washed.
const CLEAN_BYTE = Math.ceil(0.52 * 255);

// A trace of displaced grime collects in a lightweight half-resolution visual
// mask. Its cap never exceeds the clean threshold, so this accent cannot block
// completion or force a second pass over an area the player already washed.
const BUILDUP_SIZE = MASK_SIZE / CLEAN_SAMPLE_STRIDE;
const BUILDUP_CLEAN_BYTE = 8;
const BUILDUP_MAX_BYTE = BUILDUP_CLEAN_BYTE;
const BUILDUP_DEPOSIT_FRACTION = 0.01;
const BUILDUP_CLEAR_RATE = 255 / 0.08;
const BUILDUP_INNER_RADIUS = 0.54;
const BUILDUP_PEAK_RADIUS = 0.65;
const BUILDUP_OUTER_RADIUS = 0.78;
const BUILDUP_CELL_W = MASK_W / BUILDUP_SIZE;
const BUILDUP_CELL_H = MASK_H / BUILDUP_SIZE;

// Short-lived pressure waves are analytic shader pulses, deliberately separate
// from the permanent clean and buildup masks. Eight fixed slots cover the full
// 0.32s lifetime at the movement-triggered 0.04s cadence.
const IMPACT_PULSE_CAPACITY = 8;
const IMPACT_PULSE_LIFETIME = 0.32;
const IMPACT_EMIT_INTERVAL = 0.08;
const IMPACT_MOVE_INTERVAL = 0.04;
const IMPACT_MOVE_DISTANCE = 0.55;
const MIN_IMPACT_PRESSURE = 0.82;
const MAX_IMPACT_PRESSURE = 2.11;
const COMPLETION_SWEEP_DURATION = 1.05;

export function createSurface(scene) {
  const geometry = new THREE.PlaneGeometry(300, 300);

  // Load surface textures
  const tLoader = new THREE.TextureLoader();
  function configureSurfaceTex(t) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  }
  function loadSurfaceTex(url) {
    return configureSurfaceTex(tLoader.load(url));
  }
  const concreteTex    = loadSurfaceTex(concreteUrl);
  const polystyreneTex = loadSurfaceTex(polystyreneUrl);
  const grassTex       = loadSurfaceTex(grassUrl);

  // Dirty grime and clean substrate are separate asset roles. Current + next
  // pairs stay resident; older 4K textures are released to bound GPU memory.
  const surfaceTextureCache = new Map();
  surfaceTextureCache.set(concreteUrl, {
    texture: concreteTex,
    promise: Promise.resolve(concreteTex),
  });
  surfaceTextureCache.set(polystyreneUrl, {
    texture: polystyreneTex,
    promise: Promise.resolve(polystyreneTex),
  });
  let currentThemeUrls = { dirty: concreteUrl, clean: polystyreneUrl };
  let currentThemeInfo = {
    themeId: 'initial',
    dirtyAssetKey: 'concrete-grime',
    cleanAssetKey: 'white-polystyrene',
    cleanSparkleStrength: 0.15,
    cleanGlossStrength: 0,
  };
  let preloadedTheme = null;
  let pendingPreloadUrls = new Set();
  let requestedThemeUrls = new Set();
  let preloadRequestId = 0;
  let requestedThemeId = 0;

  function getSurfaceTexture(url) {
    const cached = surfaceTextureCache.get(url);
    if (cached) return cached.promise;

    const entry = { texture: null, promise: null };
    entry.promise = new Promise((resolve, reject) => {
      const texture = configureSurfaceTex(tLoader.load(
        url,
        () => {
          entry.texture = texture;
          resolve(texture);
        },
        undefined,
        (error) => {
          texture.dispose();
          surfaceTextureCache.delete(url);
          reject(error);
        },
      ));
    });
    surfaceTextureCache.set(url, entry);
    return entry.promise;
  }

  function releaseUnprotectedTextures() {
    const protectedUrls = new Set([
      currentThemeUrls.dirty,
      currentThemeUrls.clean,
      ...pendingPreloadUrls,
      ...requestedThemeUrls,
    ]);
    if (preloadedTheme) {
      protectedUrls.add(preloadedTheme.dirtyUrl);
      protectedUrls.add(preloadedTheme.cleanUrl);
    }
    for (const [url, entry] of surfaceTextureCache) {
      if (protectedUrls.has(url)) continue;
      surfaceTextureCache.delete(url);
      entry.promise.then((texture) => texture.dispose()).catch(() => {});
    }
  }

  function resolveThemeUrls(theme) {
    return Promise.all([theme.dirtyTexUrl(), theme.cleanTexUrl()])
      .then(([dirtyUrl, cleanUrl]) => ({ dirtyUrl, cleanUrl }));
  }

  // Clean-mask DataTexture: R channel = 0 dirty, 255 clean
  const maskData    = new Uint8Array(MASK_SIZE * MASK_SIZE);
  const maskTexture = new THREE.DataTexture(maskData, MASK_SIZE, MASK_SIZE, THREE.RedFormat);
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.generateMipmaps = false;
  maskTexture.needsUpdate = true;

  // Persistent displaced grime. This is intentionally independent of the
  // clean mask: washing a buildup restores the already-earned clean progress
  // beneath it instead of asking the player to clean the substrate twice.
  const buildupData = new Uint8Array(BUILDUP_SIZE * BUILDUP_SIZE);
  const buildupTexture = new THREE.DataTexture(
    buildupData,
    BUILDUP_SIZE,
    BUILDUP_SIZE,
    THREE.RedFormat,
  );
  buildupTexture.magFilter = THREE.LinearFilter;
  buildupTexture.minFilter = THREE.LinearFilter;
  buildupTexture.generateMipmaps = false;
  buildupTexture.needsUpdate = true;

  // Canonical playable-region mask supplied by levels.js. Rendering,
  // completion, debris placement, and boundary classification all read the
  // same raster instead of maintaining separate analytic shape definitions.
  const regionData = new Uint8Array(REGION_MASK_W * REGION_MASK_H);
  const regionTexture = new THREE.DataTexture(
    regionData,
    REGION_MASK_W,
    REGION_MASK_H,
    THREE.RedFormat,
  );
  regionTexture.magFilter = THREE.LinearFilter;
  regionTexture.minFilter = THREE.LinearFilter;
  regionTexture.generateMipmaps = false;
  regionTexture.needsUpdate = true;

  // Stamp fills continuously every frame (fluid, no gaps in the trail as the
  // cursor moves) but a weak jet fills slowly, so it takes real dwell time to
  // fully clean a spot. NOMINAL_PASS_TIME is the dwell time a stampFraction of
  // 1.0 would take to fully clean a spot — lower tiers take proportionally longer.
  const NOMINAL_PASS_TIME = 0.15; // seconds
  const POWER_JET_RATE = 255 / 0.02; // near-instant full clear while Power Jet is active
  let stampHalfL_px = 16; // tier-0 defaults, overwritten by setStampParams()
  let stampHalfH_px = 4;
  let stampRate = 0.18 * 255 / NOMINAL_PASS_TIME; // intensity gained per second at texel center

  const washPulseUniforms = Array.from(
    { length: IMPACT_PULSE_CAPACITY },
    () => new THREE.Vector4(0, 0, -1000, 0),
  );
  const washFlowUniforms = Array.from(
    { length: IMPACT_PULSE_CAPACITY },
    () => new THREE.Vector4(0, 1, 0, 2.2),
  );
  const impactLocalHit = new THREE.Vector3();
  const impactLocalDirection = new THREE.Vector3();
  const stampLocalHit = new THREE.Vector3();
  const impactLastPoint = new THREE.Vector2();
  let impactClock = 0;
  let impactWriteIndex = 0;
  let impactLatestIndex = -1;
  let impactLastEmitTime = -Infinity;
  let impactHasLastPoint = false;
  let impactInputActive = false;
  let impactEmissionCount = 0;

  function clearImpactPulses() {
    for (let i = 0; i < IMPACT_PULSE_CAPACITY; i++) {
      washPulseUniforms[i].set(0, 0, -1000, 0);
      washFlowUniforms[i].set(0, 1, 0, 2.2);
    }
    impactClock = 0;
    impactWriteIndex = 0;
    impactLatestIndex = -1;
    impactLastEmitTime = -Infinity;
    impactHasLastPoint = false;
    impactInputActive = false;
    impactEmissionCount = 0;
  }

  // Level-completion coverage: mask texel indices sampled inside the current
  // play region, rebuilt on setRegion(). cleanFraction() only rescans when the
  // mask has actually changed since the last query (stamp/reset set the flag).
  let cleanSampleIndices = new Uint32Array(0);
  let cleanSampleBuildupIndices = new Uint32Array(0);
  let cleanSampleSectors = new Uint8Array(0);
  let cleanSectorSampleIndices = Array.from({ length: 9 }, () => new Uint32Array(0));
  let cleanSectorTotals = new Uint32Array(9);
  let cleanFractionCache = 0;
  let cleanMinSectorCache = 0;
  let cleanSamplesDirty = false;
  const cleanStatusCache = { global: 0, minSector: 0 };
  let currentRegionInfo = null;
  let currentRegion = null;

  let buildupNonZeroCount = 0;
  let buildupTotalMass = 0;
  let buildupDepositedMass = 0;
  let buildupClearedMass = 0;
  let buildupLatestRemovedMass = 0;
  let buildupLatestDepositedMass = 0;
  let buildupLatestClearedMass = 0;
  let buildupDepositCarry = 0;

  function maskHash(px, py) {
    let hash = Math.imul(px + 1, 0x1f123bb5) ^ Math.imul(py + 1, 0x5f356495);
    hash ^= hash >>> 16;
    return hash >>> 0;
  }

  function resetBuildup() {
    buildupData.fill(0);
    buildupTexture.needsUpdate = true;
    buildupNonZeroCount = 0;
    buildupTotalMass = 0;
    buildupDepositedMass = 0;
    buildupClearedMass = 0;
    buildupLatestRemovedMass = 0;
    buildupLatestDepositedMass = 0;
    buildupLatestClearedMass = 0;
    buildupDepositCarry = 0;
  }

  function changeBuildup(idx, nextValue) {
    const previous = buildupData[idx];
    const next = Math.max(0, Math.min(BUILDUP_MAX_BYTE, Math.round(nextValue)));
    if (previous === next) return 0;
    if (previous === 0 && next > 0) buildupNonZeroCount++;
    if (previous > 0 && next === 0) buildupNonZeroCount--;
    buildupData[idx] = next;
    buildupTotalMass += next - previous;
    return next - previous;
  }

  function buildupCellWeight(px, py, centerX, centerY) {
    const dx = (px + 0.5 - centerX) * BUILDUP_CELL_W;
    const dy = (py + 0.5 - centerY) * BUILDUP_CELL_H;
    const radius = Math.hypot(dx, dy);
    if (radius <= BUILDUP_INNER_RADIUS || radius >= BUILDUP_OUTER_RADIUS) return 0;

    if (currentRegion) {
      const logicalX = (px + 0.5) / BUILDUP_SIZE * MASK_W - MASK_W / 2;
      const logicalY = (py + 0.5) / BUILDUP_SIZE * MASK_H - MASK_H / 2;
      if (!regionContains(currentRegion, logicalX, logicalY)) return 0;
    }

    const radialWeight = radius < BUILDUP_PEAK_RADIUS
      ? (radius - BUILDUP_INNER_RADIUS) / (BUILDUP_PEAK_RADIUS - BUILDUP_INNER_RADIUS)
      : (BUILDUP_OUTER_RADIUS - radius) / (BUILDUP_OUTER_RADIUS - BUILDUP_PEAK_RADIUS);
    // Stable breakup avoids a mathematically perfect ring without introducing
    // frame-order-dependent Math.random() state.
    const breakup = 0.35 + 0.65 * (maskHash(px, py) / 0x100000000);
    return radialWeight * breakup;
  }

  function clearBuildupAt(centerX, centerY, delta) {
    const halfL = Math.max(0.5, stampHalfL_px * BUILDUP_SIZE / MASK_SIZE);
    const halfH = Math.max(0.5, stampHalfH_px * BUILDUP_SIZE / MASK_SIZE);
    const minX = Math.max(0, Math.floor(centerX - halfL - 1));
    const maxX = Math.min(BUILDUP_SIZE - 1, Math.ceil(centerX + halfL + 1));
    const minY = Math.max(0, Math.floor(centerY - halfH - 1));
    const maxY = Math.min(BUILDUP_SIZE - 1, Math.ceil(centerY + halfH + 1));
    let cleared = 0;

    for (let py = minY; py <= maxY; py++) {
      const dy = py + 0.5 - centerY;
      for (let px = minX; px <= maxX; px++) {
        const dx = px + 0.5 - centerX;
        const nx = dx / halfL;
        if (Math.abs(nx) > 1) continue;
        const maxDy = halfH * (1 - nx * nx);
        if (Math.abs(dy) > maxDy) continue;
        const ndSq = nx * nx + (dy / halfH) * (dy / halfH);
        const clearAmount = Math.round(Math.max(0, 1 - ndSq) * BUILDUP_CLEAR_RATE * delta);
        if (clearAmount <= 0) continue;
        const idx = py * BUILDUP_SIZE + px;
        const changed = changeBuildup(idx, buildupData[idx] - clearAmount);
        if (changed < 0) cleared -= changed;
      }
    }
    return cleared;
  }

  function depositBuildupAt(centerX, centerY, removedMass) {
    if (removedMass <= 0) return 0;

    const radiusX = Math.ceil(BUILDUP_OUTER_RADIUS / BUILDUP_CELL_W) + 1;
    const radiusY = Math.ceil(BUILDUP_OUTER_RADIUS / BUILDUP_CELL_H) + 1;
    const minX = Math.max(0, Math.floor(centerX - radiusX));
    const maxX = Math.min(BUILDUP_SIZE - 1, Math.ceil(centerX + radiusX));
    const minY = Math.max(0, Math.floor(centerY - radiusY));
    const maxY = Math.min(BUILDUP_SIZE - 1, Math.ceil(centerY + radiusY));
    let totalWeight = 0;

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        totalWeight += buildupCellWeight(px, py, centerX, centerY);
      }
    }
    if (totalWeight <= 0) {
      buildupDepositCarry = 0;
      return 0;
    }

    const available = buildupDepositCarry + removedMass * BUILDUP_DEPOSIT_FRACTION;
    const budget = Math.floor(available);
    buildupDepositCarry = available - budget;
    if (budget <= 0) return 0;

    let cumulativeWeight = 0;
    let assigned = 0;
    let deposited = 0;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const weight = buildupCellWeight(px, py, centerX, centerY);
        if (weight <= 0) continue;
        cumulativeWeight += weight;
        const target = Math.min(
          budget,
          Math.floor(budget * cumulativeWeight / totalWeight + 1e-9),
        );
        const requested = target - assigned;
        assigned = target;
        if (requested <= 0) continue;
        const idx = py * BUILDUP_SIZE + px;
        const changed = changeBuildup(idx, buildupData[idx] + requested);
        if (changed > 0) deposited += changed;
      }
    }
    return deposited;
  }

  function rebuildCleanSamples(region) {
    const indices = [];
    const buildupIndices = [];
    const sectors = [];
    const sectorIndices = Array.from({ length: 9 }, () => []);
    const sectorTotals = new Uint32Array(9);
    const bounds = region.bounds;
    const spanX = Math.max(0.001, bounds.maxX - bounds.minX);
    const spanY = Math.max(0.001, bounds.maxY - bounds.minY);
    for (let py = 0; py < MASK_SIZE; py += CLEAN_SAMPLE_STRIDE) {
      const ly = (py + 0.5) / MASK_SIZE * MASK_H - MASK_H / 2;
      for (let px = 0; px < MASK_SIZE; px += CLEAN_SAMPLE_STRIDE) {
        const lx = (px + 0.5) / MASK_SIZE * MASK_W - MASK_W / 2;
        if (!regionContains(region, lx, ly)) continue;
        indices.push(py * MASK_SIZE + px);
        const buildupX = Math.min(
          BUILDUP_SIZE - 1,
          Math.floor((px + 0.5) / MASK_SIZE * BUILDUP_SIZE),
        );
        const buildupY = Math.min(
          BUILDUP_SIZE - 1,
          Math.floor((py + 0.5) / MASK_SIZE * BUILDUP_SIZE),
        );
        buildupIndices.push(buildupY * BUILDUP_SIZE + buildupX);
        const sectorX = Math.max(0, Math.min(2, Math.floor((lx - bounds.minX) / spanX * 3)));
        const sectorY = Math.max(0, Math.min(2, Math.floor((ly - bounds.minY) / spanY * 3)));
        const sector = sectorY * 3 + sectorX;
        sectors.push(sector);
        sectorIndices[sector].push(py * MASK_SIZE + px);
        sectorTotals[sector]++;
      }
    }
    for (const bucket of sectorIndices) {
      bucket.sort((a, b) => maskHash(a % MASK_SIZE, Math.floor(a / MASK_SIZE))
        - maskHash(b % MASK_SIZE, Math.floor(b / MASK_SIZE)));
    }
    cleanSampleIndices = Uint32Array.from(indices);
    cleanSampleBuildupIndices = Uint32Array.from(buildupIndices);
    cleanSampleSectors = Uint8Array.from(sectors);
    cleanSectorSampleIndices = sectorIndices.map((bucket) => Uint32Array.from(bucket));
    cleanSectorTotals = sectorTotals;
    cleanFractionCache = 0;
    cleanMinSectorCache = 0;
    cleanStatusCache.global = 0;
    cleanStatusCache.minSector = 0;
    cleanSamplesDirty = true;
  }

  function refreshCleanStatus() {
    if (!cleanSamplesDirty) return;
    const total = cleanSampleIndices.length;
    if (total === 0) {
      cleanFractionCache = 0;
      cleanMinSectorCache = 0;
    } else {
      let cleaned = 0;
      const sectorCleaned = new Uint32Array(9);
      for (let i = 0; i < total; i++) {
        if (maskData[cleanSampleIndices[i]] < CLEAN_BYTE) continue;
        if (buildupData[cleanSampleBuildupIndices[i]] > BUILDUP_CLEAN_BYTE) continue;
        cleaned++;
        sectorCleaned[cleanSampleSectors[i]]++;
      }
      cleanFractionCache = cleaned / total;
      cleanMinSectorCache = 1;
      for (let sector = 0; sector < 9; sector++) {
        if (cleanSectorTotals[sector] < 8) continue;
        cleanMinSectorCache = Math.min(
          cleanMinSectorCache,
          sectorCleaned[sector] / cleanSectorTotals[sector],
        );
      }
    }
    cleanStatusCache.global = cleanFractionCache;
    cleanStatusCache.minSector = cleanMinSectorCache;
    cleanSamplesDirty = false;
  }

  const material = new THREE.ShaderMaterial({
    uniforms: {
      fogColor:     { value: new THREE.Color(0x4fc3f7) },
      fogNear:      { value: 30.0 },
      fogFar:       { value: 65.0 },
      panOffset:    { value: new THREE.Vector2(0, 0) },
      cleanMask:    { value: maskTexture },
      buildupMask:  { value: buildupTexture },
      regionMask:   { value: regionTexture },
      washTime:     { value: 0 },
      completionSweepStart: { value: -1000 },
      completionSweepDuration: { value: COMPLETION_SWEEP_DURATION },
      viewportSize: { value: new THREE.Vector2(1, 1) },
      washPulse:    { value: washPulseUniforms },
      washFlow:     { value: washFlowUniforms },
      dirtySurface: { value: concreteTex },
      cleanSurface: { value: polystyreneTex },
      outsideSurface: { value: grassTex },
      // Per-level-theme parameters (defaults match today's hardcoded look exactly)
      tileScale:        { value: 18.0 },
      cleanTileScale:   { value: 12.0 },
      outsideTileScale: { value: 13.0 },
      dirtyLift:        { value: 0.72 },
      cleanLift:        { value: 1.0 },
      outsideLift:      { value: 0.95 },
      dirtyTintBase:    { value: new THREE.Vector3(0.72, 0.64, 0.52) },
      dirtyTintLine:    { value: new THREE.Vector3(0.88, 0.82, 0.70) },
      cleanTintBase:    { value: new THREE.Vector3(0.82, 0.86, 0.88) },
      cleanTintLine:    { value: new THREE.Vector3(0.72, 0.82, 0.86) },
      cleanSparkleStrength: { value: 0.15 },
      cleanGlossStrength:   { value: 0.0 },
      outsideTint:      { value: new THREE.Vector3(0.55, 0.72, 0.42) },
      // Kept below the bloom pass's luminance threshold (~0.82) so the line
      // stays crisp instead of blowing out into a big soft halo.
      regionEdgeColor:  { value: new THREE.Vector3(0.95, 0.55, 0.08) },
    },
    vertexShader: `
      varying vec2 vUv;
      varying float vFogDepth;
      varying vec3 vViewPosition;
      varying vec3 vViewNormal;
      varying vec3 vViewTangent;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mv.z;
        vViewPosition = -mv.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        vViewTangent = normalize(mat3(modelViewMatrix) * vec3(1.0, 0.0, 0.0));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vFogDepth;
      varying vec3 vViewPosition;
      varying vec3 vViewNormal;
      varying vec3 vViewTangent;
      uniform vec3  fogColor;
      uniform float fogNear;
      uniform float fogFar;
      uniform vec2  panOffset;
      uniform sampler2D cleanMask;
      uniform sampler2D buildupMask;
      uniform sampler2D regionMask;
      uniform float washTime;
      uniform float completionSweepStart;
      uniform float completionSweepDuration;
      uniform vec2  viewportSize;
      uniform vec4  washPulse[${IMPACT_PULSE_CAPACITY}];
      uniform vec4  washFlow[${IMPACT_PULSE_CAPACITY}];
      uniform sampler2D dirtySurface;
      uniform sampler2D cleanSurface;
      uniform sampler2D outsideSurface;
      uniform float tileScale;
      uniform float cleanTileScale;
      uniform float outsideTileScale;
      uniform float dirtyLift;
      uniform float cleanLift;
      uniform float outsideLift;
      uniform vec3  dirtyTintBase;
      uniform vec3  dirtyTintLine;
      uniform vec3  cleanTintBase;
      uniform vec3  cleanTintLine;
      uniform float cleanSparkleStrength;
      uniform float cleanGlossStrength;
      uniform vec3  outsideTint;
      uniform vec3  regionEdgeColor;

      float sparkleHash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        // surface-local coords scrolled by pan
        vec2 local = (vUv - 0.5) * 300.0 + panOffset;
        float wx   = local.x;
        float wz   = -local.y * 0.3429;

        // Perspective grid
        vec2 minorC = vec2(wx, wz) / 1.0;
        vec2 majorC = vec2(wx, wz) / 5.0;
        vec2 mg = abs(fract(minorC - 0.5) - 0.5) / fwidth(minorC);
        vec2 Mg = abs(fract(majorC - 0.5) - 0.5) / fwidth(majorC);
        float minor = 1.0 - min(min(mg.x, mg.y), 1.0);
        float major = 1.0 - min(min(Mg.x, Mg.y), 1.0);
        float g = max(minor * 0.4, major * 0.85);

        // Each material has its own real-world scale, but all three are locked
        // to surface-local space so the material boundary stays put while panning.
        vec3 dirtySample = texture2D(dirtySurface, local / tileScale).rgb;
        vec3 cleanSample = texture2D(cleanSurface, local / cleanTileScale).rgb;
        vec3 outsideSample = texture2D(outsideSurface, local / outsideTileScale).rgb;

        // Lift shadows in the photographed textures so tinting can't just darken them
        vec3 dirtyLifted = pow(dirtySample, vec3(dirtyLift));
        vec3 cleanLifted = pow(cleanSample, vec3(cleanLift));
        vec3 outsideLifted = pow(outsideSample, vec3(outsideLift));

        // Dirty tint (per level theme)
        vec3 dirtyBase  = clamp(dirtyLifted * dirtyTintBase, 0.0, 1.0);
        vec3 dirtyLine  = clamp(dirtyLifted * dirtyTintLine, 0.0, 1.0);
        vec3 dirtyColor = mix(dirtyBase, dirtyLine, g * 0.45);

        // Clean tint (per level theme)
        vec3 cleanBase  = clamp(cleanLifted * cleanTintBase, 0.0, 1.0);
        vec3 cleanLine  = clamp(cleanLifted * cleanTintLine, 0.0, 1.0);
        vec3 cleanColor = mix(cleanBase, cleanLine, g * 0.28);

        // Sparse pinpricks twinkle in surface-local space, so the polished
        // polystyrene finish remains registered while the level pans.
        if (cleanSparkleStrength > 0.001) {
          vec2 sparkleGrid = local / 0.62;
          vec2 sparkleCell = floor(sparkleGrid);
          vec2 sparklePoint = fract(sparkleGrid) - 0.5;
          float sparkleSeed = sparkleHash(sparkleCell);
          vec2 sparkleJitter = vec2(
            sparkleHash(sparkleCell + vec2(11.7, 7.3)),
            sparkleHash(sparkleCell + vec2(41.1, 29.9))
          ) * 0.46 - 0.23;
          float sparkleDistance = length(sparklePoint - sparkleJitter);
          float sparkleAa = max(fwidth(sparkleDistance) * 1.25, 0.003);
          vec2 sparkleDelta = abs(sparklePoint - sparkleJitter);
          vec2 sparkleArmAa = max(fwidth(sparkleDelta) * 1.25, vec2(0.003));
          float sparkleCore = 1.0 - smoothstep(
            0.035,
            0.035 + sparkleAa,
            sparkleDistance
          );
          float sparkleArmX = (1.0 - smoothstep(
            0.012,
            0.012 + sparkleArmAa.y,
            sparkleDelta.y
          )) * (1.0 - smoothstep(0.04, 0.13, sparkleDelta.x));
          float sparkleArmY = (1.0 - smoothstep(
            0.012,
            0.012 + sparkleArmAa.x,
            sparkleDelta.x
          )) * (1.0 - smoothstep(0.04, 0.13, sparkleDelta.y));
          float sparklePointMask = max(
            sparkleCore,
            max(sparkleArmX, sparkleArmY) * 0.45
          );
          float sparkleSparse = smoothstep(0.88, 0.97, sparkleSeed);
          float sparklePhaseSeed = sparkleHash(
            sparkleCell + vec2(73.1, 19.3)
          );
          float sparklePhase = abs(
            fract(washTime * 0.18 + sparklePhaseSeed) - 0.5
          );
          float sparkleTwinkle = 1.0 - smoothstep(0.0, 0.13, sparklePhase);
          float sparkle = sparklePointMask
            * sparkleSparse
            * sparkleTwinkle
            * cleanSparkleStrength;
          cleanColor = clamp(
            cleanColor + vec3(0.36, 0.46, 0.58) * sparkle,
            0.0,
            1.0
          );
        }

        // A broad anisotropic sky reflection follows the horizontal plank
        // grain. It is view-dependent but deliberately restrained so the wood
        // reads as polished rather than metallic or wet.
        if (cleanGlossStrength > 0.001) {
          vec3 finishNormal = normalize(vViewNormal);
          vec3 finishView = normalize(vViewPosition);
          vec3 finishTangent = normalize(
            vViewTangent - finishNormal * dot(vViewTangent, finishNormal)
          );
          vec3 finishBitangent = normalize(cross(finishNormal, finishTangent));
          vec3 finishLight = normalize(vec3(-0.25, 0.38, 1.0));
          vec3 finishHalf = normalize(finishView + finishLight);
          float finishNdh = max(dot(finishNormal, finishHalf), 0.0);
          float crossGrain = 1.0 - abs(dot(finishBitangent, finishHalf));
          float anisotropicSheen = pow(
            max(finishNdh * mix(0.78, 1.0, crossGrain), 0.0),
            14.0
          );
          float edgeSheen = 1.0 - max(dot(finishNormal, finishView), 0.0);
          edgeSheen *= edgeSheen;
          float grainLuma = dot(cleanLifted, vec3(0.299, 0.587, 0.114));
          float grainPolish = mix(0.72, 1.0, smoothstep(0.32, 0.78, grainLuma));
          float reflection = cleanGlossStrength
            * grainPolish
            * (anisotropicSheen * 0.65 + edgeSheen * 0.35);
          cleanColor = mix(cleanColor, vec3(0.76, 0.88, 0.94), min(reflection, 0.14));
        }

        // Organic, matte out-of-bounds material. It deliberately receives no
        // perspective grid and never samples the clean mask.
        vec3 outsideColor = clamp(outsideLifted * outsideTint, 0.0, 1.0);

        // Sample clean mask
        vec2 maskUV = vec2(
          (local.x + 80.0) / 160.0,
          (local.y + 60.0) / 120.0
        );
        float rawClean = texture2D(cleanMask, maskUV).r;
        float clean    = smoothstep(0.28, 0.52, rawClean);
        float rawBuildup = texture2D(buildupMask, maskUV).r;

        // A compact radial pressure front provides immediate wet/dark feedback.
        // Persistent material displaced to its edge lives in buildupMask below.
        float washResponse = 0.0;
        for (int i = 0; i < ${IMPACT_PULSE_CAPACITY}; i++) {
          vec4 pulse = washPulse[i];
          vec4 flow = washFlow[i];
          float age = (washTime - pulse.z) / ${IMPACT_PULSE_LIFETIME.toFixed(2)};
          float alive = step(0.0, age) * (1.0 - step(1.0, age));
          float t = clamp(age, 0.0, 1.0);
          float eased = t * (2.0 - t);
          float radius = mix(0.06, flow.w, eased);
          float thickness = mix(0.08, 0.16, t);

          vec2 offset = local - pulse.xy;
          float radialDistance = length(offset);
          float radialAa = max(fwidth(radialDistance) * 1.2, 0.004);
          float ring = 1.0 - smoothstep(
            thickness,
            thickness + radialAa,
            abs(radialDistance - radius)
          );
          float core = (1.0 - smoothstep(
            0.0,
            radius + thickness + radialAa,
            radialDistance
          )) * (1.0 - t);
          float shape = max(ring, core * 0.55);
          float envelope = smoothstep(0.0, 0.05, t)
            * (1.0 - smoothstep(0.42, 1.0, t));
          washResponse = max(washResponse, alive * shape * envelope * pulse.w);
        }

        // Wet pressure response darkens only the still-dirty contribution. A
        // fully cleaned texel therefore remains visually and logically stable.
        vec3 responsiveDirtyColor = dirtyColor * (1.0 - washResponse);
        vec3 playableColor = mix(responsiveDirtyColor, cleanColor, clean);
        // Displaced grime remains only as a faint wet lip. The CPU mask is
        // capped at the clean threshold, so this never becomes a second task.
        float buildupGate = smoothstep(0.027, 0.037, rawBuildup);
        float buildupBody = smoothstep(0.032, 0.22, rawBuildup);
        float buildupVisible = buildupGate * mix(0.08, 0.16, buildupBody);
        vec3 buildupColor = dirtyColor * 0.48;
        playableColor = mix(playableColor, buildupColor, buildupVisible);

        // Completion gets one view-space light pass so even a large panned job
        // celebrates the surface currently in front of the player. Only clean
        // texels receive it; the region mask below keeps it off the grass.
        float completionAge = (
          washTime - completionSweepStart
        ) / completionSweepDuration;
        float completionAlive = step(0.0, completionAge)
          * (1.0 - step(1.0, completionAge));
        float completionT = clamp(completionAge, 0.0, 1.0);
        // Enter and leave briskly, then linger near the center where even the
        // compact onboarding surfaces can hold the gleam for several frames.
        float completionCentered = completionT * 2.0 - 1.0;
        float completionEase = 0.5
          + 0.5 * completionCentered * completionCentered * completionCentered;
        vec2 completionScreenUv = gl_FragCoord.xy / max(viewportSize, vec2(1.0));
        float completionCoordinate = dot(completionScreenUv, vec2(0.82, 0.18));
        float completionFront = mix(-0.16, 1.16, completionEase);
        float completionDelta = completionCoordinate - completionFront;
        float completionBroad = 1.0 - smoothstep(
          0.025,
          0.17,
          abs(completionDelta)
        );
        float completionCrest = 1.0 - smoothstep(
          0.008,
          0.032,
          abs(completionDelta)
        );
        float completionTrail = smoothstep(-0.22, -0.03, completionDelta)
          * (1.0 - smoothstep(-0.03, 0.03, completionDelta));
        float completionStrength = completionAlive * clean * clamp(
          completionBroad * 0.14
            + completionTrail * 0.08
            + completionCrest * 0.34,
          0.0,
          0.48
        );
        vec3 completionCool = vec3(0.55, 0.90, 1.15);
        vec3 completionWarm = vec3(1.15, 0.78, 0.32);
        float completionGlossy = step(0.001, cleanGlossStrength);
        vec3 completionTint = mix(
          completionCool,
          completionWarm,
          completionGlossy
        );
        // A cool silver crest on polystyrene and a warmer gold crest on wood
        // make the pass legible even when the clean substrate is nearly white.
        float completionCrestTint = completionAlive
          * clean
          * completionCrest
          * mix(0.18, 0.32, completionGlossy);
        playableColor = mix(playableColor, completionTint, completionCrestTint);
        // The broader glow is additive so it briefly catches the existing bloom.
        playableColor += completionTint
          * completionStrength
          * mix(0.20, 0.58, completionGlossy);

        // Grass owns every zero in the canonical region mask. Linear sampling
        // plus derivatives gives authored circles and arbitrary maze corridors
        // the same crisp, antialiased contact seam.
        float rawRegion = texture2D(regionMask, maskUV).r;
        float aaWidth = max(fwidth(rawRegion), 0.015);
        float insideRegion = smoothstep(0.5 - aaWidth, 0.5 + aaWidth, rawRegion);
        float boundaryDistance = abs(rawRegion - 0.5);
        float edgeSeam = 1.0 - smoothstep(0.02, 0.42 + aaWidth, boundaryDistance);
        float edgeLine = 1.0 - smoothstep(0.0, 0.2 + aaWidth, boundaryDistance);
        vec3 color = mix(outsideColor, playableColor, insideRegion);
        color = mix(color, vec3(0.08, 0.10, 0.055), edgeSeam * 0.58);
        color = mix(color, regionEdgeColor, edgeLine * 0.88);

        float fog = smoothstep(fogNear, fogFar, vFogDepth);
        color = mix(color, fogColor, fog);

        gl_FragColor = vec4(color, 1.0);
      }
    `,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, 0, 0);
  mesh.rotation.x = -0.35;
  mesh.name = 'surface';
  scene.add(mesh);

  const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion).normalize();
  // Inverse quaternion: converts world hit position → surface-local coords
  const invQ = mesh.quaternion.clone().invert();
  let completionSweepCount = 0;

  function resetCompletionSweep() {
    material.uniforms.completionSweepStart.value = -1000;
  }

  function startCompletionSweep() {
    material.uniforms.completionSweepStart.value = impactClock;
    completionSweepCount++;
  }

  return {
    mesh,
    normal,

    setPan(x, y) {
      material.uniforms.panOffset.value.set(x, y);
    },

    setViewportSize(width, height) {
      material.uniforms.viewportSize.value.set(
        Math.max(1, Number(width) || 1),
        Math.max(1, Number(height) || 1),
      );
    },

    // Fire-and-forget: decode the next grime/substrate pair before transition.
    preloadTheme(theme) {
      const requestId = ++preloadRequestId;
      resolveThemeUrls(theme).then(async ({ dirtyUrl, cleanUrl }) => {
        if (requestId !== preloadRequestId) return;
        pendingPreloadUrls = new Set([dirtyUrl, cleanUrl]);
        await Promise.all([getSurfaceTexture(dirtyUrl), getSurfaceTexture(cleanUrl)]);
        if (requestId !== preloadRequestId) return;
        preloadedTheme = {
          id: theme.id,
          dirtyUrl,
          cleanUrl,
          dirtyAssetKey: theme.dirtyAssetKey,
          cleanAssetKey: theme.cleanAssetKey,
        };
        pendingPreloadUrls = new Set();
        releaseUnprotectedTextures();
      }).catch((error) => {
        if (requestId === preloadRequestId) {
          pendingPreloadUrls = new Set();
          releaseUnprotectedTextures();
        }
        console.warn(`Unable to preload surface theme: ${theme.name}`, error);
      });
    },

    // Dirty and clean textures swap atomically. Wood is therefore only ever a
    // revealed substrate, never the removable grime layer.
    async setTheme(theme) {
      const requestId = ++requestedThemeId;
      try {
        const { dirtyUrl, cleanUrl } = await resolveThemeUrls(theme);
        if (requestId !== requestedThemeId) return;
        requestedThemeUrls = new Set([dirtyUrl, cleanUrl]);
        const [newDirty, newClean] = await Promise.all([
          getSurfaceTexture(dirtyUrl),
          getSurfaceTexture(cleanUrl),
        ]);
        if (requestId !== requestedThemeId) return;

        const u = material.uniforms;
        u.dirtySurface.value = newDirty;
        u.cleanSurface.value = newClean;
        u.tileScale.value = theme.dirtyTileScale;
        u.cleanTileScale.value = theme.cleanTileScale;
        u.dirtyLift.value = theme.dirtyLift;
        u.cleanLift.value = theme.cleanLift;
        u.dirtyTintBase.value.fromArray(theme.dirtyTintBase);
        u.dirtyTintLine.value.fromArray(theme.dirtyTintLine);
        u.cleanTintBase.value.fromArray(theme.cleanTintBase);
        u.cleanTintLine.value.fromArray(theme.cleanTintLine);
        u.cleanSparkleStrength.value = theme.cleanSparkleStrength;
        u.cleanGlossStrength.value = theme.cleanGlossStrength;

        currentThemeUrls = { dirty: dirtyUrl, clean: cleanUrl };
        currentThemeInfo = {
          themeId: theme.themeId,
          dirtyAssetKey: theme.dirtyAssetKey,
          cleanAssetKey: theme.cleanAssetKey,
          cleanSparkleStrength: theme.cleanSparkleStrength,
          cleanGlossStrength: theme.cleanGlossStrength,
        };
        if (
          preloadedTheme
          && preloadedTheme.dirtyUrl === dirtyUrl
          && preloadedTheme.cleanUrl === cleanUrl
        ) {
          preloadedTheme = null;
        }
        requestedThemeUrls = new Set();
        releaseUnprotectedTextures();
      } catch (error) {
        if (requestId === requestedThemeId) {
          requestedThemeUrls = new Set();
          releaseUnprotectedTextures();
          console.warn(`Keeping the current surface after a theme load failed: ${theme.name}`, error);
        }
      }
    },

    // Upload the exact region raster generated for gameplay.
    setRegion(region) {
      if (region.width !== REGION_MASK_W || region.height !== REGION_MASK_H) {
        throw new Error(`Unsupported region mask ${region.width}×${region.height}`);
      }
      regionData.set(region.data);
      regionTexture.needsUpdate = true;
      clearImpactPulses();
      resetCompletionSweep();
      resetBuildup();
      material.uniforms.washTime.value = impactClock;
      currentRegion = region;
      currentRegionInfo = {
        signature: region.signature,
        archetype: region.archetype,
        playableArea: region.playableArea,
        bounds: { ...region.bounds },
      };
      rebuildCleanSamples(region);
    },

    // Fraction (0..1) of the play region that reads as visually clean — the
    // level-completion signal. Chunks are bonus targets; this is the job.
    cleanFraction() {
      refreshCleanStatus();
      return cleanFractionCache;
    },

    cleanStatus() {
      refreshCleanStatus();
      return cleanStatusCache;
    },

    // Generated grime resistance rises slowly after the authored onboarding.
    setStampParams(tier, powerJetActive, grimeResistance = 1) {
      stampHalfL_px = tier.stampHalfL_px;
      stampHalfH_px = tier.stampHalfH_px;
      const resistance = Math.max(1, grimeResistance);
      stampRate = powerJetActive
        ? POWER_JET_RATE / Math.sqrt(resistance)
        : (tier.stampFraction * 255 / NOMINAL_PASS_TIME) / resistance;
    },

    // Update the visual-only pressure response. Callers pass raw (unscaled)
    // frame time so completion slow motion cannot make the brief contact pulse
    // linger. Persistent displaced grime is handled by stamp().
    updateImpact(active, worldHit, panX, panY, incomingDirection, pressure, delta) {
      const elapsed = Number.isFinite(delta) ? Math.max(0, Math.min(delta, 0.1)) : 0;
      impactClock += elapsed;
      material.uniforms.washTime.value = impactClock;

      if (!active || !worldHit) {
        impactInputActive = false;
        impactHasLastPoint = false;
        return;
      }

      impactLocalHit.copy(worldHit).applyQuaternion(invQ);
      const logicalX = impactLocalHit.x + (Number.isFinite(panX) ? panX : 0);
      const logicalY = impactLocalHit.y + (Number.isFinite(panY) ? panY : 0);

      if (incomingDirection) {
        impactLocalDirection.copy(incomingDirection).applyQuaternion(invQ);
      } else {
        impactLocalDirection.set(0, 0, 0);
      }
      const tangentLength = Math.hypot(impactLocalDirection.x, impactLocalDirection.y);
      let directionX = 0;
      let directionY = 1;
      if (tangentLength > 0.0001) {
        directionX = impactLocalDirection.x / tangentLength;
        directionY = impactLocalDirection.y / tangentLength;
      }
      const directionality = THREE.MathUtils.smoothstep(tangentLength, 0.05, 0.35);
      const normalizedPressure = THREE.MathUtils.clamp(
        ((Number.isFinite(pressure) ? pressure : MIN_IMPACT_PRESSURE) - MIN_IMPACT_PRESSURE)
          / (MAX_IMPACT_PRESSURE - MIN_IMPACT_PRESSURE),
        0,
        1,
      );
      const strength = THREE.MathUtils.lerp(0.10, 0.16, normalizedPressure);
      const maxRadius = THREE.MathUtils.lerp(0.95, 1.25, normalizedPressure);
      const sinceEmit = impactClock - impactLastEmitTime;
      const dx = logicalX - impactLastPoint.x;
      const dy = logicalY - impactLastPoint.y;
      const movedEnough = !impactHasLastPoint
        || dx * dx + dy * dy >= IMPACT_MOVE_DISTANCE * IMPACT_MOVE_DISTANCE;
      const shouldEmit = !impactInputActive
        || sinceEmit >= IMPACT_EMIT_INTERVAL
        || (movedEnough && sinceEmit >= IMPACT_MOVE_INTERVAL);

      impactInputActive = true;
      if (!shouldEmit) return;

      const slot = impactWriteIndex;
      washPulseUniforms[slot].set(logicalX, logicalY, impactClock, strength);
      washFlowUniforms[slot].set(directionX, directionY, directionality, maxRadius);
      impactLastPoint.set(logicalX, logicalY);
      impactHasLastPoint = true;
      impactLastEmitTime = impactClock;
      impactLatestIndex = slot;
      impactWriteIndex = (slot + 1) % IMPACT_PULSE_CAPACITY;
      impactEmissionCount++;
    },

    // worldHit: THREE.Vector3 from the surface plane raycaster hit
    // panX/panY: current pan offset so the stamp tracks the scrolled grid
    // delta: frame time — fill amount scales continuously with dwell time
    stamp(worldHit, panX, panY, delta) {
      // Convert world hit → surface local coords
      const local = stampLocalHit.copy(worldHit).applyQuaternion(invQ);
      // Offset by pan so the clean trail scrolls with the grid
      const lx = local.x + panX;
      const ly = local.y + panY;
      const elapsed = Number.isFinite(delta) ? Math.max(0, delta) : 0;

      // Convert to texel coords
      const cx = (lx + MASK_W / 2) / MASK_W * MASK_SIZE;
      const cy = (ly + MASK_H / 2) / MASK_H * MASK_SIZE;
      const buildupCenterX = (lx + MASK_W / 2) / MASK_W * BUILDUP_SIZE;
      const buildupCenterY = (ly + MASK_H / 2) / MASK_H * BUILDUP_SIZE;

      // Existing edge residue is washed first. A moving pass can leave a very
      // faint visual lip, but its capped value always counts as clean.
      const clearedMass = clearBuildupAt(buildupCenterX, buildupCenterY, elapsed);

      // Lens-shaped stamp matching the nozzle sliver (elongated along local X).
      const halfL_px = stampHalfL_px;
      const halfH_px = stampHalfH_px;
      let removedMass = 0;
      for (let dy = -halfH_px; dy <= halfH_px; dy++) {
        for (let dx = -halfL_px; dx <= halfL_px; dx++) {
          const nx = dx / halfL_px;
          if (Math.abs(nx) > 1.0) continue;
          const maxDy = halfH_px * (1.0 - nx * nx);
          if (Math.abs(dy) > maxDy) continue;
          const px = Math.round(cx + dx);
          const py = Math.round(cy + dy);
          if (px < 0 || px >= MASK_SIZE || py < 0 || py >= MASK_SIZE) continue;
          if (currentRegion) {
            const sampleX = (px + 0.5) / MASK_SIZE * MASK_W - MASK_W / 2;
            const sampleY = (py + 0.5) / MASK_SIZE * MASK_H - MASK_H / 2;
            if (!regionContains(currentRegion, sampleX, sampleY)) continue;
          }
          const idx = py * MASK_SIZE + px;
          const ndSq = (dx / halfL_px) * (dx / halfL_px)
            + (dy / halfH_px) * (dy / halfH_px);
          const added = Math.round(Math.max(0, 1 - ndSq) * stampRate * elapsed);
          if (added <= 0) continue;
          const previous = maskData[idx];
          const next = Math.min(255, previous + added);
          maskData[idx] = next;
          removedMass += next - previous;
        }
      }
      const depositedMass = depositBuildupAt(
        buildupCenterX,
        buildupCenterY,
        removedMass,
      );

      buildupLatestRemovedMass = removedMass;
      buildupLatestDepositedMass = depositedMass;
      buildupLatestClearedMass = clearedMass;
      buildupDepositedMass += depositedMass;
      buildupClearedMass += clearedMass;

      if (removedMass > 0) maskTexture.needsUpdate = true;
      if (clearedMass > 0 || depositedMass > 0) buildupTexture.needsUpdate = true;
      if (removedMass > 0 || clearedMass > 0 || depositedMass > 0) {
        cleanSamplesDirty = true;
      }
    },

    resetMask() {
      maskData.fill(0);
      maskTexture.needsUpdate = true;
      clearImpactPulses();
      resetCompletionSweep();
      resetBuildup();
      material.uniforms.washTime.value = impactClock;
      cleanFractionCache = 0;
      cleanMinSectorCache = 0;
      cleanStatusCache.global = 0;
      cleanStatusCache.minSector = 0;
      cleanSamplesDirty = false;
    },

    // Completion thresholds intentionally leave a little tolerance for play,
    // but the victory shot should show an immaculate result. This visual snap
    // also clears the tiny displaced-grime accent and any active impact rings.
    complete({ animate = true } = {}) {
      maskData.fill(255);
      maskTexture.needsUpdate = true;
      clearImpactPulses();
      resetBuildup();
      material.uniforms.washTime.value = impactClock;
      cleanFractionCache = 1;
      cleanMinSectorCache = 1;
      cleanStatusCache.global = 1;
      cleanStatusCache.minSector = 1;
      cleanSamplesDirty = false;
      if (animate) startCompletionSweep();
      else resetCompletionSweep();
    },

    // DEV/test helper: wash a deterministic fraction of the playable region,
    // distributed across every sector. Completion probes receive exact quotas
    // so small authored jobs and large generated jobs exercise the same target.
    debugFillCleanMask(fraction = 1) {
      const target = THREE.MathUtils.clamp(fraction, 0, 1);
      maskData.fill(0);
      resetBuildup();
      if (currentRegion && target > 0) {
        const threshold = Math.floor(target * 0x100000000);
        for (let py = 0; py < MASK_SIZE; py++) {
          const ly = (py + 0.5) / MASK_SIZE * MASK_H - MASK_H / 2;
          for (let px = 0; px < MASK_SIZE; px++) {
            const lx = (px + 0.5) / MASK_SIZE * MASK_W - MASK_W / 2;
            if (!regionContains(currentRegion, lx, ly)) continue;
            // A stable integer hash scatters clean texels uniformly without
            // introducing Math.random() into repeatable browser tests.
            if (target >= 1 || maskHash(px, py) < threshold) {
              maskData[py * MASK_SIZE + px] = 255;
            }
          }
        }
      }
      // Override the sampled probes with an exact per-sector quota. The hash
      // fill above preserves a representative visual; these points make the
      // measured global and minimum-sector fractions deterministic.
      for (const bucket of cleanSectorSampleIndices) {
        const quota = Math.round(bucket.length * target);
        for (let i = 0; i < bucket.length; i++) {
          maskData[bucket[i]] = i < quota ? 255 : 0;
        }
      }
      maskTexture.needsUpdate = true;
      cleanSamplesDirty = true;
    },

    debugBuildupAt(logicalX, logicalY) {
      if (!Number.isFinite(logicalX) || !Number.isFinite(logicalY)) return null;
      const px = Math.floor((logicalX + MASK_W / 2) / MASK_W * BUILDUP_SIZE);
      const py = Math.floor((logicalY + MASK_H / 2) / MASK_H * BUILDUP_SIZE);
      if (px < 0 || px >= BUILDUP_SIZE || py < 0 || py >= BUILDUP_SIZE) {
        return {
          inside: false,
          byte: 0,
          normalized: 0,
          countsAsClear: true,
        };
      }
      const byte = buildupData[py * BUILDUP_SIZE + px];
      return {
        inside: true,
        byte,
        normalized: byte / 255,
        countsAsClear: byte <= BUILDUP_CLEAN_BYTE,
      };
    },

    debugInfo() {
      let activePulseCount = 0;
      let maxActiveAge = 0;
      for (let i = 0; i < IMPACT_PULSE_CAPACITY; i++) {
        const pulse = washPulseUniforms[i];
        const age = impactClock - pulse.z;
        if (pulse.w <= 0 || age < 0 || age >= IMPACT_PULSE_LIFETIME) continue;
        activePulseCount++;
        maxActiveAge = Math.max(maxActiveAge, age);
      }
      const latestPulse = impactLatestIndex >= 0
        ? washPulseUniforms[impactLatestIndex]
        : null;
      const latestFlow = impactLatestIndex >= 0
        ? washFlowUniforms[impactLatestIndex]
        : null;
      const completionStart = material.uniforms.completionSweepStart.value;
      const completionStarted = completionStart >= 0;
      const completionElapsed = completionStarted
        ? impactClock - completionStart
        : 0;
      return {
        theme: { ...currentThemeInfo },
        outsideAssetKey: 'forest-leaves-grass',
        preloadedTheme: preloadedTheme ? {
          id: preloadedTheme.id,
          dirtyAssetKey: preloadedTheme.dirtyAssetKey,
          cleanAssetKey: preloadedTheme.cleanAssetKey,
        } : null,
        cachedTextureCount: surfaceTextureCache.size,
        region: currentRegionInfo ? {
          ...currentRegionInfo,
          bounds: { ...currentRegionInfo.bounds },
        } : null,
        clean: { ...cleanStatusCache },
        buildup: {
          textureSize: BUILDUP_SIZE,
          cleanByte: BUILDUP_CLEAN_BYTE,
          maxByte: BUILDUP_MAX_BYTE,
          nonZeroTexels: buildupNonZeroCount,
          totalMass: buildupTotalMass,
          depositedMass: buildupDepositedMass,
          clearedMass: buildupClearedMass,
          latestRemovedMass: buildupLatestRemovedMass,
          latestDepositedMass: buildupLatestDepositedMass,
          latestClearedMass: buildupLatestClearedMass,
          innerRadius: BUILDUP_INNER_RADIUS,
          peakRadius: BUILDUP_PEAK_RADIUS,
          outerRadius: BUILDUP_OUTER_RADIUS,
        },
        completionSweep: {
          active: completionStarted
            && completionElapsed >= 0
            && completionElapsed < COMPLETION_SWEEP_DURATION,
          elapsed: Math.max(0, completionElapsed),
          duration: COMPLETION_SWEEP_DURATION,
          count: completionSweepCount,
          viewport: material.uniforms.viewportSize.value.toArray(),
        },
        impact: {
          capacity: IMPACT_PULSE_CAPACITY,
          activePulseCount,
          emissionCount: impactEmissionCount,
          inputActive: impactInputActive,
          latestPoint: latestPulse ? [latestPulse.x, latestPulse.y] : null,
          latestDirection: latestFlow ? [latestFlow.x, latestFlow.y] : null,
          latestDirectionality: latestFlow?.z ?? 0,
          latestStrength: latestPulse?.w ?? 0,
          latestMaxRadius: latestFlow?.w ?? 0,
          maxActiveAge,
          lifetime: IMPACT_PULSE_LIFETIME,
        },
      };
    },
  };
}
