import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js';

import { createSurface } from './surface.js';
import { DirtSystem } from './dirtSystem.js';
import { VegetationSystem } from './vegetation.js';
import { Spray } from './spray.js';
import { Effects } from './effects.js';
import { WaterJet } from './waterJet.js';
import { UI } from './ui.js';
import { initAudio, setSprayActive, playImpact, playComboTierUp, playCleanFanfare, startPowerJetMusic, stopPowerJetMusic, playUpgradeChime } from './audio.js';
import {
  NOZZLE_TIERS,
  NOZZLE_SHAPES,
  composeTierShape,
  pressureProgressState,
  tierForRank,
} from './progression.js';
import { LEVEL_GENERATOR_VERSION, levelForWave, nextLevelForWave } from './levels.js';
import { loadProgress, saveProgress, computeParForWave, computeStars, advanceStreak } from './streak.js';

const PLAYER_STORAGE_KEYS = [
  'pw_progress',
  'pw_highScore',
  'pw_highWave',
  'pw_pressureUnlockScore',
];
const POWER_SURGE_IMPACT_MULTIPLIER = 1.45;
const COMPLETION_RESULTS_DELAY = 1.08;
const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  ?? false;

function resetPlayerProgress() {
  try {
    for (const key of PLAYER_STORAGE_KEYS) localStorage.removeItem(key);
  } catch {
    // If storage is unavailable there is no persisted state to clear.
  }
  window.location.reload();
}

