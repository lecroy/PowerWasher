import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js';

import { createSurface } from './surface.js';
import { DirtSystem } from './dirtSystem.js';
import { Spray } from './spray.js';
import { Effects } from './effects.js';
import { WaterJet } from './waterJet.js';
import { UI } from './ui.js';
import { initAudio, setSprayActive, playImpact, playComboTierUp, playCleanFanfare, startPowerJetMusic, stopPowerJetMusic, playUpgradeChime } from './audio.js';
import { NOZZLE_TIERS, tierForScore, nextTier, NOZZLE_SHAPES, composeTierShape } from './progression.js';
import { levelForWave, nextLevelForWave, shapeForWave } from './levels.js';
import { loadProgress, saveProgress, computeParForWave, computeStars, advanceStreak } from './streak.js';

const PLAYER_STORAGE_KEYS = [
  'pw_progress',
  'pw_highScore',
  'pw_highWave',
  'pw_pressureUnlockScore',
];
const POWER_SURGE_IMPACT_MULTIPLIER = 1.45;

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
    let triangles = 0;
    scene.traverse((object) => {
      if (object.geometry) geometries.add(object.geometry);
      if (!object.isMesh) return;
      meshes++;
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
      if (!geometry) return;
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
const dirt   = new DirtSystem(scene, surfaceMesh);
const spray  = new Spray(scene, camera);
const effects = new Effects(scene, camera);
const jet    = new WaterJet(scene, camera);
const impactDirection = new THREE.Vector3(0, 0, -1);

// ── Streak/shape progress (persisted) ────────────────────────────────────────
let progress = loadProgress();
const ui = new UI({
  onResetProgress: resetPlayerProgress,
  onNextLevel: () => advanceToNextWave(),
});

// ── Nozzle tier (permanent, lifetime score) + shape (streak-earned, at risk) ──
let currentTier = tierForScore(Math.max(ui.score, ui.highScore, ui.pressureUnlockScore));
let currentShape = NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0];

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
  surface.setStampParams(composed, ui.powerActive);
}

function applyTier(tier, { announce } = { announce: false }) {
  currentTier = tier;
  applyComposed();
  ui.setNozzleTier(tier);
  if (announce) {
    ui.persistPressureUnlock(tier.threshold);
    ui.showUpgradeBanner(tier);
    playUpgradeChime();
  }
}
applyTier(currentTier, { announce: false });

function applyShape(shape) {
  currentShape = shape;
  applyComposed();
  ui.setShapeDisplay(shape, progress.streakCount, progress.shields);
}
applyShape(currentShape);

// ── Wave state ────────────────────────────────────────────────────────────────
let waveNumber = progress.levelIndex > 0 ? progress.levelIndex : 1;
let respawnPending = false;
let waveAdvanceCommitted = false;
let currentLevel = levelForWave(waveNumber);
let currentWavePieceCount = 0;

surface.setTheme(currentLevel);
dirt.setTheme(currentLevel);
{
  const shape = shapeForWave(waveNumber);
  dirt.setShape(shape);
  surface.setRegion(shape.region);
}

function startWave() {
  dirt.setWave(waveNumber);
  const count = dirt.spawn();
  currentWavePieceCount = count;
  const levelShape = shapeForWave(waveNumber);
  ui.startWave(waveNumber, count, {
    levelName: currentLevel.name,
    zoneLabel: levelShape.region.type === 'full'
      ? 'OPEN WORK AREA'
      : `${levelShape.name} BOUNDARY`,
  });
  surface.preloadTheme(nextLevelForWave(waveNumber));
}
startWave();

if (import.meta.env.DEV) {
  const feedbackWorldPos = new THREE.Vector3();
  const feedbackNdc = new THREE.Vector3();
  window.__POWERWASHER_FEEDBACK_INFO__ = () => ({
    stream: {
      tierId: currentTier.id,
      tierName: currentTier.name,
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
    aimAt(x, y) { spray.setMouse(x, y); },
    setSpraying(active) { spray.setActive(active); },
    hideTitle() { ui.hideTitle(); },
  };
}

function advanceToNextWave() {
  if (!respawnPending || waveAdvanceCommitted) return;
  waveAdvanceCommitted = true;
  ui.hideCleanMessage();

  waveNumber++;
  progress.levelIndex = waveNumber;
  saveProgress(progress);
  currentLevel = levelForWave(waveNumber);
  surface.setTheme(currentLevel);
  dirt.setTheme(currentLevel);
  {
    const shape = shapeForWave(waveNumber);
    dirt.setShape(shape);
    surface.setRegion(shape.region);
  }
  panOffset.set(0, 0);
  panVel.set(0, 0);
  surface.setPan(0, 0);
  dirt.setOffset(0, 0);
  dirt.resetChunks();
  surface.resetMask();
  timescale = 1.0;
  slowMoTimer = 0;
  caTimer = 0;
  caPass.uniforms.caStrength.value = 0;
  shakeAmt = 0;
  camera.position.copy(cameraBase);
  startWave();
  respawnPending = false;
  waveAdvanceCommitted = false;
}

// ── Camera shake ──────────────────────────────────────────────────────────────
let shakeAmt = 0;

// ── Slow-mo + chromatic aberration state ─────────────────────────────────────
let timescale   = 1.0;
let slowMoTimer = 0;
let caTimer     = 0;
const SLOW_MO_DURATION = 0.4;
const SLOW_MO_SCALE    = 0.25;

// The level completes when this fraction of the region's surface stain is
// washed. Just under 1.0 so players never pixel-hunt an invisible sliver —
// the last ~3% reads as already clean on screen. Tune via playtest.
const SURFACE_CLEAR_FRACTION = 0.97;

// ── Pan state ─────────────────────────────────────────────────────────────────
const panOffset = new THREE.Vector2(0, 0);
const panVel    = new THREE.Vector2(0, 0);
let prevMX = window.innerWidth / 2;
let prevMY = window.innerHeight / 2;
const PAN_SPEED = 0.008;
const PAN_DECAY = 0.82;

// ── Input ─────────────────────────────────────────────────────────────────────
let audioReady = false;

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (respawnPending) return;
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
  spray.setMouse(e.clientX, e.clientY);
});

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  const pr = renderer.getPixelRatio();
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  smaaPass.setSize(w * pr, h * pr);
});

