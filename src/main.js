import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js';

import { Spray } from './spray.js';
import { Effects } from './effects.js';
import { WaterJet } from './waterJet.js';
import { SprayerRig } from './sprayerRig.js';
import { UI } from './ui.js';
import { buildOutdoorScene, buildStationScene } from './scenes.js';
import { GlobSystem } from './globSystem.js';
import { subjectForWave } from './subjects/manifest.js';
import { loadSubject, disposeSubject, WORLD_SCALE } from './subjects/subjectLoader.js';
import { brushWorldRadius } from './subjectGrime.js';
import { createEyeKit } from './eyeKit.js';
import { Disposition, STAGES } from './disposition.js';
import { createReleaseMoment } from './releaseMoments.js';
import { initAudio, setSprayActive, playImpact, playComboTierUp, playMoodStinger, playCleanFanfare, startPowerJetMusic, stopPowerJetMusic, playUpgradeChime } from './audio.js';
import {
  NOZZLE_TIERS,
  NOZZLE_SHAPES,
  composeTierShape,
  pressureProgressState,
  tierForRank,
} from './progression.js';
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
const debugPaint = new URLSearchParams(window.location.search).get('debug') === 'paint';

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
scene.background = new THREE.Color(0x9fd3ea);

// ── Camera ────────────────────────────────────────────────────────────────────
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 5, 14);
camera.lookAt(0, 3, 0);
const cameraBase = camera.position.clone();
// Camera children (the sprayer wand) only render when the camera is in the graph.
scene.add(camera);

// ── Post-processing pipeline ──────────────────────────────────────────────────
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

// High threshold: bloom belongs to genuinely emissive things (the lamp, sun,
// catchlights, sparkles) — never to lit white feathers, which sit just above
// 0.9 under the key light and were washing out surface detail.
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.42, 0.35, 0.96
);
composer.addPass(bloomPass);

const caPass = new ShaderPass(ChromaticAbShader);
caPass.uniforms.caStrength.value = 0.0;
composer.addPass(caPass);

const vigPass = new ShaderPass(VignetteShader);
vigPass.uniforms.offset.value = 0.9;
vigPass.uniforms.darkness.value = 1.05;
composer.addPass(vigPass);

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
    const environmentSurface = scene.getObjectByName('layer-play-water');
    const environmentSurfaceBounds = environmentSurface
      ? new THREE.Box3().setFromObject(environmentSurface)
      : null;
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
      environment: environmentSurface ? {
        visible: environmentSurface.visible,
        side: environmentSurface.material?.side,
        position: environmentSurface.getWorldPosition(new THREE.Vector3()).toArray(),
        bounds: {
          min: environmentSurfaceBounds.min.toArray(),
          max: environmentSurfaceBounds.max.toArray(),
        },
        camera: camera.position.toArray(),
      } : null,
    };
  };
}

// ── Lights ────────────────────────────────────────────────────────────────────
// Cheerful morning light — the rescue should feel hopeful, not grim.
scene.add(new THREE.HemisphereLight(0xf2f8ff, 0x6f9fb0, 2.7));
const key = new THREE.DirectionalLight(0xfff4e0, 4.1);
key.position.set(6, 12, 10);
scene.add(key);
const rim = new THREE.DirectionalLight(0x9fd8ff, 1.5);
rim.position.set(-8, 4, -6);
scene.add(rim);

// ── Game objects ──────────────────────────────────────────────────────────────
const clock = new THREE.Clock();

// The scene rig follows the patient: outdoor coastal water for objects,
// the rescue-station tent for animals. Swapped on stage change only.
let sceneRig = null;
let currentStage = null;
function applyStage(stage) {
  if (stage === currentStage) return;
  sceneRig?.dispose();
  sceneRig = stage === 'station' ? buildStationScene(scene) : buildOutdoorScene(scene);
  currentStage = stage;
}

