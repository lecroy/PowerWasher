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
const CLEAN_SAMPLE_STRIDE = 4;
// A texel counts as clean once it crosses the shader's smoothstep(0.28, 0.52)
// upper edge — the point where the surface *looks* fully washed.
const CLEAN_BYTE = Math.ceil(0.52 * 255);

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
  maskTexture.needsUpdate = true;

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
  let stampHalfL_px = 22; // tier-0 defaults, overwritten by setStampParams()
  let stampHalfH_px = 5;
  let stampRate = 0.22 * 255 / NOMINAL_PASS_TIME; // intensity gained per second at texel center

  // Level-completion coverage: mask texel indices sampled inside the current
  // play region, rebuilt on setRegion(). cleanFraction() only rescans when the
  // mask has actually changed since the last query (stamp/reset set the flag).
  let cleanSampleIndices = new Uint32Array(0);
  let cleanSampleSectors = new Uint8Array(0);
  let cleanSectorTotals = new Uint32Array(9);
  let cleanFractionCache = 0;
  let cleanMinSectorCache = 0;
  let cleanSamplesDirty = false;
  const cleanStatusCache = { global: 0, minSector: 0 };
  let currentRegionInfo = null;

  function rebuildCleanSamples(region) {
    const indices = [];
    const sectors = [];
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
        const sectorX = Math.max(0, Math.min(2, Math.floor((lx - bounds.minX) / spanX * 3)));
        const sectorY = Math.max(0, Math.min(2, Math.floor((ly - bounds.minY) / spanY * 3)));
        const sector = sectorY * 3 + sectorX;
        sectors.push(sector);
        sectorTotals[sector]++;
      }
    }
    cleanSampleIndices = Uint32Array.from(indices);
    cleanSampleSectors = Uint8Array.from(sectors);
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
      regionMask:   { value: regionTexture },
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
      outsideTint:      { value: new THREE.Vector3(0.55, 0.72, 0.42) },
      // Kept below the bloom pass's luminance threshold (~0.82) so the line
      // stays crisp instead of blowing out into a big soft halo.
      regionEdgeColor:  { value: new THREE.Vector3(0.95, 0.55, 0.08) },
    },
    vertexShader: `
      varying vec2 vUv;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vFogDepth;
      uniform vec3  fogColor;
      uniform float fogNear;
      uniform float fogFar;
      uniform vec2  panOffset;
      uniform sampler2D cleanMask;
      uniform sampler2D regionMask;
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
      uniform vec3  outsideTint;
      uniform vec3  regionEdgeColor;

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

        vec3 playableColor = mix(dirtyColor, cleanColor, clean);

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

  return {
    mesh,
    normal,

    setPan(x, y) {
      material.uniforms.panOffset.value.set(x, y);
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

        currentThemeUrls = { dirty: dirtyUrl, clean: cleanUrl };
        currentThemeInfo = {
          themeId: theme.themeId,
          dirtyAssetKey: theme.dirtyAssetKey,
          cleanAssetKey: theme.cleanAssetKey,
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

    // worldHit: THREE.Vector3 from the surface plane raycaster hit
    // panX/panY: current pan offset so the stamp tracks the scrolled grid
    // delta: frame time — fill amount scales continuously with dwell time
    stamp(worldHit, panX, panY, delta) {
      // Convert world hit → surface local coords
      const local = worldHit.clone().applyQuaternion(invQ);
      // Offset by pan so the clean trail scrolls with the grid
      const lx = local.x + panX;
      const ly = local.y + panY;

      // Convert to texel coords
      const cx = (lx + MASK_W / 2) / MASK_W * MASK_SIZE;
      const cy = (ly + MASK_H / 2) / MASK_H * MASK_SIZE;

      // Lens-shaped stamp matching the nozzle sliver (elongated along local X).
      const halfL_px = stampHalfL_px;
      const halfH_px = stampHalfH_px;
      for (let dy = -halfH_px; dy <= halfH_px; dy++) {
        for (let dx = -halfL_px; dx <= halfL_px; dx++) {
          const nx = dx / halfL_px;
          if (Math.abs(nx) > 1.0) continue;
          const maxDy = halfH_px * (1.0 - nx * nx);
          if (Math.abs(dy) > maxDy) continue;
          const px = Math.round(cx + dx);
          const py = Math.round(cy + dy);
          if (px < 0 || px >= MASK_SIZE || py < 0 || py >= MASK_SIZE) continue;
          const idx = py * MASK_SIZE + px;
          const nd = Math.sqrt((dx / halfL_px) * (dx / halfL_px) + (dy / halfH_px) * (dy / halfH_px));
          maskData[idx] = Math.min(255, maskData[idx] + Math.round((1 - nd * nd) * stampRate * delta));
        }
      }
      maskTexture.needsUpdate = true;
      cleanSamplesDirty = true;
    },

    resetMask() {
      maskData.fill(0);
      maskTexture.needsUpdate = true;
      cleanFractionCache = 0;
      cleanMinSectorCache = 0;
      cleanStatusCache.global = 0;
      cleanStatusCache.minSector = 0;
      cleanSamplesDirty = false;
    },

    debugFillCleanMask(fraction = 1) {
      const columns = Math.round(MASK_SIZE * THREE.MathUtils.clamp(fraction, 0, 1));
      maskData.fill(0);
      for (let py = 0; py < MASK_SIZE; py++) {
        maskData.fill(255, py * MASK_SIZE, py * MASK_SIZE + columns);
      }
      maskTexture.needsUpdate = true;
      cleanSamplesDirty = true;
    },

    debugInfo() {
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
      };
    },
  };
}
