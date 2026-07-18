// Subject registry: every cleanable patient/job in the game. The successor to
// levels.js's generator — one entry per subject, matching docs/SUBJECT_SPEC.md.
//
// Kept importable from plain Node (tools/validate-glb.mjs reads archetype and
// targetDims from here): all Vite-specific `?url` imports stay inside the lazy
// `glb()` thunks, never at module top level.

export const SUBJECTS = [
  {
    id: 'buoy',
    displayName: 'Old Red',
    speciesLabel: 'CHANNEL BUOY',
    archetype: 'object',
    stage: 'outdoor',
    glb: () => import('../../assets/models/subjects/buoy/buoy.glb?url').then((m) => m.default),
    targetDims: [0.7, 1.4, 0.7], // meters (validator + load-time normalization)
    paint: { maskSize: 1024 },
    zones: null, // 8-octant fallback keeps the anti-cheese minimum without authoring
    globTuning: {
      // Tar globs: bonus targets riding the subject (see globSystem.js).
      targetPieces: 8,
      goldChance: 0.12,   // amber keepsake globs
      armorChance: 0.22,  // hardened crusts (Power Nozzle food)
      clusterChance: 0.15, // oil pockets that burst into droplets
      minY: 0.3,          // keep tar above the waterline, in meters
      seed: 11,
    },
    difficulty: {
      // Fed to the unchanged win machine + computeParForWave/computeStars.
      completionTarget: 0.95,
      sectorTarget: 0.82,
      grimeResistance: 1.0,
      recommendedPressureRank: 0,
      playableArea: 2600, // legacy par units — tuned for a ~2 minute tutorial job
      topologyComplexity: 1,
    },
    // Meters + camera framing; the loader scales everything to world units.
    station: {
      waterline: 0.22,       // how deep the skirt sits below the water plane
      bobAmplitude: 0.035,
      cameraDistance: 3.4,
      cameraHeight: 1.35,
      lookAtHeight: 0.72,
      startYaw: 0.4,
    },
    // Old Red emotes too: googly eyes on the cream band, a listing hull that
    // rights itself, and a lamp that blinks back on at release.
    disposition: {
      archetype: 'object',
      eyes: {
        position: [0, 0.97, 0.125],
        forward: [0, 0, 1],
        scale: 0.042,
        spacing: 0.115,
        tint: 0xd63a30, // match the hull paint
        mouth: true,
        mouthOffset: [0, -0.1, 0.02],
      },
    },
    release: { type: 'bobSparkle', lamp: [0, 1.18, 0] },
  },
  {
    id: 'seagull',
    displayName: 'Pip',
    speciesLabel: 'SEAGULL',
    // Folded-wing v1: validated as 'animal' (no wing-node contract yet); the
    // flyaway is procedural. Wing nodes upgrade this to 'bird' later.
    archetype: 'animal',
    stage: 'station',
    glb: () => import('../../assets/models/subjects/seagull/seagull.glb?url').then((m) => m.default),
    targetDims: [0.31, 0.35, 0.26],
    paint: { maskSize: 1024 },
    zones: null,
    globTuning: {
      targetPieces: 6,
      goldChance: 0.15,
      armorChance: 0.18,
      clusterChance: 0.15,
      minY: 0.03,
      seed: 23,
    },
    difficulty: {
      completionTarget: 0.95,
      sectorTarget: 0.8,
      grimeResistance: 1.15, // feathers hold oil a little longer than paint
      recommendedPressureRank: 0,
      playableArea: 3200,
      topologyComplexity: 1.1,
    },
    station: {
      waterline: 0,
      bobAmplitude: 0,
      cameraDistance: 1.0,
      cameraHeight: 0.9,
      lookAtHeight: 0.73,
      startYaw: 0.3,
    },
    disposition: {
      archetype: 'animal',
      eyes: {
        // From mesh probe: face surface z≈0.07 at eye height, beak below at y=0.20.
        position: [0, 0.265, 0.074],
        forward: [0, 0, 1],
        scale: 0.022,
        spacing: 0.058,
        tint: 0xdfe3e6, // pale feather-grey lids
        mouth: false,   // the beak is the mouth
      },
    },
    release: { type: 'flyaway' },
  },
];

export function subjectForWave(wave) {
  return SUBJECTS[(Math.max(1, wave) - 1) % SUBJECTS.length];
}

export function subjectById(id) {
  return SUBJECTS.find((s) => s.id === id) ?? null;
}