// Transform chain: stationGroup (placement + bob/roll) → spinGroup (player
// turntable) → moodGroup (disposition posture/shiver/bounce, owned by
// disposition.js) → subject root. Mood motion composes after the turntable
// and never fights player input.
const stationGroup = new THREE.Group();
const spinGroup = new THREE.Group();
const moodGroup = new THREE.Group();
stationGroup.add(spinGroup);
spinGroup.add(moodGroup);
scene.add(stationGroup);

const spray = new Spray(scene, camera);
const effects = new Effects(scene, camera);
const jet = new WaterJet(scene, camera);
const globs = new GlobSystem();

// The physical wand in frame; the jet's origin becomes its tip once loaded.
const sprayer = new SprayerRig(camera);
import('../assets/models/staging/wand/wand.glb?url')
  .then((m) => sprayer.load(m.default))
  .then(() => {
    jet.setNozzleProvider((out) => sprayer.nozzleWorld(out));
    sprayer.setTier(currentComposed);
  })
  .catch((err) => console.warn('sprayer wand unavailable:', err?.message));
const impactDirection = new THREE.Vector3(0, 0, -1);
const GLOB_HIT_INTERVAL = 0.09; // ~11 hits/sec, same cadence as the old spray

// ── Performance progression + campaign state ─────────────────────────────────
let progress = loadProgress();
saveProgress(progress);
const ui = new UI({
  onResetProgress: resetPlayerProgress,
  onNextLevel: () => advanceToNextPatient(),
});

let waveNumber = progress.pendingResult?.completedLevel
  ?? (progress.levelIndex > 0 ? progress.levelIndex : 1);
let currentEntry = subjectForWave(waveNumber);
let subject = null; // { entry, root, body, grime, bake, oil } once loaded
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

let currentComposed = composeTierShape(currentTier, currentShape);

