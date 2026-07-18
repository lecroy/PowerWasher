// Disposition: the subject's emotional state, driven by how clean it is.
// The core promise of the pivot — appearance AND mood brighten together.
//
// A pure stage machine (node-testable) plus procedural presentation applied to
// a dedicated moodGroup in the transform chain (station bob → turntable →
// MOOD → subject), so mood motion composes with player rotation and never
// fights it. The eye kit is optional: subjects without a face still emote
// through posture (the buoy lists when grimy and rights itself as it shines).
import * as THREE from 'three';

// Floors are fractions of the completion denominator. `wary` sits at 1.5%
// (about one dwelt brush spot) so
// the eyes visibly brighten within the first couple seconds of spraying —
// the player must know the cleaning is working immediately. The top stage
// lands below every subject's completionTarget so the full arc always plays.
export const STAGES = [
  { id: 'distressed', label: 'DISTRESSED', face: '😟', min: 0 },
  { id: 'wary',       label: 'WARY',       face: '😯', min: 0.015 },
  { id: 'trusting',   label: 'TRUSTING',   face: '🙂', min: 0.32 },
  { id: 'happy',      label: 'HAPPY',      face: '😊', min: 0.58 },
  { id: 'overjoyed',  label: 'OVERJOYED',  face: '🤩', min: 0.8 },
];

// Once a stage is reached, the fraction must drop this far below its floor to
// demote — mood never flickers at a boundary.
const HYSTERESIS = 0.03;

// Presentation targets per stage. `slump` doubles as the object archetype's
// grimy list angle; `track` = whether the eyes follow the spray.
const MOOD_PARAMS = {
  distressed: { lidOpen: 0.22, sadness: 1.0,  blinkRate: 0.5, pupil: 0.85, mouthFrame: 0, shiver: 1.0,  slump: 1.0,  wiggle: 0,    track: 0 },
  wary:       { lidOpen: 0.5,  sadness: 0.55, blinkRate: 1.7, pupil: 0.9,  mouthFrame: 1, shiver: 0.45, slump: 0.6,  wiggle: 0,    track: 1 },
  trusting:   { lidOpen: 0.85, sadness: 0.18, blinkRate: 1.0, pupil: 1.0,  mouthFrame: 3, shiver: 0,    slump: 0.25, wiggle: 0.35, track: 1 },
  happy:      { lidOpen: 1.0,  sadness: 0,    blinkRate: 1.0, pupil: 1.1,  mouthFrame: 3, shiver: 0,    slump: 0,    wiggle: 0.7,  track: 1 },
  overjoyed:  { lidOpen: 1.0,  sadness: 0,    blinkRate: 1.3, pupil: 1.2,  mouthFrame: 4, shiver: 0,    slump: 0,    wiggle: 1.0,  track: 1 },
};

const SHIVER_HZ = 12;

export class Disposition {
  /**
   * @param {Object} opts
   * @param {'animal'|'object'} [opts.archetype]
   * @param {THREE.Group} opts.moodGroup   dedicated node; this class owns its transform
   * @param {Object|null} [opts.eyeKit]    createEyeKit() result, optional
   * @param {Function} [opts.onStageChange] (nextStage, prevStage, direction) => void
   */
  constructor({ archetype = 'animal', moodGroup, eyeKit = null, onStageChange = null }) {
    this.archetype = archetype;
    this.moodGroup = moodGroup;
    this.eyeKit = eyeKit;
    this.onStageChange = onStageChange;

    this._stageIndex = 0;
    this._clock = 0;
    // Smoothed presentation state so stage changes ease instead of snapping.
    this._current = { ...MOOD_PARAMS.distressed };
    this._suppression = 1; // shiver suppression while the spray soothes
    this._bounceY = 0;
    this._bounceV = 0;
  }

  get stage() {
    return STAGES[this._stageIndex];
  }

  get stageIndex() {
    return this._stageIndex;
  }

