// Release moments: the scripted payoff when a subject reaches fully clean —
// the emotional climax of each job, played before the results modal.
//
// Each moment is a small timeline driven by main.js's loop:
//   const moment = createReleaseMoment(entry.release, ctx);
//   ...each frame: if (moment.update(rawDelta)) → done, show results.
//
// Phase 3 ships the buoy's 'bobSparkle' (lamp relights, bell rings, proud
// double-bob). The bird 'flyaway' and mammal beats land with their models.
import * as THREE from 'three';
import { playBellTone } from './audio.js';

// The buoy: anticipation dip → proud double-bob with bell tones and a droplet
// burst → the lamp blinks on and STAYS on (bloom sells it) → wide happy eyes.
function bobSparkle(release, { subject, moodGroup, effects, eyeKit }) {
  const duration = 2.1;
  let t = 0;
  const beats = { dip: false, bob1: false, bob2: false, lamp: false };

  // Lamp glow: an emissive orb at the authored lamp position, parented to the
  // subject so it rides every transform. Left glowing after the moment.
  const lampLocal = new THREE.Vector3().fromArray(release.lamp ?? [0, 1.2, 0]);
  const lamp = new THREE.Mesh(
    // Wider than the lamp housing so the glowing shell pokes through the hull
    // as a visible halo band (bloom does the rest).
    new THREE.SphereGeometry(release.lampRadius ?? 0.16, 18, 12),
    new THREE.MeshStandardMaterial({
      color: 0xffd27a,
      emissive: 0xffb340,
      emissiveIntensity: 0,
      transparent: true,
      opacity: 0.95,
    }),
  );
  lamp.position.copy(lampLocal);
  subject.root.add(lamp);

  const worldPos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  return {
    update(rawDelta) {
      t += rawDelta;

      if (!beats.dip && t >= 0) {
        beats.dip = true;
        eyeKit?.setExpression({ lidOpen: 0.1, mouthFrame: 2 });
      }
      // Anticipation: sink and hold...
      if (t < 0.45) {
        moodGroup.position.y = -0.05 * Math.sin((t / 0.45) * Math.PI * 0.5);
        return false;
      }
      // ...then two proud bobs (damped bounce), bells on each crest.
      const bob = Math.exp(-(t - 0.45) * 2.2) * Math.sin((t - 0.45) * 9) * 0.12;
      moodGroup.position.y = bob;

      if (!beats.bob1 && t >= 0.6) {
        beats.bob1 = true;
        playBellTone(0);
        eyeKit?.setExpression({ lidOpen: 1, pupil: 1.25, mouthFrame: 4 });
        lamp.getWorldPosition(worldPos);
        effects.celebrationBurst(worldPos, up, 1.1);
      }
      if (!beats.bob2 && t >= 1.15) {
        beats.bob2 = true;
        playBellTone(1);
      }
      if (t >= 0.9) {
        // Lamp fades up and flickers alive, then locks on.
        const flicker = t < 1.4 ? (Math.sin(t * 43) > -0.2 ? 1 : 0.25) : 1;
        lamp.material.emissiveIntensity = Math.min(1, (t - 0.9) / 0.4) * 2.6 * flicker;
        if (!beats.lamp && t >= 1.4) {
          beats.lamp = true;
          playBellTone(2);
        }
      }
      return t >= duration;
    },
  };
}

const RELEASES = { bobSparkle };

/**
 * @param {Object} release  the manifest entry's release config ({type, ...})
 * @param {Object} ctx      { subject, moodGroup, effects, eyeKit }
 * @returns {{ update(rawDelta): boolean }|null}  null for unknown types
 */
export function createReleaseMoment(release, ctx) {
  const factory = RELEASES[release?.type];
  return factory ? factory(release, ctx) : null;
}