function applyComposed() {
  currentComposed = composeTierShape(currentTier, currentShape);
  spray.setTier(currentComposed);
  jet.setTier(currentComposed);
  sprayer.setTier(currentComposed);
  subject?.grime.setStampParams(
    currentComposed,
    ui.powerActive,
    currentEntry.difficulty.grimeResistance,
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

// ── Patient state ─────────────────────────────────────────────────────────────
let respawnPending = false;
let waveAdvanceCommitted = false;
let currentWavePar = null;
let gameReady = false;
let completionReveal = null;
let worldTime = 0;
let globHitCooldown = 0;
let eyeKit = null;
let disposition = null;
let activeRelease = null;
let releaseElapsed = 0;
let pendingReveal = null;
let preloadedNext = null; // { wave, promise } — fetched+baked during the results modal
let capturePolaroid = false;
let polaroidData = null;
let lastSprayContact = false;
const lastSprayPoint = new THREE.Vector3();
let lastHitDebug = null;
let hasEverRotated = false;

function showCompletionReveal(reveal) {
  ui.showCleanMessage(
    reveal.levelName,
    reveal.rating,
    reveal.streakEvent,
    reveal.pressureEvent,
    reveal.nextLevel,
    reveal.summary,
    reveal.recordEvent,
    polaroidData,
  );
  polaroidData = null;
}

// Center-crop the freshly rendered frame into a keepsake snapshot. Must run
// synchronously after composer.render() (the drawing buffer is not preserved).
function capturePolaroidCrop() {
  try {
    const source = renderer.domElement;
    const size = Math.min(source.width, source.height) * 0.55;
    const sx = source.width / 2 - size / 2;
    const sy = source.height * 0.46 - size / 2;
    const out = document.createElement('canvas');
    out.width = 300;
    out.height = 300;
    out.getContext('2d').drawImage(source, sx, sy, size, size, 0, 0, 300, 300);
    return out.toDataURL('image/jpeg', 0.72);
  } catch {
    return null; // a missing keepsake must never block the results flow
  }
}

function applyStationFraming(entry) {
  const s = entry.station;
  camera.position.set(0, s.cameraHeight * WORLD_SCALE, s.cameraDistance * WORLD_SCALE);
  camera.lookAt(0, s.lookAtHeight * WORLD_SCALE, 0);
  cameraBase.copy(camera.position);
  const baseY = (sceneRig?.subjectBaseY ?? 0) - (s.waterline ?? 0) * WORLD_SCALE;
  stationGroup.position.set(0, baseY, 0);
  spinGroup.rotation.set(0, s.startYaw ?? 0, 0);
  turntableYaw = s.startYaw ?? 0;
  turntablePitch = 0;
}

function handleStageChange(next) {
  ui.setMood(next.face, next.label);
  if (!gameReady || respawnPending) return;
  if (disposition && audioReady) playMoodStinger(disposition.stageIndex);
  // Stage-up micro-moment: a breath of slow motion sells the mood shift.
  slowMoTimer = Math.max(slowMoTimer, 0.14);
  timescale = SLOW_MO_SCALE;
}

async function mountSubject(entry, preloaded = null) {
  const next = preloaded ?? await loadSubject(entry);
  if (subject) disposeSubject(subject);
  subject = next;
  applyStage(entry.stage);
  moodGroup.add(subject.root);
  moodGroup.position.set(0, 0, 0);
  moodGroup.rotation.set(0, 0, 0);
  moodGroup.scale.setScalar(1);
  spray.setSubject(subject.body);
  globs.setSubject(subject.body, entry);

  activeRelease = null;
  pendingReveal = null;
  eyeKit = null;
  if (entry.disposition?.eyes) {
    eyeKit = createEyeKit(entry.disposition.eyes);
    subject.root.add(eyeKit.group);
  }
  disposition = new Disposition({
    archetype: entry.disposition?.archetype
      ?? (entry.archetype === 'object' ? 'object' : 'animal'),
    moodGroup,
    eyeKit,
    onStageChange: handleStageChange,
  });
  ui.setMood(STAGES[0].face, STAGES[0].label);

  applyStationFraming(entry);
  applyComposed();
  if (debugPaint) attachDebugMask(subject);
  stationGroup.updateMatrixWorld(true);
  return subject;
}

function startPatient() {
  const count = globs.spawn(waveNumber);
  sceneRig?.setRecovery?.(0);
  currentWavePar = computeParForWave(
    waveNumber,
    count,
    currentEntry.difficulty,
    composeTierShape(currentTier, currentShape),
  );
  ui.startWave(waveNumber, count, {
    levelName: currentEntry.displayName.toUpperCase(),
    zoneLabel: `${currentEntry.speciesLabel} · ${currentEntry.stage === 'outdoor' ? 'FIELD JOB' : 'RESCUE STATION'}`,
  });
  ui.setRotateHint(!hasEverRotated);
  syncPressureProgress();
}

ui.setGameReady(false);
const initialSubjectReady = mountSubject(currentEntry).then(() => {
  startPatient();
  gameReady = true;
  ui.setGameReady(true);
});

// A banked result survives reload. Restore its modal instead of replaying and
// rating the same level repeatedly.
if (progress.pendingResult?.completedLevel === waveNumber) {
  const pending = progress.pendingResult;
  respawnPending = true;
  initialSubjectReady.then(() => {
    subject.grime.complete();
    sceneRig?.setRecovery?.(1);
    ui.hideTitle();
    ui.endWaveState();
    ui.showCleanMessage(
      pending.levelName || currentEntry.displayName,
      pending.rating,
      pending.streakEvent,
      pending.pressureEvent,
      pending.nextLevel,
      pending.summary,
      pending.recordEvent,
    );
  });
}

async function advanceToNextPatient() {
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
    levelIndex: waveNumber,
    pendingResult: null,
  };
  saveProgress(progress);
  currentEntry = subjectForWave(waveNumber);
  const preloaded = preloadedNext?.wave === waveNumber
    ? await preloadedNext.promise
    : null;
  preloadedNext = null;
  await mountSubject(currentEntry, preloaded);
  ui.hideCleanMessage();
  subject.grime.resetMask();
  effects.resetSurfaceImpact();
  timescale = 1.0;
  slowMoTimer = 0;
  caTimer = 0;
  caPass.uniforms.caStrength.value = 0;
  shakeAmt = 0;
  camera.position.copy(cameraBase);
  applyTier(tierForRank(progress.pressureTier));
  applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);
  startPatient();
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

// ── Camera shake / slow-mo / chromatic aberration state ──────────────────────
let shakeAmt = 0;
let timescale   = 1.0;
let slowMoTimer = 0;
let caTimer     = 0;
const SLOW_MO_DURATION = 0.4;
const SLOW_MO_SCALE    = 0.25;

// ── Turntable state ───────────────────────────────────────────────────────────
// The camera never orbits (the nozzle, shake pivot, and DOM popups all assume
// a stable camera); the player spins the SUBJECT with a right-button drag.
let turntableYaw = 0;
let turntablePitch = 0;
const rotVel = new THREE.Vector2(0, 0);
let rotating = false;
let prevMX = window.innerWidth / 2;
let prevMY = window.innerHeight / 2;
const ROT_SPEED = 0.006; // radians per pixel of drag
const ROT_DECAY = 0.8;
const PITCH_LIMIT = 0.55;
const ACTION_SCREEN_MARGIN_PX = 8;
const ACTION_HUD_GAP_PX = 32;

function actionScreenRect() {
  const occlusion = ui.actionOcclusion(ACTION_HUD_GAP_PX);
  const left = ACTION_SCREEN_MARGIN_PX;
  const right = Math.max(left + 1, window.innerWidth - ACTION_SCREEN_MARGIN_PX);
  const bottom = Math.max(
    ACTION_SCREEN_MARGIN_PX + 1,
    Math.min(window.innerHeight - ACTION_SCREEN_MARGIN_PX, occlusion.safeBottom),
  );
  const top = Math.min(
    bottom - 1,
    Math.max(ACTION_SCREEN_MARGIN_PX, occlusion.safeTop || 0),
  );
  return { left, top, right, bottom, hud: occlusion.hud };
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

// ── Input ─────────────────────────────────────────────────────────────────────
let audioReady = false;

window.addEventListener('pointerdown', (e) => {
  prevMX = e.clientX;
  prevMY = e.clientY;
  if (!gameReady || respawnPending) return;
  if (e.button === 2) {
    rotating = true;
    return;
  }
  if (e.button !== 0) return;
  setSprayAim(e.clientX, e.clientY);
  if (!audioReady) { initAudio(); audioReady = true; }
  ui.hideTitle();
  spray.setActive(true);
  setSprayActive(true);
});
window.addEventListener('pointerup', (e) => {
  if (e.button === 2) rotating = false;
  if (e.button === 0) { spray.setActive(false); setSprayActive(false); }
});
window.addEventListener('pointerleave', () => {
  rotating = false;
  spray.setActive(false);
  setSprayActive(false);
});
window.addEventListener('blur', () => {
  rotating = false;
  spray.setActive(false);
  setSprayActive(false);
});
window.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('pointermove', (e) => {
  const dx = e.clientX - prevMX;
  const dy = e.clientY - prevMY;
  prevMX = e.clientX;
  prevMY = e.clientY;
  if (respawnPending) return;
  if (rotating) {
    rotVel.x += dx * ROT_SPEED;
    rotVel.y += dy * ROT_SPEED;
  }
  setSprayAim(e.clientX, e.clientY);
});

const heldRotate = { left: false, right: false };
function rotateKeyDir(key) {
  if (key === 'q' || key === 'Q' || key === 'ArrowLeft') return 'left';
  if (key === 'e' || key === 'E' || key === 'ArrowRight') return 'right';
  return null;
}
window.addEventListener('keydown', (e) => {
  const dir = rotateKeyDir(e.key);
  if (dir) { heldRotate[dir] = true; e.preventDefault(); }
});
window.addEventListener('keyup', (e) => {
  const dir = rotateKeyDir(e.key);
  if (dir) heldRotate[dir] = false;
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
  const clampedAim = setSprayAim(aimX, aimY);
  prevMX = clampedAim.x;
  prevMY = clampedAim.y;
});

// ── ?debug=paint: mask-in-UV-space overlay + flood/overlay keys ───────────────
let debugMaskRender = null;

function attachDebugMask(current) {
  if (!debugPaint) return;
  if (!debugMaskRender) {
    const debugScene = new THREE.Scene();
    const debugCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({ map: current.grime.maskTexture }),
    );
    debugScene.add(quad);
    debugMaskRender = { debugScene, debugCam, quad };
  } else {
    debugMaskRender.quad.material.map = current.grime.maskTexture;
    debugMaskRender.quad.material.needsUpdate = true;
  }
}

if (debugPaint) {
  window.addEventListener('keydown', (e) => {
    if (!subject) return;
    if (e.key === 'f' || e.key === 'F') subject.grime.debugFill(1);
    if (e.key === 'm' || e.key === 'M') {
      subject.oil.oilDebugMask.value = subject.oil.oilDebugMask.value > 0.5 ? 0 : 1;
    }
  });
}

// ── DEV instrumentation ───────────────────────────────────────────────────────
if (import.meta.env.DEV) {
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
      brushRadius: spray.brushRadius,
    },
    targets: globs.objects.map((mesh) => {
      const worldPos = new THREE.Vector3();
      mesh.getWorldPosition(worldPos);
      const ndc = worldPos.clone().project(camera);
      return {
        id: mesh.uuid,
        isArmored: !!mesh.userData.isArmored,
        isGold: !!mesh.userData.isGold,
        isCluster: !!mesh.userData.isCluster,
        sizeClass: mesh.userData.sizeClass,
        hp: globs.hitPointsFor(mesh),
        maxHp: mesh.userData.maxHp || 1,
        worldPosition: worldPos.toArray(),
        screen: {
          x: (ndc.x + 1) * 0.5 * window.innerWidth,
          y: (1 - ndc.y) * 0.5 * window.innerHeight,
          visible: Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z >= -1 && ndc.z <= 1,
        },
      };
    }),
    effects: {
      activeBlasts: effects.blasts.length,
      activeDroplets: effects._droplets.length,
      surfaceImpact: effects.surfaceImpactInfo(),
    },
  });
  window.__POWERWASHER_TEST_INPUT__ = {
    aimAt(x, y) { return setSprayAim(x, y); },
    setSpraying(active) { spray.setActive(active); },
    hideTitle() { ui.hideTitle(); },
    completeLevel(fraction = 1) { subject?.grime.debugFill(fraction); },
    rotate(yawDelta = 0, pitchDelta = 0) {
      turntableYaw += yawDelta;
      turntablePitch = THREE.MathUtils.clamp(turntablePitch + pitchDelta, -PITCH_LIMIT, PITCH_LIMIT);
      return { yaw: turntableYaw, pitch: turntablePitch };
    },
    paintProbe() {
      if (!subject) return null;
      let painted = 0;
      const data = subject.grime.maskData;
      for (let i = 0; i < data.length; i += 64) {
        if (data[i] > 0) painted++;
      }
      const samples = subject.grime._sampleIndices;
      let sampledPainted = 0;
      let sampledClean = 0;
      for (let i = 0; i < samples.length; i++) {
        if (data[samples[i]] > 0) sampledPainted++;
        if (data[samples[i]] >= 133) sampledClean++;
      }
      return {
        paintedSampled: painted,
        sampleCount: samples.length,
        sampledPainted,
        sampledClean,
        erodedCount: subject.bake.erodedCount,
        coveredCount: subject.bake.coveredCount,
        lastHit: lastHitDebug,
      };
    },
  };
  window.__POWERWASHER_LEVEL_INFO__ = () => ({
    ready: gameReady,
    subject: subject ? {
      id: subject.entry.id,
      name: subject.entry.displayName,
      archetype: subject.entry.archetype,
      stage: subject.entry.stage,
      difficulty: { ...subject.entry.difficulty },
      cleanStatus: subject.grime.cleanStatus(),
      coverage: {
        coveredTexels: subject.bake.coveredCount,
        erodedTexels: subject.bake.erodedCount,
        zones: subject.bake.zones.map((zone, i) => ({
          name: zone.name,
          texels: subject.bake.zoneCounts[i + 1],
          scored: subject.bake.scoredZoneIds.includes(i + 1),
        })),
      },
      turntable: { yaw: turntableYaw, pitch: turntablePitch },
      disposition: disposition?.debugInfo() ?? null,
      releasePlaying: !!activeRelease,
    } : null,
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
    par: currentWavePar ? { ...currentWavePar } : null,
  });
}

