// Procedural eye kit: the face system for every subject in the roster.
//
// Identity comes from the generated model; PERFORMANCE lives here, in code —
// real 3D eyeballs with rotating eyelids (actual blinks), pupils that track a
// world point (the animal watching the nozzle), catchlight sparkles, and a
// mouth decal cycling procedural canvas frames. Attach it at a subject's
// authored faceAnchor and every model gets the full emotional range with zero
// per-asset rigging — the reason we rejected Blender-side facial animation.
//
// All dimensions are in subject meters; the loader's world scale applies via
// the parent. Browser-only (canvas mouth); disposition.js stays node-testable
// by treating the kit as optional.
import * as THREE from 'three';

const MOUTH_FRAMES = 5; // deep frown → slight frown → flat → smile → open grin

function makeMouthTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 96 * MOUTH_FRAMES;
  canvas.height = 96;
  const g = canvas.getContext('2d');
  g.strokeStyle = '#241a14';
  g.fillStyle = '#241a14';
  g.lineWidth = 11;
  g.lineCap = 'round';

  const draw = (frame, curve, open = false) => {
    const cx = frame * 96 + 48;
    const cy = 52;
    if (open) {
      // Open grin: filled semicircle with a lighter tongue arc.
      g.beginPath();
      g.arc(cx, cy - 6, 26, 0, Math.PI, false);
      g.closePath();
      g.fill();
      g.fillStyle = '#c4574f';
      g.beginPath();
      g.arc(cx, cy + 8, 12, Math.PI, 0, true);
      g.fill();
      g.fillStyle = '#241a14';
      return;
    }
    // curve > 0 smiles, < 0 frowns.
    g.beginPath();
    g.moveTo(cx - 26, cy - curve * 0.4);
    g.quadraticCurveTo(cx, cy + curve, cx + 26, cy - curve * 0.4);
    g.stroke();
  };
  draw(0, -22);
  draw(1, -10);
  draw(2, 0);
  draw(3, 18);
  draw(4, 0, true);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.repeat.set(1 / MOUTH_FRAMES, 1);
  return texture;
}

function makeEye(scale, lidMaterial) {
  const eye = new THREE.Group();

  const sclera = new THREE.Mesh(
    new THREE.SphereGeometry(scale, 20, 14),
    new THREE.MeshStandardMaterial({ color: 0xfdf8ee, roughness: 0.35 }),
  );
  eye.add(sclera);

  // The pupil rides a rotator group so look-at is a clamped rotation, never a
  // pupil floating off the eyeball.
  const pupilPivot = new THREE.Group();
  const pupil = new THREE.Mesh(
    new THREE.SphereGeometry(scale * 0.42, 14, 10),
    new THREE.MeshStandardMaterial({ color: 0x1c1a18, roughness: 0.25 }),
  );
  pupil.position.z = scale * 0.68;
  pupilPivot.add(pupil);

  const catchlight = new THREE.Mesh(
    new THREE.SphereGeometry(scale * 0.11, 8, 6),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 1.1,
      roughness: 0.1,
    }),
  );
  catchlight.position.set(scale * 0.15, scale * 0.17, scale * 0.86);
  pupilPivot.add(catchlight);
  eye.add(pupilPivot);

  // Upper lid: a shell hemisphere that rotates forward-down to close over the
  // eye — a real blink, not a texture swap.
  const lid = new THREE.Mesh(
    new THREE.SphereGeometry(scale * 1.12, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.62),
    lidMaterial,
  );
  lid.rotation.x = -1.15;
  eye.add(lid);

  return { group: eye, pupilPivot, pupil, lid };
}

/**
 * @param {Object} config  (subject meters)
 * @param {number[]} config.position   face anchor on the subject
 * @param {number[]} [config.forward]  facing direction, default +Z
 * @param {number} [config.scale]      eyeball radius
 * @param {number} [config.spacing]    center-to-center eye distance
 * @param {number} [config.splay]      radians each eye yaws OUTWARD — match
 *        where the model's own baked eyes sit (birds carry them on the sides)
 * @param {Array} [config.placements]   EXPLICIT per-eye placement from
 *        tools/find-eyes.mjs: [{position:[x,y,z], out:[x,y,z]}, ...] (left
 *        first). Overrides position/spacing/splay — the eyes sit exactly on
 *        the model's baked eyes, embedded into the surface.
 * @param {number} [config.tint]       eyelid color (match the subject's skin/paint)
 * @param {boolean} [config.mouth]     include the mouth decal
 * @param {number[]} [config.mouthOffset] relative to the anchor
 */