  setCleanFraction(fraction) {
    const f = Math.max(0, Math.min(1, fraction));
    let next = this._stageIndex;
    // Promote through any stages whose floor we now clear...
    while (next < STAGES.length - 1 && f >= STAGES[next + 1].min) next++;
    // ...demote only past the hysteresis band.
    while (next > 0 && f < STAGES[next].min - HYSTERESIS) next--;
    if (next !== this._stageIndex) {
      const prev = STAGES[this._stageIndex];
      const direction = next > this._stageIndex ? 1 : -1;
      this._stageIndex = next;
      if (direction > 0) this._bounceV = 1.4; // perk-up spring kick
      this.onStageChange?.(STAGES[next], prev, direction);
    }
  }

  // rawDelta: unscaled frame time (mood should not slow down during slow-mo).
  // sprayWorldPoint: where the stream is hitting, for eye tracking.
  update(rawDelta, { sprayContact = false, sprayWorldPoint = null } = {}) {
    this._clock += rawDelta;
    const target = MOOD_PARAMS[STAGES[this._stageIndex].id];
    const ease = Math.min(1, rawDelta * 4);
    for (const key of Object.keys(this._current)) {
      this._current[key] += (target[key] - this._current[key]) * ease;
    }

    // Shivering calms while the warm water is on the subject — mechanically a
    // raycast-stability guard, emotionally exactly right.
    const suppressionTarget = sprayContact ? 0.12 : 1;
    this._suppression += (suppressionTarget - this._suppression) * Math.min(1, rawDelta * 6);

    // Perk-up spring (position bounce on stage promotion).
    const stiffness = 60;
    const dampen = 8;
    this._bounceV += (-stiffness * this._bounceY - dampen * this._bounceV) * rawDelta;
    this._bounceY += this._bounceV * rawDelta;

    const m = this._current;
    const t = this._clock;
    const shiver = m.shiver * this._suppression;
    const group = this.moodGroup;

    if (this.archetype === 'object') {
      // Objects list to one side when grimy and right themselves as they come
      // back to life; no shiver, no breathing.
      group.rotation.set(0, 0, m.slump * 0.1);
      group.scale.setScalar(1);
    } else {
      const shiverX = Math.sin(t * SHIVER_HZ * Math.PI * 2) * 0.02 * shiver;
      const shiverZ = Math.sin(t * SHIVER_HZ * Math.PI * 2 * 1.31 + 1.7) * 0.016 * shiver;
      const breathe = Math.sin(t * Math.PI) * 0.008 * (1 - m.slump * 0.5);
      group.rotation.set(m.slump * 0.09 + shiverX, 0, shiverZ);
      group.scale.set(1, 1 - m.slump * 0.04 + breathe, 1);
    }
    // Happy sway + perk-up bounce compose for both archetypes. The bounce is
    // in world units on a ~5.6-unit subject, so it needs real amplitude.
    group.rotation.y = Math.sin(t * 2.6) * 0.045 * m.wiggle;
    group.position.y = Math.max(-0.06, this._bounceY * 1.1);

    if (this.eyeKit) {
      this.eyeKit.setExpression({
        lidOpen: m.lidOpen,
        sadness: m.sadness,
        pupil: m.pupil,
        blinkRate: m.blinkRate,
        mouthFrame: m.mouthFrame,
      });
      this.eyeKit.lookAt(m.track > 0.5 && sprayWorldPoint ? sprayWorldPoint : null);
      this.eyeKit.update(rawDelta);
    }
  }

  // Presentation snapshot for dev instrumentation and tests.
  debugInfo() {
    return {
      stage: this.stage.id,
      stageIndex: this._stageIndex,
      suppression: +this._suppression.toFixed(3),
      params: Object.fromEntries(
        Object.entries(this._current).map(([k, v]) => [k, +v.toFixed(3)]),
      ),
    };
  }
}
