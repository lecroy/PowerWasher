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
import { playBellTone, playGullSquawk, playSquelch } from './audio.js';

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
    // Snap the keepsake once the lamp has flickered on.
    photoAt: 1.6,
  };
}

// The bird: crouch → three hop-steps → leap into a rising spiral around the
// station → flies for the horizon (the fog swallows it). Works rig-free on a
// folded-wing model: banking, bobbing, and a body-pulse "flap" read as flight
// in this art style; wing nodes upgrade it later.
function flyaway(release, { subject, moodGroup, effects, eyeKit }) {
  const duration = 4.4;
  let t = 0;
  const beats = { hop1: false, hop2: false, hop3: false, leap: false };
  const worldPos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  eyeKit?.setExpression({ lidOpen: 1, pupil: 1.25, mouthFrame: 4 });

  return {
    update(rawDelta) {
      t += rawDelta;
      const g = moodGroup;

      if (t < 0.5) {
        // Anticipation crouch.
        const k = t / 0.5;
        g.scale.y = 1 - 0.1 * Math.sin(k * Math.PI);
        g.position.y = -0.05 * Math.sin(k * Math.PI);
        return false;
      }
      const wings = subject.wings;
      if (t < 1.35) {
        // Three excited hop-steps, wings test-fluttering on each hop.
        const k = (t - 0.5) / 0.85;
        const hop = Math.abs(Math.sin(k * Math.PI * 3));
        g.scale.y = 1 + hop * 0.04;
        g.position.y = hop * 0.28;
        g.rotation.y += rawDelta * 1.4;
        wings?.flap(hop * 0.35);
        for (const [beat, at] of [['hop1', 0.55], ['hop2', 0.83], ['hop3', 1.11]]) {
          if (!beats[beat] && t >= at) {
            beats[beat] = true;
            playGullSquawk(0.6 + Math.random() * 0.3);
          }
        }
        return false;
      }
      if (!beats.leap) {
        beats.leap = true;
        playGullSquawk(1.2);
        subject.root.getWorldPosition(worldPos);
        effects.celebrationBurst(worldPos, up, 1.3);
      }
      // A tight celebratory loop the close-up camera can actually watch, then
      // a fast climb-out toward the horizon. Fog does the goodbye.
      const f = (t - 1.35) / (duration - 1.35);
      const exit = Math.pow(Math.max(0, f - 0.55) / 0.45, 2);
      const angle = f * Math.PI * 3.2;
      const radius = 1.2 + f * 1.2 + exit * 26;
      const height = f * 1.2 + Math.pow(f, 3) * 14;
      g.position.set(Math.sin(angle) * radius, height, Math.cos(angle) * radius - exit * 34);
      // Bank into the turn.
      g.rotation.set(-0.25 - f * 0.15, angle + Math.PI / 2, 0.3, 'YXZ');
      if (wings) {
        // Real wingbeats: open wide, then beat — deep and quick on the climb,
        // longer glides as she recedes.
        const beat = Math.sin(t * 19) * (0.5 - f * 0.25);
        wings.flap(0.95 + beat);
        g.scale.setScalar(1);
      } else {
        // Wingless fallback: body-pulse suggests the beat.
        const flap = 1 + Math.sin(t * 16) * 0.05;
        g.scale.set(flap, 2 - flap, flap);
      }
      return t >= duration;
    },
    // Snap the keepsake mid-hop, while the bird is still on the table.
    photoAt: 1.0,
  };
}

// The otter: a happy wiggle → paw-clap → shuffle to the table edge → slide
// off with a splash and swim away. Rig-free — posture, hops, and a slide arc
// on the mood group, with a splash ring from effects at the tip-over.
function slideSplash(release, { subject, moodGroup, effects, eyeKit }) {
  const duration = 3.6;
  let t = 0;
  const beats = { clap: false, splash: false };
  const worldPos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  eyeKit?.setExpression({ lidOpen: 1, pupil: 1.2, mouthFrame: 4 });

  return {
    update(rawDelta) {
      t += rawDelta;
      const g = moodGroup;

      if (t < 1.1) {
        // Delighted wiggle + two paw-claps (a quick squash on each).
        const wiggle = Math.sin(t * 9) * 0.08;
        g.rotation.set(0, wiggle, wiggle * 0.4, 'YXZ');
        const clap = Math.abs(Math.sin(t * Math.PI * 2.5));
        g.scale.set(1 + (1 - clap) * 0.05, 1 - (1 - clap) * 0.06, 1);
        if (!beats.clap && t >= 0.5) {
          beats.clap = true;
          playSquelch(0.7);
        }
        return false;
      }

      // Shuffle to the edge, then tip and slide off into the water.
      const f = (t - 1.1) / (duration - 1.1);
      const slide = Math.pow(f, 1.7);
      g.position.set(0, -slide * slide * 5.2, -0.4 - slide * 4.5);
      // Roll onto her back as she goes — the iconic otter float.
      g.rotation.set(slide * 1.9, 0, Math.sin(t * 5) * 0.15 * (1 - f), 'YXZ');
      g.scale.setScalar(1);

      if (!beats.splash && f >= 0.42) {
        beats.splash = true;
        playSquelch(1.2);
        subject.root.getWorldPosition(worldPos);
        worldPos.y = 0;
        effects.celebrationBurst(worldPos, up, 1.4);
      }
      return t >= duration;
    },
    // Snap the keepsake during the happy clap, still on the table.
    photoAt: 0.75,
  };
}

const RELEASES = { bobSparkle, flyaway, slideSplash };

/**
 * @param {Object} release  the manifest entry's release config ({type, ...})
 * @param {Object} ctx      { subject, moodGroup, effects, eyeKit }
 * @returns {{ update(rawDelta): boolean }|null}  null for unknown types
 */
export function createReleaseMoment(release, ctx) {
  const factory = RELEASES[release?.type];
  return factory ? factory(release, ctx) : null;
}
