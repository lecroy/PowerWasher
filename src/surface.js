import * as THREE from 'three';
import concreteUrl    from '../assets/textures/concrete_floor_02_diff_4k.jpg?url';
import polystyreneUrl from '../assets/textures/polystyrene_diff_4k.jpg?url';
import grassUrl       from '../assets/textures/grass/forest_leaves_02_diffuse_4k.jpg?url';
import { regionContains, FIELD_HALF_W, FIELD_HALF_H } from './levels.js';

// Mask covers surface-local coords: X ∈ [-80, 80], Y ∈ [-60, 60]
const MASK_SIZE = 1024;
const MASK_W    = 160; // total local units wide
const MASK_H    = 120; // total local units tall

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

  // Dirty themes are loaded ahead of the wave transition, then swapped only
  // after decoding succeeds. This prevents a one-frame placeholder flash and
  // makes rapid/stale theme requests harmless.
  const dirtyTextureCache = new Map();
  dirtyTextureCache.set(concreteUrl, {
    texture: concreteTex,
    promise: Promise.resolve(concreteTex),
  });
  let currentDirtyUrl = concreteUrl;
  let preloadedDirtyUrl = null;
  let preloadedThemeId = null;
  let requestedDirtyUrl = null;
  let requestedThemeId = 0;

  function getDirtyTexture(url) {
    const cached = dirtyTextureCache.get(url);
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
          dirtyTextureCache.delete(url);
          reject(error);
        },
      ));
    });
    dirtyTextureCache.set(url, entry);
    return entry.promise;
  }

  function releaseDirtyTexture(url) {
    if (!url || url === currentDirtyUrl || url === preloadedDirtyUrl || url === requestedDirtyUrl) return;
    const entry = dirtyTextureCache.get(url);
    if (!entry) return;
    dirtyTextureCache.delete(url);
    // Theme transitions are preloaded before release, so this is normally a
    // decoded texture. If it is still pending, dispose it as soon as it lands.
    entry.promise.then((texture) => texture.dispose()).catch(() => {});
  }

  // Clean-mask DataTexture: R channel = 0 dirty, 255 clean
  const maskData    = new Uint8Array(MASK_SIZE * MASK_SIZE);
  const maskTexture = new THREE.DataTexture(maskData, MASK_SIZE, MASK_SIZE, THREE.RedFormat);
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.needsUpdate = true;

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
  let cleanFractionCache = 0;
  let cleanSamplesDirty = false;

  function rebuildCleanSamples(region) {
    const indices = [];
    for (let py = 0; py < MASK_SIZE; py += CLEAN_SAMPLE_STRIDE) {
      const ly = (py + 0.5) / MASK_SIZE * MASK_H - MASK_H / 2;
      for (let px = 0; px < MASK_SIZE; px += CLEAN_SAMPLE_STRIDE) {
        const lx = (px + 0.5) / MASK_SIZE * MASK_W - MASK_W / 2;
        // 'full' has no boundary, but the playable job is still the dirt
        // field — not the entire (mostly unreachable) mask plane.
        const inside = region.type === 'full'
          ? Math.abs(lx) <= FIELD_HALF_W && Math.abs(ly) <= FIELD_HALF_H
          : regionContains(region, lx, ly);
        if (inside) indices.push(py * MASK_SIZE + px);
      }
    }
    cleanSampleIndices = Uint32Array.from(indices);
    cleanFractionCache = 0;
    cleanSamplesDirty = true;
  }

  const material = new THREE.ShaderMaterial({
    uniforms: {
      fogColor:     { value: new THREE.Color(0x4fc3f7) },
      fogNear:      { value: 30.0 },
      fogFar:       { value: 65.0 },
      panOffset:    { value: new THREE.Vector2(0, 0) },
      cleanMask:    { value: maskTexture },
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
      // Level-shape play region: 0=full field (no boundary), 1=ellipse,
      // 2=ring, 3=band, 4=corners, 5=rect. Params packed per-type — see regionSDF().
      regionType:       { value: 0.0 },
      regionParams:     { value: new THREE.Vector4(0, 0, 0, 0) },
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
      uniform float regionType;
      uniform vec4  regionParams;
      uniform vec3  regionEdgeColor;

      // Signed-distance-ish test for the level's play region: negative =
      // inside (the objective area), positive = outside (already-clean
      // scenery). Not a true SDF for every shape but accurate enough for a
      // crisp boundary line via smoothstep.
      float regionSDF(vec2 p) {
        if (regionType < 0.5) {
          return -1.0; // full field: always inside, no boundary
        } else if (regionType < 1.5) {
          // ellipse: params = (rx, ry, cx, cy)
          vec2 n = (p - regionParams.zw) / regionParams.xy;
          return length(n) - 1.0;
        } else if (regionType < 2.5) {
          // ring: params = (rxOuter, ryOuter, rxInner, ryInner)
          float outer = length(p / regionParams.xy) - 1.0;
          float inner = 1.0 - length(p / regionParams.zw);
          return max(outer, inner);
        } else if (regionType < 3.5) {
          // band: params = (perpX, perpY, halfWidth, _)
          return abs(dot(p, regionParams.xy)) - regionParams.z;
        } else if (regionType < 4.5) {
          // corners: params = (cornerW, cornerH, marginX, marginY)
          vec2 q = abs(p) - vec2(regionParams.z, regionParams.w);
          vec2 d2 = abs(q) - vec2(regionParams.x, regionParams.y) * 0.5;
          return max(d2.x, d2.y);
        } else {
          // rect: params = (halfW, halfH, cx, cy) — sidewalks, driveways, siding
          vec2 d = abs(p - regionParams.zw) - regionParams.xy;
          return max(d.x, d.y);
        }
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

        // Grass owns the non-playable side of the same SDF used by level
        // spawning. A dark contact seam plus warm trim keeps the boundary
        // legible over either grass, grime, or fully cleaned polystyrene.
        float sdf = regionSDF(local);
        float aaWidth = max(fwidth(sdf), 0.0005);
        float insideRegion = 1.0 - smoothstep(-aaWidth, aaWidth, sdf);
        float edgeSeam = 1.0 - smoothstep(aaWidth * 1.2, aaWidth * 4.5, abs(sdf));
        float edgeLine = 1.0 - smoothstep(0.0, aaWidth * 1.7, abs(sdf));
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

    // Fire-and-forget: warms the browser's HTTP/decode cache for the next
    // dirty material. Grass and polystyrene remain resident across all waves.
    preloadTheme(theme) {
      theme.dirtyTexUrl().then((dirtyUrl) => {
        if (dirtyUrl === currentDirtyUrl || dirtyUrl === preloadedDirtyUrl) return;
        const previousPreload = preloadedDirtyUrl;
        preloadedDirtyUrl = dirtyUrl;
        preloadedThemeId = theme.id;
        releaseDirtyTexture(previousPreload);
        getDirtyTexture(dirtyUrl).catch((error) => {
          if (preloadedDirtyUrl === dirtyUrl) {
            preloadedDirtyUrl = null;
            preloadedThemeId = null;
          }
          console.warn(`Unable to preload surface theme: ${dirtyUrl}`, error);
        });
      }).catch((error) => console.warn('Unable to resolve surface theme URL', error));
    },

    // theme: a LEVEL_THEMES entry (see levels.js). Only grime changes between
    // levels; the grass outside and white polystyrene underneath stay stable.
    async setTheme(theme) {
      const requestId = ++requestedThemeId;
      // Claim a matching preloaded texture synchronously, before the dynamic
      // URL import yields and the following wave can replace the preload slot.
      requestedDirtyUrl = preloadedThemeId === theme.id ? preloadedDirtyUrl : null;
      try {
        const dirtyUrl = await theme.dirtyTexUrl();
        if (requestId !== requestedThemeId) return;
        requestedDirtyUrl = dirtyUrl;
        const newDirty = await getDirtyTexture(dirtyUrl);
        if (requestId !== requestedThemeId) {
          if (dirtyUrl !== preloadedDirtyUrl) releaseDirtyTexture(dirtyUrl);
          return;
        }

        const u = material.uniforms;
        const oldDirtyUrl = currentDirtyUrl;
        currentDirtyUrl = dirtyUrl;
        u.dirtySurface.value = newDirty;
        if (preloadedDirtyUrl === dirtyUrl) {
          preloadedDirtyUrl = null;
          preloadedThemeId = null;
        }
        requestedDirtyUrl = null;
        releaseDirtyTexture(oldDirtyUrl);

        u.tileScale.value = theme.tileScale;
        u.dirtyLift.value = theme.dirtyLift;
        u.dirtyTintBase.value.fromArray(theme.dirtyTintBase);
        u.dirtyTintLine.value.fromArray(theme.dirtyTintLine);
      } catch (error) {
        if (requestId === requestedThemeId) {
          requestedDirtyUrl = null;
          console.warn(`Keeping the current surface after a theme load failed: ${theme.name}`, error);
        }
      }
    },

    // region: a level shape's `region` descriptor (see levels.js).
    // Renders the play-region boundary directly on the surface so the zone
    // is actually visible, not just implied by where dirt chunks spawn.
    setRegion(region) {
      const u = material.uniforms;
      const typeIndex = { full: 0, ellipse: 1, ring: 2, band: 3, corners: 4, rect: 5 }[region.type] ?? 0;
      u.regionType.value = typeIndex;
      switch (region.type) {
        case 'ellipse':
          u.regionParams.value.set(region.rx, region.ry, region.cx || 0, region.cy || 0);
          break;
        case 'rect':
          u.regionParams.value.set(region.halfW, region.halfH, region.cx || 0, region.cy || 0);
          break;
        case 'ring':
          u.regionParams.value.set(region.rxOuter, region.ryOuter, region.rxInner, region.ryInner);
          break;
        case 'band':
          u.regionParams.value.set(region.perpX, region.perpY, region.halfWidth, 0);
          break;
        case 'corners':
          u.regionParams.value.set(region.cornerW, region.cornerH, region.marginX, region.marginY);
          break;
        default:
          u.regionParams.value.set(0, 0, 0, 0);
      }
      rebuildCleanSamples(region);
    },

    // Fraction (0..1) of the play region that reads as visually clean — the
    // level-completion signal. Chunks are bonus targets; this is the job.
    cleanFraction() {
      if (cleanSamplesDirty) {
        const total = cleanSampleIndices.length;
        if (total === 0) {
          cleanFractionCache = 0;
        } else {
          let cleaned = 0;
          for (let i = 0; i < total; i++) {
            if (maskData[cleanSampleIndices[i]] >= CLEAN_BYTE) cleaned++;
          }
          cleanFractionCache = cleaned / total;
        }
        cleanSamplesDirty = false;
      }
      return cleanFractionCache;
    },

    // tier: current NOZZLE_TIERS entry; powerJetActive: force near-instant full clean
    setStampParams(tier, powerJetActive) {
      stampHalfL_px = tier.stampHalfL_px;
      stampHalfH_px = tier.stampHalfH_px;
      stampRate = powerJetActive ? POWER_JET_RATE : (tier.stampFraction * 255 / NOMINAL_PASS_TIME);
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
      cleanSamplesDirty = false;
    },
  };
}