export function createEyeKit({
  position = [0, 0, 0],
  forward = [0, 0, 1],
  scale = 0.04,
  spacing = 0.09,
  splay = 0,
  placements = null,
  tint = 0x8a5a3a,
  mouth = true,
  mouthOffset = [0, -0.09, 0.01],
} = {}) {
  const group = new THREE.Group();
  group.name = 'eye-kit';
  const lidMaterial = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.6 });
  const left = makeEye(scale, lidMaterial);
  const right = makeEye(scale, lidMaterial);

  if (placements?.length === 2) {
    // Exact mode: each eye at the model's own baked eye, oriented along the
    // surface normal, embedded so it reads as part of the head.
    const zAxis = new THREE.Vector3(0, 0, 1);
    placements.forEach((placement, i) => {
      const eye = i === 0 ? left : right;
      const out = new THREE.Vector3().fromArray(placement.out).normalize();
      eye.group.position.fromArray(placement.position).addScaledVector(out, -scale * 0.35);
      eye.group.quaternion.setFromUnitVectors(zAxis, out);
    });
  } else {
    group.position.fromArray(position);
    group.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3().fromArray(forward).normalize(),
    );
    left.group.position.x = -spacing / 2;
    right.group.position.x = spacing / 2;
    left.group.rotation.y = -splay;
    right.group.rotation.y = splay;
  }
  group.add(left.group, right.group);

  let mouthMesh = null;
  let mouthTexture = null;
  if (mouth && typeof document !== 'undefined') {
    mouthTexture = makeMouthTexture();
    mouthMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(scale * 2.4, scale * 2.4),
      new THREE.MeshBasicMaterial({ map: mouthTexture, transparent: true, depthWrite: false }),
    );
    mouthMesh.position.fromArray(mouthOffset);
    group.add(mouthMesh);
  }

  // ── Animated state ──────────────────────────────────────────────────────────
  const state = {
    lidOpen: 0.2,          // smoothed toward lidTarget
    lidTarget: 0.2,
    sadness: 1,            // mirrored lid tilt — drooped outer corners
    sadnessTarget: 1,
    pupilScale: 1,
    pupilTarget: 1,
    blinkRate: 1,          // multiplier on blink frequency
    blinkTimer: 2 + Math.random() * 2,
    blinkPhase: 0,         // 0 idle, >0 animating a blink
    lookTarget: null,      // world-space Vector3 or null
  };
  const scratch = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const idQuat = new THREE.Quaternion();

  function setExpression({ lidOpen, pupil, blinkRate, mouthFrame, sadness }) {
    if (lidOpen !== undefined) state.lidTarget = lidOpen;
    if (sadness !== undefined) state.sadnessTarget = sadness;
    if (pupil !== undefined) state.pupilTarget = pupil;
    if (blinkRate !== undefined) state.blinkRate = blinkRate;
    if (mouthFrame !== undefined && mouthTexture) {
      mouthTexture.offset.x = Math.max(0, Math.min(MOUTH_FRAMES - 1, Math.round(mouthFrame))) / MOUTH_FRAMES;
    }
  }

  function lookAt(worldPoint) {
    state.lookTarget = worldPoint ? scratch.copy(worldPoint).clone() : null;
  }

  function blink() {
    if (state.blinkPhase === 0) state.blinkPhase = 0.0001;
  }

  function update(delta) {
    // Blink cycle: fast close, slightly slower open.
    state.blinkTimer -= delta * state.blinkRate;
    if (state.blinkTimer <= 0 && state.blinkPhase === 0) {
      state.blinkPhase = 0.0001;
      state.blinkTimer = 2.2 + Math.random() * 2.6;
    }
    let blinkFactor = 1;
    if (state.blinkPhase > 0) {
      state.blinkPhase += delta;
      const t = state.blinkPhase;
      if (t < 0.07) blinkFactor = 1 - t / 0.07;
      else if (t < 0.18) blinkFactor = (t - 0.07) / 0.11;
      else state.blinkPhase = 0;
    }

    state.lidOpen += (state.lidTarget - state.lidOpen) * Math.min(1, delta * 10);
    state.pupilScale += (state.pupilTarget - state.pupilScale) * Math.min(1, delta * 6);
    state.sadness += (state.sadnessTarget - state.sadness) * Math.min(1, delta * 6);

    const effectiveOpen = state.lidOpen * blinkFactor;
    const lidAngle = THREE.MathUtils.lerp(0.5, -1.15, effectiveOpen);
    // Sad lids tilt so the outer corners droop (mirrored left/right).
    const sadTilt = state.sadness * 0.38;
    left.lid.rotation.set(lidAngle, 0, -sadTilt);
    right.lid.rotation.set(lidAngle, 0, sadTilt);

    left.pupil.scale.setScalar(state.pupilScale);
    right.pupil.scale.setScalar(state.pupilScale);
    // Hide the sparkle while the lids are shut — a closed eye must not glow.
    const catchVisible = effectiveOpen > 0.38;
    left.pupilPivot.children[1].visible = catchVisible;
    right.pupilPivot.children[1].visible = catchVisible;

    for (const eye of [left, right]) {
      if (state.lookTarget) {
        // World target → eye-local direction, clamped so pupils never roll
        // to the whites' edge.
        eye.group.worldToLocal(scratch.copy(state.lookTarget)).normalize();
        if (scratch.z < 0.25) { scratch.z = 0.25; scratch.normalize(); }
        scratchQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), scratch);
        const clamped = idQuat.clone().slerp(scratchQuat, 1);
        const angle = 2 * Math.acos(Math.min(1, Math.abs(clamped.w)));
        if (angle > 0.55) clamped.slerp(idQuat, 1 - 0.55 / angle);
        eye.pupilPivot.quaternion.slerp(clamped, Math.min(1, delta * 9));
      } else {
        eye.pupilPivot.quaternion.slerp(idQuat, Math.min(1, delta * 5));
      }
    }
  }

  return { group, setExpression, lookAt, blink, update };
}
