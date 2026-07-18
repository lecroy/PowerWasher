# Seagull "Pip" — Tripo generation notes

- Source: Tripo text-to-3D, task `59726e67-a577-403b-8ca5-2db5573ac65f`
  (v3.1-20260211, texture detailed, face-limit 18000, 30 credits).
- Post-processed with `node tools/normalize-glb.mjs seagull.glb --height 0.35`
  (naming contract, bottom-center origin, meters, 1024 PNG base color, PBR
  maps stripped). Validator: PASS (17,056 tris, 62.2% coverage, 0.00% overlap).
- v1 ships folded wings (`archetype: 'animal'`); the flyaway is procedural.
  A Blender wing-separation pass (`wing_L`/`wing_R`) upgrades it to 'bird'.
- Facing +Z confirmed; eye anchor probed from mesh: face surface z≈0.07 at
  y≈0.265 (see manifest `disposition.eyes`).
