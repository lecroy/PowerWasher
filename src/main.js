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
const ui     = new UI();

// ── Streak/shape progress (persisted) ────────────────────────────────────────
let progress = loadProgress();

// ── Nozzle tier (permanent, lifetime score) + shape (streak-earned, at risk) ──
let currentTier = NOZZLE_TIERS[0];
let currentShape = NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0];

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
    ui.showUpgradeBanner(tier);
    playUpgradeChime();
  }
}
applyTier(currentTier, { announce: false });

function applyShape(shape) {
  currentShape = shape;
  applyComposed();
  ui.setShapeDisplay(shape, progress.streakCount);
}
applyShape(currentShape);

// ── Wave state ────────────────────────────────────────────────────────────────
let waveNumber = progress.levelIndex > 0 ? progress.levelIndex : 1;
let respawnPending = false;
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
  ui.startWave(waveNumber, count);
  surface.preloadTheme(nextLevelForWave(waveNumber));
}
startWave();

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

// ── Input ─────────────────────────────────────────────────────────────────────
let audioReady = false;

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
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
  dirt.revealChunks(panOffset.x, panOffset.y);

  const { powerJetStarted, powerJetEnded } = ui.update(delta);
  if (powerJetStarted) { startPowerJetMusic(); jet.setPower(1); surface.setStampParams(currentTier, true); }
  if (powerJetEnded)   { stopPowerJetMusic();  jet.setPower(0); surface.setStampParams(currentTier, false); }

  const nextTierForScore = tierForScore(ui.score);
  if (nextTierForScore.id !== currentTier.id) applyTier(nextTierForScore, { announce: true });
  const upcoming = nextTier(currentTier);
  if (upcoming) {
    const span = upcoming.threshold - currentTier.threshold;
    const progress = span > 0 ? (ui.score - currentTier.threshold) / span : 1;
    ui.setNozzleProgress(Math.max(0, Math.min(1, progress)));
  } else {
    ui.setNozzleProgress(1);
  }

  const hits = spray.update(delta, dirt);
  const prevMultiplier = ui.multiplier;

  for (const mesh of hits) {
    const result = dirt.hit(mesh, ui.powerActive);
    if (!result || result.type === 'damaged') {
      // Armored hit — no blast, just feedback already done in dirt.hit()
      playImpact('small');
      shakeAmt = Math.min(0.14, shakeAmt + 0.015);
      continue;
    }

    if (result.type === 'split') {
      // Blast the cluster piece, new children stay on surface
      const multiplier = ui.hit();
      effects.blast(mesh, mesh.userData.points, multiplier);
      dirt.remove(mesh);
      const powerBonus = ui.powerActive ? 2 : 1;
      ui.addPoints(mesh.userData.points * powerBonus, multiplier);
      ui.clearPip();
      playImpact('large');
      shakeAmt = Math.min(0.14, shakeAmt + 0.08);
      // Children are already added to dirt by _spawnSmallAt
      continue;
    }

    // Normal destroy
    const basePoints = mesh.userData.points;
    const multiplier = ui.hit();
    if (multiplier > prevMultiplier && multiplier > 1) playComboTierUp(multiplier);

    const shakeAdd = effects.blast(mesh, basePoints, multiplier);
    dirt.remove(mesh);
    const powerBonus = ui.powerActive ? 2 : 1;
    ui.addPoints(basePoints * powerBonus, multiplier);
    ui.clearPip();
    playImpact(mesh.userData.sizeClass);
    shakeAmt = Math.min(0.14, shakeAmt + shakeAdd);

    // Chromatic aberration pulse on large hits
    if (mesh.userData.sizeClass === 'large' || mesh.userData.isGold) {
      caTimer = 0.1;
    }

    // Slow-mo on final piece of wave
    if (dirt.objects.length === 0 && !respawnPending) {
      slowMoTimer = SLOW_MO_DURATION;
      timescale = SLOW_MO_SCALE;
      caTimer = 0.3; // longer CA flash for wave-clear
    }
  }

  // Wave clear
  if (dirt.objects.length === 0 && !respawnPending) {
    respawnPending = true;

    const { parScore, parTime } = computeParForWave(waveNumber, currentWavePieceCount);
    const rating = computeStars({ ...ui.getWaveStats(), parScore, parTime });
    const { progress: nextProgress, event: streakEvent } = advanceStreak(progress, rating.stars);
    progress = nextProgress;
    progress.levelIndex = waveNumber; // saved early in case the tab closes mid-transition
    saveProgress(progress);
    applyShape(NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0]);

    ui.showCleanMessage(currentLevel.name, rating, streakEvent);
    playCleanFanfare();
    setTimeout(() => {
      ui.hideCleanMessage();
      ui.endPowerJetUI();
      stopPowerJetMusic();
      jet.setPower(0);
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
      startWave();
      respawnPending = false;
    }, 3000);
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