// ── Game loop ─────────────────────────────────────────────────────────────────
function animate() {
  const rawDelta = Math.min(clock.getDelta(), 0.1);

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
  surface.setPan(panOffset.x, panOffset.y);
  dirt.setOffset(panOffset.x, panOffset.y);
  if (!respawnPending) {
    dirt.revealChunks(panOffset.x, panOffset.y);
    ui.syncTargets(dirt.objects.length);
  }

  const { powerJetStarted, powerJetEnded } = ui.update(delta);
  if (powerJetStarted) {
    startPowerJetMusic();
    jet.setPower(1);
    surface.setStampParams(composeTierShape(currentTier, currentShape), true);
  }
  if (powerJetEnded) {
    stopPowerJetMusic();
    jet.setPower(0);
    surface.setStampParams(composeTierShape(currentTier, currentShape), false);
  }

  const progressionScore = Math.max(ui.score, ui.highScore, ui.pressureUnlockScore);
  const nextTierForScore = tierForScore(progressionScore);
  if (nextTierForScore.id !== currentTier.id) applyTier(nextTierForScore, { announce: true });
  const upcoming = nextTier(currentTier);
  if (upcoming) {
    const span = upcoming.threshold - currentTier.threshold;
    const progress = span > 0 ? (progressionScore - currentTier.threshold) / span : 1;
    ui.setNozzleProgress(Math.max(0, Math.min(1, progress)), upcoming, progressionScore);
  } else {
    ui.setNozzleProgress(1, null, progressionScore);
  }

  const hits = spray.update(delta, dirt);
  const prevMultiplier = ui.multiplier;
  const incomingDirection = jet.getFlowDirection(spray.cursorPos, impactDirection);
  const impactPressure = currentImpactPressure();
  let frameShakeSq = 0;

  for (const mesh of hits) {
    const result = dirt.hit(mesh, {
      forceDestroy: ui.powerActive,
      incomingDirection,
      impactPoint: spray.cursorPos,
      pressure: impactPressure,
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

  // Wave clear: the level is done when the surface stain inside the marked
  // region is washed — debris chunks are bonus scoring, never a requirement.
  const surfaceClean = respawnPending ? 1 : surface.cleanFraction();
  if (!respawnPending) ui.setSurfaceProgress(surfaceClean, SURFACE_CLEAR_FRACTION);
  if (surfaceClean >= SURFACE_CLEAR_FRACTION && !respawnPending) {
    respawnPending = true;
    spray.setActive(false);
    setSprayActive(false);

    // Finish flourish used to fire on the last chunk; now it marks the final
    // wash pass that completes the surface.
    slowMoTimer = SLOW_MO_DURATION;
    timescale = SLOW_MO_SCALE;
    caTimer = 0.3;

    const { parScore, parTime } = computeParForWave(waveNumber, currentWavePieceCount);
    const rating = computeStars({ ...ui.getWaveStats(), parScore, parTime });
    const { progress: nextProgress, event: streakEvent } = advanceStreak(progress, rating.stars);
    // Keep the earned rewards in memory while the results modal is open. The
    // explicit Next Level action commits both those rewards and the new level;
    // reloading before then intentionally replays the current level.
    progress = { ...nextProgress, levelIndex: waveNumber };
    ui.endWaveState();
    stopPowerJetMusic();
    jet.setPower(0);
    applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);

    ui.showCleanMessage(currentLevel.name, rating, streakEvent, waveNumber + 1);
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

  // Stamp clean trail onto surface whenever spray cursor is on the surface
  if (spray.active && spray.cursorPos.lengthSq() > 0) {
    surface.stamp(spray.cursorPos, panOffset.x, panOffset.y, delta);
  }

  dirt.update(delta);
  effects.update(delta);
  jet.update(delta, spray.active, spray.cursorPos);

  composer.render();
}

renderer.setAnimationLoop(animate);