// ── Chromatic aberration shader ───────────────────────────────────────────────
const ChromaticAbShader = {
  uniforms: {
    tDiffuse:   { value: null },
    caStrength: { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float caStrength;
    varying vec2 vUv;
    void main() {
      vec2 offset = (vUv - 0.5) * caStrength;
      float r = texture2D(tDiffuse, vUv + offset).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - offset).b;
      gl_FragColor = vec4(r, g, b, 1.0);
    }
  `,
};

// ── Renderer ──────────────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;
let devRenderFrameInfo = null;
if (import.meta.env.DEV) renderer.info.autoReset = false;
document.body.appendChild(renderer.domElement);

// ── Scene ─────────────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x4fc3f7);
scene.fog = new THREE.Fog(0x4fc3f7, 30, 65);

// ── Camera ────────────────────────────────────────────────────────────────────
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 3, 14);
camera.lookAt(0, 4, 0);
const cameraBase = camera.position.clone();

// ── Post-processing pipeline ──────────────────────────────────────────────────
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.6, 0.4, 0.82
);
composer.addPass(bloomPass);

// Chromatic aberration — pulses on large blasts
const caPass = new ShaderPass(ChromaticAbShader);
caPass.uniforms.caStrength.value = 0.0;
composer.addPass(caPass);

// Vignette — always-on, mild
const vigPass = new ShaderPass(VignetteShader);
vigPass.uniforms.offset.value = 0.9;
vigPass.uniforms.darkness.value = 1.05;
composer.addPass(vigPass);

// SMAA — anti-alias (composer bypasses WebGL MSAA)
const smaaPass = new SMAAPass(window.innerWidth * renderer.getPixelRatio(), window.innerHeight * renderer.getPixelRatio());
composer.addPass(smaaPass);

if (import.meta.env.DEV) {
  window.__POWERWASHER_RENDER_INFO__ = () => {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    let meshes = 0;
    let instancedMeshes = 0;
    let points = 0;
    let lines = 0;
    let renderables = 0;
    let triangles = 0;
    scene.traverse((object) => {
      if (object.geometry) geometries.add(object.geometry);
      if (!object.isMesh && !object.isPoints && !object.isLine) return;
      renderables++;
      if (object.isMesh) meshes++;
      if (object.isPoints) points++;
      if (object.isLine) lines++;
      if (object.isInstancedMesh) instancedMeshes++;
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
      objectMaterials.filter(Boolean).forEach((material) => {
        materials.add(material);
        Object.values(material).forEach((value) => {
          if (value?.isTexture) textures.add(value);
        });
        Object.values(material.uniforms || {}).forEach((uniform) => {
          if (uniform?.value?.isTexture) textures.add(uniform.value);
        });
      });
      const geometry = object.geometry;
      if (!geometry || !object.isMesh) return;
      const baseTriangles = geometry.index
        ? geometry.index.count / 3
        : (geometry.attributes.position?.count || 0) / 3;
      triangles += baseTriangles * (object.isInstancedMesh ? object.count : 1);
    });
    const estimatedTextureBytes = [...textures].reduce((total, texture) => {
      const image = texture.image;
      const width = image?.width || image?.videoWidth || 0;
      const height = image?.height || image?.videoHeight || 0;
      const channels = texture.format === THREE.RedFormat ? 1
        : texture.format === THREE.RGFormat ? 2
          : texture.format === THREE.RGBFormat ? 3
            : 4;
      const mipFactor = texture.generateMipmaps === false ? 1 : 4 / 3;
      return total + width * height * channels * mipFactor;
    }, 0);
    return {
      scene: {
        meshes,
        instancedMeshes,
        points,
        lines,
        renderables,
        geometries: geometries.size,
        materials: materials.size,
        triangles: Math.round(triangles),
      },
      memory: { ...renderer.info.memory },
      sceneTextures: textures.size,
      estimatedSceneTextureMiB: Math.round(estimatedTextureBytes / 1024 / 1024),
      pixelRatio: renderer.getPixelRatio(),
      maxTextureSize: renderer.capabilities.maxTextureSize,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      composerPasses: composer.passes.length,
      lastFrame: devRenderFrameInfo ? { ...devRenderFrameInfo } : null,
      programs: renderer.info.programs?.length || 0,
    };
  };
}

// ── Lights ────────────────────────────────────────────────────────────────────
scene.add(new THREE.HemisphereLight(0xeef5ff, 0x6fa83c, 2.4));
const key = new THREE.DirectionalLight(0xfff4e0, 3.8);
key.position.set(6, 12, 10);
scene.add(key);
const rim = new THREE.DirectionalLight(0x88ccff, 1.4);
rim.position.set(-8, 4, -6);
scene.add(rim);

// ── Game objects ──────────────────────────────────────────────────────────────
const clock  = new THREE.Clock();
const surface = createSurface(scene);
const surfaceMesh = surface.mesh;
surface.setViewportSize(renderer.domElement.width, renderer.domElement.height);
const dirt   = new DirtSystem(scene, surfaceMesh);
const vegetation = new VegetationSystem(surfaceMesh, renderer);
const spray  = new Spray(scene, camera);
const effects = new Effects(scene, camera);
const jet    = new WaterJet(scene, camera);
const impactDirection = new THREE.Vector3(0, 0, -1);

function applyScenePan(x, y) {
  surface.setPan(x, y);
  dirt.setOffset(x, y);
  vegetation.setPan(x, y);
}

// ── Performance progression + generated campaign state ──────────────────────
let progress = loadProgress();
// Persist a newly created campaign seed before the first result so reloading a
// fresh run cannot silently reroll its future layouts or deterministic debris.
saveProgress(progress);
const ui = new UI({
  onResetProgress: resetPlayerProgress,
  onNextLevel: () => advanceToNextWave(),
});

let waveNumber = progress.pendingResult?.completedLevel
  ?? (progress.levelIndex > 0 ? progress.levelIndex : 1);
let currentLevel = levelForWave(
  waveNumber,
  progress.campaignSeed,
  progress.generatorVersion,
);
let currentPanLimits = { ...currentLevel.shape.panLimits };
let currentTier = tierForRank(progress.pressureTier);
let currentShape = NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0];
let pendingPressureEvent = null;

function currentImpactPressure() {
  const basePressure = currentTier.impactPressure ?? THREE.MathUtils.lerp(
    0.82,
    1.45,
    currentTier.id / Math.max(1, NOZZLE_TIERS.length - 1)
  );
  return basePressure * (ui.powerActive ? POWER_SURGE_IMPACT_MULTIPLIER : 1);
}

function applyComposed() {
  const composed = composeTierShape(currentTier, currentShape);
  spray.setTier(composed);
  jet.setTier(composed);
  surface.setStampParams(
    composed,
    ui.powerActive,
    currentLevel.difficulty.grimeResistance,
  );
}

function applyTier(tier, { announce = false, demoted = false } = {}) {
  currentTier = tier;
  applyComposed();
  ui.setNozzleTier(tier);
  if (announce) {
    ui.showUpgradeBanner(tier, demoted);
    playUpgradeChime();
  }
}

function applyShape(shape) {
  currentShape = shape;
  applyComposed();
  ui.setShapeDisplay(shape, progress.streakCount, progress.shields);
}

function syncPressureProgress() {
  ui.setNozzleProgress(pressureProgressState(progress, waveNumber));
}

applyTier(currentTier);
applyShape(currentShape);
syncPressureProgress();

// ── Wave state ────────────────────────────────────────────────────────────────
let respawnPending = false;
let waveAdvanceCommitted = false;
let currentWavePieceCount = 0;
let currentWavePar = null;
let gameReady = false;
let completionReveal = null;

function showCompletionReveal(reveal) {
  ui.showCleanMessage(
    reveal.levelName,
    reveal.rating,
    reveal.streakEvent,
    reveal.pressureEvent,
    reveal.nextLevel,
    reveal.summary,
    reveal.recordEvent,
  );
}

ui.setGameReady(false);
const initialSurfaceThemeReady = surface.setTheme(currentLevel);
dirt.setTheme(currentLevel);
dirt.setShape(currentLevel.shape);
surface.setRegion(currentLevel.region);
vegetation.setLevel(currentLevel);

function startWave() {
  dirt.setWave(waveNumber);
  const count = dirt.spawn();
  currentWavePieceCount = count;
  currentWavePar = computeParForWave(
    waveNumber,
    count,
    currentLevel.difficulty,
    composeTierShape(currentTier, currentShape),
  );
  ui.startWave(waveNumber, count, {
    levelName: currentLevel.name,
    zoneLabel: currentLevel.archetype === 'walkway'
      ? `${currentLevel.shape.name.toUpperCase()} · WALKWAY`
      : currentLevel.archetype === 'maze'
        ? `${currentLevel.shape.name.toUpperCase()} · LEGACY GRID`
      : `${currentLevel.shape.name.toUpperCase()} BOUNDARY`,
  });
  syncPressureProgress();
  surface.preloadTheme(nextLevelForWave(
    waveNumber,
    progress.campaignSeed,
    Math.max(progress.generatorVersion, LEVEL_GENERATOR_VERSION),
  ));
}
startWave();
initialSurfaceThemeReady.finally(() => {
  gameReady = true;
  ui.setGameReady(true);
});

// A banked result survives reload. Restore its modal instead of replaying and
// rating the same level repeatedly.
if (progress.pendingResult?.completedLevel === waveNumber) {
  const pending = progress.pendingResult;
  respawnPending = true;
  initialSurfaceThemeReady.then(() => {
    surface.complete({ animate: false });
    ui.hideTitle();
    ui.endWaveState();
    ui.showCleanMessage(
      pending.levelName || currentLevel.name,
      pending.rating,
      pending.streakEvent,
      pending.pressureEvent,
      pending.nextLevel,
      pending.summary,
      pending.recordEvent,
    );
  });
}

if (import.meta.env.DEV) {
  const feedbackWorldPos = new THREE.Vector3();
  const feedbackNdc = new THREE.Vector3();
  window.__POWERWASHER_FEEDBACK_INFO__ = () => ({
    stream: {
      tierId: currentTier.id,
      tierName: currentTier.name,
      active: spray.active,
      hasSurfaceHit: spray.hasSurfaceHit,
      aim: sprayAimInfo(),
      pressure: currentImpactPressure(),
      surgeActive: ui.powerActive,
      incomingDirection: impactDirection.toArray(),
    },
    targets: dirt.objects.map((mesh) => {
      mesh.getWorldPosition(feedbackWorldPos);
      const worldPosition = feedbackWorldPos.toArray();
      feedbackNdc.copy(feedbackWorldPos).project(camera);
      const reaction = mesh.userData.resistReaction;
      const screen = {
        x: (feedbackNdc.x + 1) * 0.5 * window.innerWidth,
        y: (1 - feedbackNdc.y) * 0.5 * window.innerHeight,
        visible: Math.abs(feedbackNdc.x) <= 1
          && Math.abs(feedbackNdc.y) <= 1
          && feedbackNdc.z >= -1
          && feedbackNdc.z <= 1,
      };
      feedbackNdc.copy(feedbackWorldPos)
        .addScaledVector(dirt.normal, -feedbackWorldPos.dot(dirt.normal))
        .project(camera);
      return {
        id: mesh.uuid,
        isArmored: !!mesh.userData.isArmored,
        sizeClass: mesh.userData.sizeClass,
        hp: dirt.hitPointsFor(mesh),
        maxHp: mesh.userData.maxHp || 1,
        worldPosition,
        screen,
        aimScreen: {
          x: (feedbackNdc.x + 1) * 0.5 * window.innerWidth,
          y: (1 - feedbackNdc.y) * 0.5 * window.innerHeight,
          visible: Math.abs(feedbackNdc.x) <= 1
            && Math.abs(feedbackNdc.y) <= 1
            && feedbackNdc.z >= -1
            && feedbackNdc.z <= 1,
        },
        response: reaction ? {
          active: reaction.active,
          elapsed: reaction.elapsed,
          currentTiltRadians: reaction.currentTilt,
          targetTiltRadians: reaction.targetTilt,
          flutterRadians: reaction.flutterAmplitude,
          pressure: reaction.pressure,
          tangent: reaction.tangent.toArray(),
          hingeAxis: reaction.axis.toArray(),
          anchorDrift: mesh.position.distanceTo(reaction.restPosition),
        } : null,
      };
    }),
    effects: {
      activeBlasts: effects.blasts.length,
      activeResponses: dirt.objects.filter(
        (mesh) => mesh.userData.resistReaction?.active
      ).length,
      activeDroplets: effects._droplets.length,
      surfaceImpact: effects.surfaceImpactInfo(),
      blasts: effects.blasts.map((blast) => ({
        id: blast.mesh.uuid,
        pressure: blast.pressure,
        age: blast.age,
        life: blast.life,
        initialSpeed: blast.initialSpeed,
        outwardSpeed: blast.launchVelocity.dot(
          blast.mesh.userData.normal || dirt.normal
        ),
        scale: blast.mesh.scale.x,
        launchVelocity: blast.launchVelocity.toArray(),
        position: blast.mesh.position.toArray(),
      })),
    },
  });
  window.__POWERWASHER_TEST_INPUT__ = {
    aimAt(x, y) { return setSprayAim(x, y); },
    setSpraying(active) { spray.setActive(active); },
    hideTitle() { ui.hideTitle(); },
    completeLevel(fraction = 1) { surface.debugFillCleanMask(fraction); },
    setPan(x, y) {
      panVel.set(0, 0);
      panOffset.set(
        THREE.MathUtils.clamp(x, currentPanLimits.minX, currentPanLimits.maxX),
        THREE.MathUtils.clamp(y, currentPanLimits.minY, currentPanLimits.maxY),
      );
      applyScenePan(panOffset.x, panOffset.y);
      return panOffset.toArray();
    },
    projectSurfacePoint(x, y, panX = panOffset.x, panY = panOffset.y) {
      return projectSurfacePoint(x, y, panX, panY);
    },
    buildupAt(x, y) {
      return surface.debugBuildupAt(x, y);
    },
    layout() {
      return { screen: actionScreenRect(), viewport: measureSurfaceViewport() };
    },
  };
  window.__POWERWASHER_LEVEL_INFO__ = () => ({
    ready: gameReady,
    level: {
      id: currentLevel.id,
      index: currentLevel.index,
      seed: currentLevel.seed,
      campaignSeed: currentLevel.campaignSeed,
      generatorVersion: currentLevel.generatorVersion,
      name: currentLevel.name,
      zoneName: currentLevel.zoneName,
      archetype: currentLevel.archetype,
      dirtyAssetKey: currentLevel.dirtyAssetKey,
      cleanAssetKey: currentLevel.cleanAssetKey,
      signature: currentLevel.region.signature,
      playableArea: currentLevel.region.playableArea,
      bounds: { ...currentLevel.region.bounds },
      topology: currentLevel.topology ? { ...currentLevel.topology } : null,
      difficulty: { ...currentLevel.difficulty },
      debris: { ...currentLevel.debris },
    },
    progression: {
      pressureRating: progress.pressureRating,
      pressureTier: progress.pressureTier,
      streakCount: progress.streakCount,
      shapeRank: progress.shapeRank,
      shields: progress.shields,
      pendingResult: !!progress.pendingResult,
    },
    loadout: {
      pressure: currentTier.name,
      pattern: currentShape.name,
      effective: composeTierShape(currentTier, currentShape),
    },
    navigation: {
      pan: panOffset.toArray(),
      limits: { ...currentPanLimits },
      reachability: navigationReachability(),
    },
    surface: surface.debugInfo(),
    vegetation: vegetation.debugInfo(),
    par: currentWavePar ? { ...currentWavePar } : null,
    debris: {
      active: dirt.objects.length,
      armored: dirt.objects.filter((mesh) => mesh.userData.isArmored).length,
      clusters: dirt.objects.filter((mesh) => mesh.userData.isCluster).length,
      gold: dirt.objects.filter((mesh) => mesh.userData.isGold).length,
    },
  });
}

async function advanceToNextWave() {
  if (!respawnPending || waveAdvanceCommitted) return;
  waveAdvanceCommitted = true;
  gameReady = false;
  completionReveal = null;
  ui.setGameReady(false);

  const bankedResult = progress.pendingResult;
  const pressureEvent = bankedResult?.pressureEvent || pendingPressureEvent;
  waveNumber = bankedResult?.nextLevel || (waveNumber + 1);
  progress = {
    ...progress,
    generatorVersion: LEVEL_GENERATOR_VERSION,
    levelIndex: waveNumber,
    pendingResult: null,
  };
  saveProgress(progress);
  currentLevel = levelForWave(
    waveNumber,
    progress.campaignSeed,
    progress.generatorVersion,
  );
  const surfaceThemeReady = surface.setTheme(currentLevel);
  dirt.setTheme(currentLevel);
  dirt.setShape(currentLevel.shape);
  surface.setRegion(currentLevel.region);
  vegetation.setLevel(currentLevel);
  // Keep the result modal (and its busy Next button) in place until the exact
  // dirty/substrate pair is decoded, preventing a one-frame wrong reveal.
  await surfaceThemeReady;
  ui.hideCleanMessage();
  configurePanForCurrentLevel(true);
  panVel.set(0, 0);
  applyScenePan(panOffset.x, panOffset.y);
  dirt.resetChunks();
  surface.resetMask();
  effects.resetSurfaceImpact();
  timescale = 1.0;
  slowMoTimer = 0;
  caTimer = 0;
  caPass.uniforms.caStrength.value = 0;
  shakeAmt = 0;
  camera.position.copy(cameraBase);
  applyTier(tierForRank(progress.pressureTier));
  applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);
  startWave();
  respawnPending = false;
  waveAdvanceCommitted = false;
  pendingPressureEvent = null;
  gameReady = true;
  ui.setGameReady(true);
  if (pressureEvent?.type === 'pressure-promoted' || pressureEvent?.type === 'pressure-demoted') {
    applyTier(tierForRank(progress.pressureTier), {
      announce: true,
      demoted: pressureEvent.type === 'pressure-demoted',
    });
  }
}

// ── Camera shake ──────────────────────────────────────────────────────────────
let shakeAmt = 0;

// ── Slow-mo + chromatic aberration state ─────────────────────────────────────
let timescale   = 1.0;
let slowMoTimer = 0;
let caTimer     = 0;
const SLOW_MO_DURATION = 0.4;
const SLOW_MO_SCALE    = 0.25;

// ── Pan state ─────────────────────────────────────────────────────────────────
const panOffset = new THREE.Vector2(0, 0);
const panVel    = new THREE.Vector2(0, 0);
let prevMX = window.innerWidth / 2;
let prevMY = window.innerHeight / 2;
const PAN_SPEED = 0.008;
const PAN_DECAY = 0.82;
const ACTION_SCREEN_MARGIN_PX = 8;
// The max spray's short-axis support projects to roughly 30px. Keeping its
// center 32px above the live HUD prevents the wash action from disappearing
// beneath any desktop, portrait, landscape, or safe-area breakpoint.
const ACTION_HUD_GAP_PX = 32;
const navigationRaycaster = new THREE.Raycaster();
const navigationPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
  surface.normal,
  surfaceMesh.position,
);
const navigationHit = new THREE.Vector3();

function actionScreenRect() {
  const occlusion = ui.actionOcclusion(ACTION_HUD_GAP_PX);
  const left = ACTION_SCREEN_MARGIN_PX;
  const top = ACTION_SCREEN_MARGIN_PX;
  const right = Math.max(left + 1, window.innerWidth - ACTION_SCREEN_MARGIN_PX);
  const bottom = Math.max(
    top + 1,
    Math.min(window.innerHeight - ACTION_SCREEN_MARGIN_PX, occlusion.safeBottom),
  );
  return { left, top, right, bottom, hud: occlusion.hud };
}

function screenToNdc(x, y) {
  return {
    x: x / window.innerWidth * 2 - 1,
    y: 1 - y / window.innerHeight * 2,
  };
}

function measureSurfaceViewport() {
  camera.updateMatrixWorld();
  surfaceMesh.updateMatrixWorld();
  const screen = actionScreenRect();
  const points = [];
  const corners = [
    { screenX: screen.left, screenY: screen.bottom, horizontal: 'left', vertical: 'bottom' },
    { screenX: screen.left, screenY: screen.top, horizontal: 'left', vertical: 'top' },
    { screenX: screen.right, screenY: screen.bottom, horizontal: 'right', vertical: 'bottom' },
    { screenX: screen.right, screenY: screen.top, horizontal: 'right', vertical: 'top' },
  ];
  for (const corner of corners) {
    const ndc = screenToNdc(corner.screenX, corner.screenY);
    navigationRaycaster.setFromCamera(ndc, camera);
    const hit = navigationRaycaster.ray.intersectPlane(navigationPlane, navigationHit);
    if (!hit) continue;
    points.push({ ...corner, ...ndc, local: surfaceMesh.worldToLocal(hit.clone()) });
  }
  if (points.length !== 4) return null;
  // The perspective footprint is a trapezoid. Use the rectangle inscribed in
  // all four edges, not its optimistic AABB; portrait screens are much narrower
  // at the near/bottom edge than at the far/top edge.
  const left = points.filter((point) => point.horizontal === 'left').map((point) => point.local.x);
  const right = points.filter((point) => point.horizontal === 'right').map((point) => point.local.x);
  const bottom = points.filter((point) => point.vertical === 'bottom').map((point) => point.local.y);
  const top = points.filter((point) => point.vertical === 'top').map((point) => point.local.y);
  const viewport = {
    minX: Math.max(...left),
    maxX: Math.min(...right),
    minY: Math.max(...bottom),
    maxY: Math.min(...top),
  };
  return viewport.minX < viewport.maxX && viewport.minY < viewport.maxY
    ? viewport
    : null;
}

function configurePanForCurrentLevel(resetToCenter = false) {
  const viewport = measureSurfaceViewport();
  if (!viewport) {
    currentPanLimits = { ...currentLevel.shape.panLimits };
    if (resetToCenter) {
      panOffset.set(currentLevel.shape.startPan.x, currentLevel.shape.startPan.y);
    }
    return;
  }

  const bounds = currentLevel.region.bounds;
  const viewCenterX = (viewport.minX + viewport.maxX) / 2;
  const viewCenterY = (viewport.minY + viewport.maxY) / 2;
  const viewSpanX = viewport.maxX - viewport.minX;
  const viewSpanY = viewport.maxY - viewport.minY;
  const regionSpanX = bounds.maxX - bounds.minX;
  const regionSpanY = bounds.maxY - bounds.minY;
  const centerX = (bounds.minX + bounds.maxX) / 2 - viewCenterX;
  const centerY = (bounds.minY + bounds.maxY) / 2 - viewCenterY;

  const minX = regionSpanX <= viewSpanX ? centerX : bounds.minX - viewport.minX;
  const maxX = regionSpanX <= viewSpanX ? centerX : bounds.maxX - viewport.maxX;
  const minY = regionSpanY <= viewSpanY ? centerY : bounds.minY - viewport.minY;
  const maxY = regionSpanY <= viewSpanY ? centerY : bounds.maxY - viewport.maxY;
  currentPanLimits = { minX, maxX, minY, maxY };

  if (resetToCenter) {
    panOffset.set(
      THREE.MathUtils.clamp(centerX, minX, maxX),
      THREE.MathUtils.clamp(centerY, minY, maxY),
    );
  } else {
    panOffset.set(
      THREE.MathUtils.clamp(panOffset.x, minX, maxX),
      THREE.MathUtils.clamp(panOffset.y, minY, maxY),
    );
  }
}

function projectSurfacePoint(logicalX, logicalY, panX = panOffset.x, panY = panOffset.y) {
  camera.updateMatrixWorld();
  surfaceMesh.updateMatrixWorld();
  const world = surfaceMesh.localToWorld(new THREE.Vector3(
    logicalX - panX,
    logicalY - panY,
    0,
  ));
  const ndc = world.project(camera);
  const screen = actionScreenRect();
  const screenX = (ndc.x + 1) * 0.5 * window.innerWidth;
  const screenY = (1 - ndc.y) * 0.5 * window.innerHeight;
  return {
    x: ndc.x,
    y: ndc.y,
    screenX,
    screenY,
    visible: Math.abs(ndc.x) <= 1.001 && Math.abs(ndc.y) <= 1.001,
    actionSafe: screenX >= screen.left - 1
      && screenX <= screen.right + 1
      && screenY >= screen.top - 1
      && screenY <= screen.bottom + 1,
  };
}

function navigationReachability() {
  const viewport = measureSurfaceViewport();
  if (!viewport) return null;
  const screen = actionScreenRect();
  const bounds = currentLevel.region.bounds;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  const viewCenterX = (viewport.minX + viewport.maxX) / 2;
  const viewCenterY = (viewport.minY + viewport.maxY) / 2;

  const centerPanX = THREE.MathUtils.clamp(
    centerX - viewCenterX,
    currentPanLimits.minX,
    currentPanLimits.maxX,
  );
  const centerPanY = THREE.MathUtils.clamp(
    centerY - viewCenterY,
    currentPanLimits.minY,
    currentPanLimits.maxY,
  );
  return {
    screen,
    viewport,
    travel: {
      x: currentPanLimits.maxX - currentPanLimits.minX,
      y: currentPanLimits.maxY - currentPanLimits.minY,
    },
    left: projectSurfacePoint(bounds.minX, centerY, currentPanLimits.minX, centerPanY),
    right: projectSurfacePoint(bounds.maxX, centerY, currentPanLimits.maxX, centerPanY),
    bottom: projectSurfacePoint(centerX, bounds.minY, centerPanX, currentPanLimits.minY),
    top: projectSurfacePoint(centerX, bounds.maxY, centerPanX, currentPanLimits.maxY),
  };
}

function setSprayAim(clientX, clientY) {
  const screen = actionScreenRect();
  const x = THREE.MathUtils.clamp(clientX, screen.left, screen.right);
  const y = THREE.MathUtils.clamp(clientY, screen.top, screen.bottom);
  spray.setMouse(x, y);
  return { x, y };
}

function sprayAimInfo() {
  const screen = actionScreenRect();
  const screenX = (spray.ndc.x + 1) * 0.5 * window.innerWidth;
  const screenY = (1 - spray.ndc.y) * 0.5 * window.innerHeight;
  return {
    screenX,
    screenY,
    actionSafe: screenX >= screen.left - 1
      && screenX <= screen.right + 1
      && screenY >= screen.top - 1
      && screenY <= screen.bottom + 1,
  };
}

configurePanForCurrentLevel(true);
applyScenePan(panOffset.x, panOffset.y);

// ── Input ─────────────────────────────────────────────────────────────────────
let audioReady = false;

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (!gameReady) return;
  if (respawnPending) return;
  prevMX = e.clientX;
  prevMY = e.clientY;
  setSprayAim(e.clientX, e.clientY);
  if (!audioReady) { initAudio(); audioReady = true; }
  ui.hideTitle();
  spray.setActive(true);
  setSprayActive(true);
});
window.addEventListener('pointerup',    (e) => { if (e.button === 0) { spray.setActive(false); setSprayActive(false); } });
window.addEventListener('pointerleave', () => { spray.setActive(false); setSprayActive(false); });
window.addEventListener('blur',         () => { spray.setActive(false); setSprayActive(false); });
window.addEventListener('contextmenu',  (e) => e.preventDefault());

window.addEventListener('pointermove', (e) => {
  const dx = e.clientX - prevMX;
  const dy = e.clientY - prevMY;
  prevMX = e.clientX;
  prevMY = e.clientY;
  if (respawnPending) return;
  panVel.x +=  dx * PAN_SPEED;
  panVel.y += -dy * PAN_SPEED;
  setSprayAim(e.clientX, e.clientY);
});

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  const pr = renderer.getPixelRatio();
  const aimX = (spray.ndc.x + 1) * 0.5 * w;
  const aimY = (1 - spray.ndc.y) * 0.5 * h;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  smaaPass.setSize(w * pr, h * pr);
  surface.setViewportSize(renderer.domElement.width, renderer.domElement.height);
  configurePanForCurrentLevel(false);
  applyScenePan(panOffset.x, panOffset.y);
  const clampedAim = setSprayAim(aimX, aimY);
  prevMX = clampedAim.x;
  prevMY = clampedAim.y;
});

// ── Game loop ─────────────────────────────────────────────────────────────────
function animate() {
  const rawDelta = Math.min(clock.getDelta(), 0.1);

  if (completionReveal) {
    completionReveal.delay -= rawDelta;
    if (completionReveal.delay <= 0) {
      const reveal = completionReveal;
      completionReveal = null;
      showCompletionReveal(reveal);
    }
  }

  // Slow-mo decay
  if (slowMoTimer > 0) {
    slowMoTimer -= rawDelta;
    timescale = slowMoTimer > 0 ? SLOW_MO_SCALE : 1.0;
    if (slowMoTimer <= 0) timescale = 1.0;
  }
  const delta = rawDelta * timescale;

  // CA decay
  if (caTimer > 0) {
    caTimer -= rawDelta;
    caPass.uniforms.caStrength.value = Math.max(0, caTimer / 0.1) * 0.025;
    if (caTimer <= 0) caPass.uniforms.caStrength.value = 0;
  }

  // Pan
  panOffset.addScaledVector(panVel, 1);
  panVel.multiplyScalar(PAN_DECAY);
  const panLimits = currentPanLimits;
  const clampedPanX = THREE.MathUtils.clamp(panOffset.x, panLimits.minX, panLimits.maxX);
  const clampedPanY = THREE.MathUtils.clamp(panOffset.y, panLimits.minY, panLimits.maxY);
  if (clampedPanX !== panOffset.x) panVel.x = 0;
  if (clampedPanY !== panOffset.y) panVel.y = 0;
  panOffset.set(clampedPanX, clampedPanY);
  applyScenePan(panOffset.x, panOffset.y);
  if (!respawnPending) {
    dirt.revealChunks(panOffset.x, panOffset.y);
    ui.syncTargets(dirt.objects.length);
  }

  const { powerJetStarted, powerJetEnded } = ui.update(delta);
  if (powerJetStarted) {
    startPowerJetMusic();
    jet.setPower(1);
    surface.setStampParams(
      composeTierShape(currentTier, currentShape),
      true,
      currentLevel.difficulty.grimeResistance,
    );
  }
  if (powerJetEnded) {
    stopPowerJetMusic();
    jet.setPower(0);
    surface.setStampParams(
      composeTierShape(currentTier, currentShape),
      false,
      currentLevel.difficulty.grimeResistance,
    );
  }

  const hits = spray.update(delta, dirt);
  const prevMultiplier = ui.multiplier;
  const incomingDirection = jet.getFlowDirection(spray.cursorPos, impactDirection);
  const impactPressure = currentImpactPressure();
  const hasSurfaceImpact = spray.active && spray.hasSurfaceHit && !respawnPending;
  const armorDamage = composeTierShape(currentTier, currentShape).armorDamage;
  let frameShakeSq = 0;

  for (const mesh of hits) {
    const result = dirt.hit(mesh, {
      forceDestroy: ui.powerActive,
      incomingDirection,
      impactPoint: spray.cursorPos,
      pressure: impactPressure,
      armorDamage,
    });
    if (!result || result.type === 'damaged') {
      // Armored hit — cling feedback is authored in DirtSystem.update().
      playImpact('small');
      const resistedShake = Math.min(0.025, 0.008 * (result?.feedbackStrength || impactPressure));
      frameShakeSq += resistedShake * resistedShake;
      continue;
    }

    if (result.type === 'split') {
      // Blast the cluster piece, new children stay on surface
      const multiplier = ui.hit();
      const powerAdjustedPoints = mesh.userData.points * (ui.powerActive ? 2 : 1);
      const shakeAdd = effects.blast(mesh, powerAdjustedPoints, multiplier, {
        pressure: impactPressure,
        incomingDirection,
      });
      dirt.remove(mesh);
      ui.addPoints(powerAdjustedPoints, multiplier);
      ui.clearPip();
      playImpact('large');
      frameShakeSq += shakeAdd * shakeAdd;
      // Children are already added to dirt by _spawnSmallAt
      continue;
    }

    // Normal destroy
    const basePoints = mesh.userData.points;
    const multiplier = ui.hit();
    if (multiplier > prevMultiplier && multiplier > 1) playComboTierUp(multiplier);

    const powerAdjustedPoints = basePoints * (ui.powerActive ? 2 : 1);
    const shakeAdd = effects.blast(mesh, powerAdjustedPoints, multiplier, {
      pressure: impactPressure,
      incomingDirection,
    });
    dirt.remove(mesh);
    ui.addPoints(powerAdjustedPoints, multiplier);
    ui.clearPip();
    playImpact(mesh.userData.sizeClass);
    frameShakeSq += shakeAdd * shakeAdd;

    // Chromatic aberration pulse on large hits
    if (mesh.userData.sizeClass === 'large' || mesh.userData.isGold) {
      caTimer = 0.1;
    }
  }

  // Wide nozzles can remove several pieces in one pulse. Root-sum-square keeps
  // that burst weighty without pinning camera shake to its safety cap.
  if (frameShakeSq > 0) {
    shakeAmt = Math.min(0.14, Math.hypot(shakeAmt, Math.sqrt(frameShakeSq)));
  }

  // Splitting clusters can add targets during the hit loop. Reconcile once
  // more so the bonus-debris counter never flashes clear early.
  if (hits.length > 0 && !respawnPending) ui.syncTargets(dirt.objects.length);

  // Generated jobs require both global coverage and meaningful coverage in
  // every occupied 3×3 sector, so a strong nozzle cannot skip whole bends.
  const cleanStatus = respawnPending
    ? { global: 1, minSector: 1 }
    : surface.cleanStatus();
  const completionTarget = currentLevel.difficulty.completionTarget;
  const sectorTarget = currentLevel.difficulty.sectorTarget;
  const displayedClearance = Math.min(
    cleanStatus.global / completionTarget,
    sectorTarget > 0 ? cleanStatus.minSector / sectorTarget : 1,
  );
  if (!respawnPending) ui.setSurfaceProgress(displayedClearance, 1);
  const surfaceComplete = cleanStatus.global >= completionTarget
    && (sectorTarget <= 0 || cleanStatus.minSector >= sectorTarget);
  if (surfaceComplete && !respawnPending) {
    respawnPending = true;
    panVel.set(0, 0);
    spray.setActive(false);
    setSprayActive(false);

    // Finish flourish used to fire on the last chunk; now it marks the final
    // wash pass that completes the surface.
    slowMoTimer = SLOW_MO_DURATION;
    timescale = SLOW_MO_SCALE;
    caTimer = 0.3;

    const summary = ui.getWaveStats();
    const rating = computeStars({ ...summary, ...currentWavePar });
    const recordEvent = ui.bankCompletionRecords();
    const {
      progress: nextProgress,
      event: streakEvent,
      pressureEvent,
    } = advanceStreak(progress, rating, waveNumber);
    const pendingResult = {
      completedLevel: waveNumber,
      nextLevel: waveNumber + 1,
      levelName: currentLevel.name,
      rating,
      summary,
      streakEvent,
      pressureEvent,
      recordEvent,
    };
    // Bank performance before opening the modal. Reload restores this result,
    // so a downgrade cannot be dodged and a level cannot be rated twice.
    progress = {
      ...nextProgress,
      levelIndex: waveNumber,
      pendingResult,
    };
    saveProgress(progress);
    pendingPressureEvent = pressureEvent;
    ui.endWaveState();
    stopPowerJetMusic();
    jet.setPower(0);
    applyTier(tierForRank(progress.pressureTier));
    applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);
    syncPressureProgress();

    const reveal = {
      delay: prefersReducedMotion ? 0 : COMPLETION_RESULTS_DELAY,
      levelName: currentLevel.name,
      rating,
      streakEvent,
      pressureEvent,
      nextLevel: waveNumber + 1,
      summary,
      recordEvent,
    };
    surface.complete({ animate: !prefersReducedMotion });
    if (prefersReducedMotion) {
      showCompletionReveal(reveal);
    } else {
      completionReveal = reveal;
    }
    playCleanFanfare();
  }

  // Camera shake
  if (shakeAmt > 0.001) {
    camera.position.set(
      cameraBase.x + (Math.random() - 0.5) * shakeAmt,
      cameraBase.y + (Math.random() - 0.5) * shakeAmt,
      cameraBase.z + (Math.random() - 0.5) * shakeAmt * 0.5
    );
    shakeAmt *= 0.82;
  } else {
    camera.position.copy(cameraBase);
    shakeAmt = 0;
  }

  // Permanent cleaning and transient pressure feedback share one explicit hit
  // flag, so a valid world-origin impact is accepted and a stale ray miss is not.
  surface.updateImpact(
    hasSurfaceImpact,
    spray.cursorPos,
    panOffset.x,
    panOffset.y,
    incomingDirection,
    impactPressure,
    rawDelta,
  );
  effects.surfaceImpact(
    hasSurfaceImpact,
    spray.cursorPos,
    surface.normal,
    incomingDirection,
    impactPressure,
    rawDelta,
  );
  if (hasSurfaceImpact) {
    surface.stamp(spray.cursorPos, panOffset.x, panOffset.y, delta);
  }

  dirt.update(delta);
  effects.update(delta);
  jet.update(delta, hasSurfaceImpact, spray.cursorPos);

  if (import.meta.env.DEV) renderer.info.reset();
  composer.render();
  if (import.meta.env.DEV) {
    devRenderFrameInfo = {
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      points: renderer.info.render.points,
      lines: renderer.info.render.lines,
    };
  }
}

renderer.setAnimationLoop(animate);