// ── Game loop ─────────────────────────────────────────────────────────────────
function animate() {
  const rawDelta = Math.min(clock.getDelta(), 0.1);
  worldTime += rawDelta;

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

  sceneRig?.update(worldTime);

  // Turntable + station bob. Held keys accelerate smoothly (no key-repeat
  // stepping); decay is frame-rate independent. Frame order matters: all
  // subject transforms are final before the spray raycast so the stamp lands
  // where the cursor shows.
  const frames = rawDelta * 60;
  const keyDir = (heldRotate.right ? 1 : 0) - (heldRotate.left ? 1 : 0);
  if (keyDir !== 0 && !respawnPending) rotVel.x += keyDir * 0.006 * frames;
  turntableYaw += rotVel.x * frames;
  turntablePitch = THREE.MathUtils.clamp(turntablePitch + rotVel.y * frames, -PITCH_LIMIT, PITCH_LIMIT);
  rotVel.multiplyScalar(Math.pow(ROT_DECAY, frames));
  if (!hasEverRotated && Math.abs(rotVel.x) + Math.abs(rotVel.y) > 0.004) {
    hasEverRotated = true;
    ui.setRotateHint(false);
  }
  spinGroup.rotation.set(turntablePitch, turntableYaw, 0, 'YXZ');
  if (subject) {
    const s = subject.entry.station;
    if (currentStage === 'station') {
      // On the washing table: no water bob, no roll.
      stationGroup.position.y = sceneRig?.subjectBaseY ?? 0;
      stationGroup.rotation.z = 0;
    } else {
      stationGroup.position.y = (-(s.waterline ?? 0) + Math.sin(worldTime * 0.6) * (s.bobAmplitude ?? 0)) * WORLD_SCALE;
      stationGroup.rotation.z = Math.sin(worldTime * 0.5 + 1.3) * 0.015;
    }
    subject.oil.oilTime.value = worldTime;
    // Mood posture/shiver/eye motion, using LAST frame's spray contact (this
    // frame's raycast hasn't run yet — one frame of lag is imperceptible and
    // keeps the transform → raycast → stamp order intact).
    disposition?.update(rawDelta, {
      sprayContact: lastSprayContact,
      sprayWorldPoint: lastSprayContact ? lastSprayPoint : null,
    });
    // The release moment owns the mood group's bounce while it plays. The
    // keepsake photo fires at the moment's authored photoAt (mid-celebration,
    // while the patient is still in frame), not at the end.
    if (activeRelease) {
      const before = releaseElapsed;
      releaseElapsed += rawDelta;
      if (activeRelease.photoAt !== undefined
        && before < activeRelease.photoAt && releaseElapsed >= activeRelease.photoAt) {
        capturePolaroid = true;
      }
      if (activeRelease.update(rawDelta)) {
        if (activeRelease.photoAt === undefined) capturePolaroid = true;
        activeRelease = null;
        completionReveal = { ...pendingReveal, delay: 0.25 };
        pendingReveal = null;
      }
    }
    stationGroup.updateMatrixWorld(true);
  }

  const { powerJetStarted, powerJetEnded } = ui.update(delta);
  if (powerJetStarted) {
    startPowerJetMusic();
    jet.setPower(1);
    applyComposed();
  }
  if (powerJetEnded) {
    stopPowerJetMusic();
    jet.setPower(0);
    applyComposed();
  }

  const hit = spray.update(delta);
  const incomingDirection = jet.getFlowDirection(spray.cursorPos, impactDirection);
  const impactPressure = currentImpactPressure();
  const hasSurfaceImpact = spray.active && !!hit && !respawnPending;
  lastSprayContact = hasSurfaceImpact;
  if (hit) lastSprayPoint.copy(hit.point);
  if (import.meta.env.DEV && hit) {
    lastHitDebug = {
      isBody: hit.isBody,
      object: hit.object?.name || hit.object?.type,
      uv: hit.uv ? [+hit.uv.x.toFixed(4), +hit.uv.y.toFixed(4)] : null,
      faceIndex: hit.faceIndex,
    };
  }

  if (!respawnPending && subject) ui.syncTargets(globs.objects.length);

  // ── Tar glob hits: everything inside the brush footprint, on the old spray
  // cadence. Scoring/combo/Surge mechanics are byte-for-byte the debris loop.
  globHitCooldown = Math.max(0, globHitCooldown - delta);
  let globHits = [];
  if (hasSurfaceImpact && globHitCooldown <= 0) {
    globHits = globs.collectHits(hit.point, brushWorldRadius(currentComposed), incomingDirection);
    if (globHits.length > 0) globHitCooldown = GLOB_HIT_INTERVAL;
  }
  const prevMultiplier = ui.multiplier;
  let frameShakeSq = 0;
  for (const mesh of globHits) {
    const result = globs.hit(mesh, {
      forceDestroy: ui.powerActive,
      incomingDirection,
      impactPoint: hit.point,
      pressure: impactPressure,
      armorDamage: currentComposed.armorDamage,
    });
    if (!result || result.type === 'damaged') {
      // Hardened crust — cling feedback is authored in GlobSystem.update().
      playImpact('small');
      const resistedShake = Math.min(0.025, 0.008 * (result?.feedbackStrength || impactPressure));
      frameShakeSq += resistedShake * resistedShake;
      continue;
    }

    globs.refreshWorldNormal(mesh); // blast reflects off the live surface normal

    if (result.type === 'split') {
      // Oil pocket bursts; the droplet children stay on the subject.
      const multiplier = ui.hit();
      const powerAdjustedPoints = mesh.userData.points * (ui.powerActive ? 2 : 1);
      const shakeAdd = effects.blast(mesh, powerAdjustedPoints, multiplier, {
        pressure: impactPressure,
        incomingDirection,
      });
      globs.remove(mesh);
      ui.addPoints(powerAdjustedPoints, multiplier);
      ui.clearPip();
      playImpact('large');
      frameShakeSq += shakeAdd * shakeAdd;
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
    globs.remove(mesh);
    ui.addPoints(powerAdjustedPoints, multiplier);
    ui.clearPip();
    playImpact(mesh.userData.sizeClass);
    frameShakeSq += shakeAdd * shakeAdd;

    if (mesh.userData.sizeClass === 'large' || mesh.userData.isGold) {
      caTimer = 0.1;
    }
  }

  // Wide nozzles can remove several globs in one pulse. Root-sum-square keeps
  // that burst weighty without pinning camera shake to its safety cap.
  if (frameShakeSq > 0) {
    shakeAmt = Math.min(0.14, Math.hypot(shakeAmt, Math.sqrt(frameShakeSq)));
  }

  // Bursting pockets adds targets during the hit loop. Reconcile once more so
  // the bonus counter never flashes clear early.
  if (globHits.length > 0 && !respawnPending) ui.syncTargets(globs.objects.length);

  // Win condition: the subject reads as clean overall AND in its worst body
  // zone, so a wide nozzle cannot skip a whole flank.
  const cleanStatus = respawnPending || !subject
    ? { global: 1, minSector: 1 }
    : subject.grime.cleanStatus(rawDelta);
  const completionTarget = currentEntry.difficulty.completionTarget;
  const sectorTarget = currentEntry.difficulty.sectorTarget;
  const displayedClearance = Math.min(
    cleanStatus.global / completionTarget,
    sectorTarget > 0 ? cleanStatus.minSector / sectorTarget : 1,
  );
  if (!respawnPending && subject) {
    ui.setSurfaceProgress(displayedClearance, 1);
    sceneRig?.setRecovery?.(displayedClearance);
    disposition?.setCleanFraction(cleanStatus.global);
  }
  const surfaceComplete = subject && gameReady
    && cleanStatus.global >= completionTarget
    && (sectorTarget <= 0 || cleanStatus.minSector >= sectorTarget);
  if (surfaceComplete && !respawnPending) {
    respawnPending = true;
    sceneRig?.setRecovery?.(1);
    rotVel.set(0, 0);
    spray.setActive(false);
    setSprayActive(false);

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
      levelName: currentEntry.displayName,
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
      // The Release Wall's source of truth: every patient ever sent home.
      rescued: [...(nextProgress.rescued ?? []), currentEntry.id],
    };
    saveProgress(progress);
    pendingPressureEvent = pressureEvent;
    // Fetch + bake the next patient while the player reads the results, so
    // NEXT PATIENT doesn't stall on GLB decode and coverage rasterization.
    preloadedNext = {
      wave: waveNumber + 1,
      promise: loadSubject(subjectForWave(waveNumber + 1)).catch(() => null),
    };
    ui.endWaveState();
    stopPowerJetMusic();
    jet.setPower(0);
    applyTier(tierForRank(progress.pressureTier));
    applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);
    syncPressureProgress();

    const reveal = {
      delay: prefersReducedMotion ? 0 : COMPLETION_RESULTS_DELAY,
      levelName: currentEntry.displayName,
      rating,
      streakEvent,
      pressureEvent,
      nextLevel: waveNumber + 1,
      summary,
      recordEvent,
    };
    subject.grime.complete();
    // The release moment IS the payoff — play it out before the results modal
    // (reduced motion skips straight to the reveal).
    const release = !prefersReducedMotion && currentEntry.release
      ? createReleaseMoment(currentEntry.release, { subject, moodGroup, effects, eyeKit })
      : null;
    if (release) {
      activeRelease = release;
      releaseElapsed = 0;
      pendingReveal = reveal;
    } else if (prefersReducedMotion) {
      showCompletionReveal(reveal);
    } else {
      completionReveal = reveal;
      capturePolaroid = true;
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

  effects.surfaceImpact(
    hasSurfaceImpact,
    spray.cursorPos,
    spray.hitNormal,
    incomingDirection,
    impactPressure,
    rawDelta,
  );
  // Tar shields the surface: only direct body hits paint the clean mask.
  if (hasSurfaceImpact && hit.isBody) {
    subject.grime.stampUV(hit.uv, hit.faceIndex, delta);
  }

  globs.update(delta);
  sprayer.update(rawDelta, {
    aimWorld: spray.cursorPos,
    spraying: spray.active && !respawnPending,
  });
  effects.update(delta);
  jet.update(delta, spray.active && !respawnPending, spray.cursorPos);

  if (import.meta.env.DEV) renderer.info.reset();
  composer.render();
  if (capturePolaroid) {
    capturePolaroid = false;
    polaroidData = capturePolaroidCrop();
  }
  if (debugMaskRender) {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.setViewport(8, 8, 220, 220);
    renderer.render(debugMaskRender.debugScene, debugMaskRender.debugCam);
    renderer.setViewport(0, 0, renderer.domElement.width / renderer.getPixelRatio(), renderer.domElement.height / renderer.getPixelRatio());
    renderer.autoClear = true;
  }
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
