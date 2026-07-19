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
    // minY: the skirt below the waterline is unreachable by spray — it must
    // not count toward completion.
    paint: { maskSize: 1024, minY: 0.26 },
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
      // Sweep-bot ceiling by real spraying is ~0.87 global / 0.73 worst-zone
      // (grazing angles and the cage eat the rest) — targets sit below that.
      completionTarget: 0.8,
      sectorTarget: 0.58,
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
    // Unreachable-surface exclusions from `node tools/bake-reachability.mjs` —
    // keeps the completion denominator honest (under-overhang ring).
    reachability: {
      data: () => import('../../assets/models/subjects/buoy/buoy.reach.json'),
    },
    // Old Red emotes too: googly eyes on the cream band, a listing hull that
    // rights itself, and a lamp that blinks back on at release.
    disposition: {
      archetype: 'object',
      eyes: {
        position: [0, 0.96, 0.115],
        forward: [0, 0, 1],
        scale: 0.062,
        spacing: 0.155,
        splay: 0.12,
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
    targetDims: [0.26, 0.35, 0.31], // re-normalized facing +Z (find-eyes detected +X)
    paint: { maskSize: 1024, minY: 0.008 },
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
      // Sweep-bot ceiling by real spraying (post-reachability): 0.84 global /
      // 0.72 worst-zone. Targets sit safely below — the bot is a conservative
      // floor on a deliberate human, so this finishes comfortably.
      completionTarget: 0.8,
      sectorTarget: 0.6,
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
        // Exact placements from `node tools/find-eyes.mjs` — sitting on the
        // model's own baked eyes. Regenerate after any re-normalization.
        placements: [
          { position: [-0.0402, 0.285, 0.0699], out: [-0.6708, 0, 0.7417] },
          { position: [0.0405, 0.2857, 0.0692], out: [0.6879, 0, 0.7258] },
        ],
        scale: 0.026,
        tint: 0xaeb6bd, // feather-grey lids, darker than the sclera
        mouth: false,   // the beak is the mouth
      },
    },
    // A third of the bird is unwashable (under folded wing plates, belly
    // underside) — bake-reachability keeps it out of the completion math.
    reachability: {
      data: () => import('../../assets/models/subjects/seagull/seagull.reach.json'),
    },
    // Wing split data from `node tools/find-wings.mjs` — enables real
    // flapping in the flyaway.
    wings: {
      data: () => import('../../assets/models/subjects/seagull/seagull.wings.json'),
    },
    release: { type: 'flyaway' },
  },
  {
    id: 'otter',
    displayName: 'Momo',
    speciesLabel: 'SEA OTTER',
    archetype: 'animal',
    stage: 'station',
    glb: () => import('../../assets/models/subjects/otter/otter.glb?url').then((m) => m.default),
    targetDims: [0.39, 0.5, 0.41], // sitting otter, re-normalized facing +Z
    paint: { maskSize: 1024, minY: 0.02 },
    zones: null,
    globTuning: {
      targetPieces: 7,
      goldChance: 0.14,
      armorChance: 0.2,
      clusterChance: 0.16,
      minY: 0.05,
      seed: 41,
    },
    difficulty: {
      // Dense fur = the toughest V1 job. Targets set from a real spray sweep,
      // not guessed (see sweep proof).
      completionTarget: 0.8,
      sectorTarget: 0.6,
      grimeResistance: 1.35,
      recommendedPressureRank: 0,
      playableArea: 4200,
      topologyComplexity: 1.2,
    },
    station: {
      waterline: 0,
      bobAmplitude: 0,
      cameraDistance: 1.32,
      cameraHeight: 1.12,
      lookAtHeight: 0.7,
      startYaw: 0.3,
    },
    disposition: {
      archetype: 'animal',
      eyes: {
        // find-eyes flagged #2+#3 (79% height, forward-facing, well-separated)
        // as the eyes — the nose (#0) and ears (#6/#8) are the decoy clusters.
        // Verified in-game.
        // Symmetrized from the #2/#3 cluster centers; scaled up to fully
        // cover the model's large baked eyes.
        placements: [
          { position: [-0.071, 0.393, 0.098], out: [-0.75, 0, 0.66] },
          { position: [0.071, 0.393, 0.098], out: [0.75, 0, 0.66] },
        ],
        scale: 0.042,
        tint: 0x6b4a32, // brown fur lids
        mouth: false,   // muzzle + nose read as the face
      },
    },
    // Dense sitting body: paw gaps, under-chin, belly underside all unwashable.
    reachability: {
      data: () => import('../../assets/models/subjects/otter/otter.reach.json'),
    },
    release: { type: 'slideSplash' },
  },
];

export function subjectForWave(wave) {
  return SUBJECTS[(Math.max(1, wave) - 1) % SUBJECTS.length];
}

export function subjectById(id) {
  return SUBJECTS.find((s) => s.id === id) ?? null;
}
