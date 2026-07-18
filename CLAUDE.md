# PowerWasher — Oil-Spill Rescue

A 3D oil-spill rescue game built with Three.js. The player pressure-washes
crude oil off wildlife and coastal objects; each subject's appearance AND
disposition brighten as it gets clean, ending in a scripted release moment.

Full design + phase status: `docs/PIVOT_PLAN.md`. Asset contract:
`docs/SUBJECT_SPEC.md`.

## Architecture

- `index.html` — entry point
- `src/main.js` — scene, game loop, win machine, patient lifecycle
- Subjects (per-patient content):
  - `src/subjects/manifest.js` — the subject registry (authored in meters; Node-importable — Vite `?url` imports stay inside lazy thunks)
  - `src/subjects/subjectLoader.js` — GLB load, world-scale normalize (`WORLD_SCALE`), oil material, coverage bake
  - `src/subjects/uvCoverage.js` — eroded UV coverage + body zones (completion denominators)
- Cleaning core:
  - `src/subjectGrime.js` — CPU-painted UV clean mask, brush stamping, `cleanStatus() → {global, minSector}`
  - `src/oilMaterial.js` — procedural crude-oil shader layer over the GLB's own material (never author dirty textures)
  - `src/spray.js` — pointer → mesh raycast (recursive; tar globs shield the surface)
- `src/globSystem.js` — tar globs (bonus targets: amber/crust/pocket variants, splits, armored spring)
- Emotion & payoff:
  - `src/disposition.js` — clean-fraction → 5-stage mood machine + procedural posture
  - `src/eyeKit.js` — procedural 3D eyes (real eyelid blinks, pupil look-at); faces live in code, not in models
  - `src/releaseMoments.js` — scripted completion payoffs
- `src/scenes.js`, `src/effects.js`, `src/waterJet.js`, `src/audio.js` (procedural WebAudio), `src/ui.js`/`ui.css`
- `src/progression.js`, `src/streak.js` (localStorage saves, `PROGRESS_VERSION 3`), `src/rng.js`
- `tools/` — `validate-glb.mjs` (asset acceptance gate), `uvRaster.mjs` (shared with the game bake), `make-buoy.mjs`
- `assets/models/subjects/<id>/` — subject GLBs (must pass `npm run validate:assets`)

## Stack

- Three.js for 3D rendering
- Vite for dev/build

## Dev

```bash
npm install
npm run dev              # left-click: spray · right-drag/Q/E: rotate subject
npm test                 # node --test, DOM-free
npm run validate:assets  # gate every subject GLB against docs/SUBJECT_SPEC.md
```

- `?debug=paint` — mask-in-UV overlay, F = flood fill, M = mask-on-model toggle
- Dev hooks: `__POWERWASHER_TEST_INPUT__`, `__POWERWASHER_LEVEL_INFO__`, `__POWERWASHER_FEEDBACK_INFO__`
- Headless verification: drive the cached Playwright chromium over raw CDP against the dev hooks (no npm deps needed)

## Agent Roles

- **Planner**: Fable 5 (`claude-fable-5`) — game design, architecture decisions, task breakdown
- **Executor**: Sonnet 4.6 (`claude-sonnet-4-6`) — implementation, coding, debugging
