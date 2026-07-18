# PowerWasher → Oil-Spill Rescue: Pivot Plan

## 1. Context

PowerWasher currently has the player pressure-washing procedurally generated flat surfaces. The owner is pivoting to an **oil-spill rescue game**: the player still wields a pressure washer, but cleans crude oil off wildlife (birds, otters, seals, whales) and objects (boats, buoys). As a subject gets clean, its appearance *and disposition* brighten (miserable/shivering → happy) — a far stronger reward loop, and nothing like it exists in the genre.

### Decisions (confirmed with owner)
- **Full pivot** — flat-surface game retired; reusable systems carry forward.
- **Hybrid staging** — animals cleaned at an intimate **rescue station** (subject on washing table, front and center); birds **fly off happily** when clean; other animals get species-appropriate release beats. Objects (boats, buoys) cleaned in **outdoor coastal scenes**.
- **Art: stylized & cute** — low-to-mid poly, soft shapes, big expressive eyes.
- **V1: 3 subjects** — buoy (outdoor tutorial), seagull (station + fly-away), sea otter (station).
- **Models: dual pipeline** — Tripo (threejs-3d-generator skill) and Blender MCP, one acceptance spec.

### What the codebase sweep found (verified line refs)
**Rewritten** (flat-plane coupled): `surface.js` (planar world→texel stamp math :1025-1089, never uses `raycast.uv`), `spray.js` (raycasts a hardcoded math plane :11-17), `levels.js` (2D raster regions), main.js pan/viewport math (:596-755), `vegetation*.js` (delete), `dirtSystem.js` placement (:411-415; mechanics survive).

**Carries over ~unchanged**: `progression.js` (nozzle tiers/shapes), `streak.js` (stars/streak/par/persistence), `ui.js` mechanics (score/combo/Pressure Surge/progress bar — copy strings retheme), `waterJet.js` (needs only nozzle origin + target point), `effects.js` (impact particles already take position+normal — mesh-ready), `audio.js` (procedural WebAudio), post stack (Bloom/CA/vignette/SMAA), and — critically — **the win-condition state machine** (main.js:969-1044) which consumes `cleanStatus() → {global, minSector}` and is metric-agnostic.

**Enablers**: Three.js 0.167.1 ships GLTFLoader, MeshSurfaceSampler, AnimationMixer (unused, importable). `Raycaster` returns `.uv/.face/.point/.normal` at the hit. Tests are dependency-free `node --test` (tests/endless.test.mjs) — new math modules must stay DOM-free.

---

## 2. Architecture (mesh-cleaning rewrite)

### Grime on meshes — CPU UV-space painting (adapt, don't reinvent)
- Keep the proven CPU Uint8Array mask pipeline from surface.js, re-addressed by **mesh UVs**: pointer raycast → `intersection.uv/.face` → stamp a **disc** brush (the planar lens shape is meaningless wrapped on a body) into a per-subject R8 DataTexture. Keep parabolic falloff + `stampRate*elapsed` dwell + additive clamp verbatim (surface.js:1047-1071). Nozzle tiers map to `brushWorldRadius` + rate (replaces `hitHalfL/H` in progression.js tier data).
- **Texel-density compensation** per stamp: `texelsPerWorldUnit = sqrt(uvTriArea/worldTriArea) * maskSize` from the hit triangle; brush radius in texels clamped [2, 48].
- **Mask size**: 1024² for hero animals, 512² for props (per-subject `paint.maskSize` in the manifest).
- **Oil appearance = procedural shader layer** via `onBeforeCompile` on the GLB's own MeshStandardMaterial (`oilMaterial.js`) — *no dirty-texture authoring; any clean GLB gets its oily state free*: darkening tint mix, roughness → 0.12 gloss where oily, Y-stretched 2-octave noise drip streaks, fake thin-film **rainbow iridescence at glancing angles** (reuse hsl2rgb GLSL from waterJet.js:51), `clean = smoothstep(0.28,0.52, dilate4tap(mask))` (dilation hides UV seam gutters), plus a `hintZone` rim-pulse uniform for find-the-last-spot.
- Cut for v1: buildup/displaced-grime lip and surface impact-ring shader — `effects.surfaceImpact` already gives mesh-ready hit feedback.

### Completion & zones
- `uvCoverage.js` (pure, node-testable; shares `tools/uvRaster.mjs` with the validator): at load, rasterize all UV triangles → **coverageMask** (covered texels eroded 1 texel — atlas padding/seam gutters excluded so 100% is reachable) + **zoneMap** (texel → body-zone id, classified by object-space zone volumes from the subject spec; fallback = 8-octant bbox split) + **overlap report** (validation gate).
- `subject.cleanStatus()` returns `{global, minSector}` — same shape as today; minSector = worst *body zone*. **One-line source swap** in the win machine. Effective completionTarget ≈ 0.95 vs eroded coverage.
- **Gated zones** (under-wings, otter belly — revealed by trust beats at 50%): excluded from both the global denominator and minSector until revealed, else the target is unreachable. Zone spec carries `gatedUntil: <stage>`.

### Oil globs (`globSystem.js`, adapted from dirtSystem.js)
- Placement via `MeshSurfaceSampler`: bake ~200 candidate surface points+normals at load; spawn with min-distance rejection; globs parented to `subjectRoot` (ride the turntable), oriented to surface normal, embedded ~30%.
- **Mechanics preserved verbatim**: `hit()` API, gold/armor/cluster variants, hitsRequired, split-into-4, points 10/25/50 — main.js hit loop (:902-955) unchanged. Hit test = `distance(globPos, hit.point) < brushWorldRadius*1.4` AND facing check (can't clean globs on the far side). Delete chunk-streaming/pan code.

### Disposition system (`disposition.js`, net-new)
- Six stages driven by clean fraction (0.03 hysteresis), per the content spec table in §3.
- **Expression decals, no rig**: 2 eye quads + mouth quad on a per-subject `faceAnchor`; one shared 1024² expression atlas (4×2 grid: miserable→joyful + blink), UV-offset per stage, scale-pop on change. Acceptance spec requires models with subtle/no baked eyes.
- **Procedural body motion, no rig** (~120 lines, additive transforms composed after turntable rotation): shiver (amplitude ∝ misery; suppressed while spray contacts the subject — reads as calming, and prevents raycast/stamp smear), slump, breathing pulse, perk-up spring bounce on stage-up, tail/wing wiggle on named nodes.
- Optional AnimationMixer path when a GLB has clips (Tripo rig) — never required.
- **Release moments** (`releaseMoments.js`): scripted, rig-free. Bird: anticipation squash → flight along authored CatmullRomCurve3 with wing-node flap + feather burst. Otter: joy-bounce → slide off table → splash ring → back-float clap. Buoy: lamp blinks on (bloom pulse) + bell tones + double-bob ring wave. `play(root, effects, onComplete)` → existing `showCompletionReveal`.

### Camera & staging
- **Fixed camera + turntable (rotate the SUBJECT), no OrbitControls** — both design agents converged here: preserves the camera-attached nozzle (waterJet.js:100), camera-shake pivot, DOM popups, post stack untouched; reuses the drag-input pattern 1:1 (main.js:802-811, `panVel` → `rotVel`; drag-X = yaw, drag-Y = pitch ±30°).
- `scenes.js`: rescue station = 2048×1024 painted backdrop (image-generator) on a cylinder-arc + table + 2-3 low-poly props + gradient floor disc. Outdoor = procedural gradient sky + painted horizon billboard + sine-water plane shader + subject bob.
- **No three-mesh-bvh, no DRACO** for v1 — the ≤25k-tri acceptance budget is the mitigation (~1-2ms vanilla raycast). Revisit only if budgets bust.
- Frame order (prevents paint smear): disposition motion → `updateMatrixWorld()` → raycast → stamp, same frame.

### Module refactor map
| Existing | Verdict | Notes |
|---|---|---|
| main.js (1098) | Adapt (~850) | Delete pan math :596-755; drag→turntable; raycast subjectRoot; `surface.*`→`subject.*`; win machine intact; wire disposition/release |
| surface.js (1254) | Replace → `subjectGrime.js` (~450) | Transplant stamp falloff, cleanStatus caching, complete() snap |
| dirtSystem.js (673) | Adapt → `globSystem.js` (~480) | Swap placement; keep hit/variant/scoring core |
| spray.js (158) | Adapt | Mesh raycast; cursor decal orients to hit normal |
| levels.js (834) | Replace → `subjects.js` manifest (~300) | Spec registry; seeded-RNG/dispatch skeleton reused for patient queue |
| waterJet.js / effects.js / audio.js | **Keep** | effects fed hit normal at main.js:1073; audio gains species vocals later |
| progression.js (250) | Adapt | `hitHalfL/H` → `brushWorldRadius` per tier |
| streak.js (372) | Adapt | **PROGRESS_VERSION 3** (follow migrateV1 pattern :54): keep score/tier/shape/streak, `levelIndex`→`subjectIndex`, add `rescued[]` |
| ui.js (808) | Adapt | API unchanged; copy retheme (§3); mood-face portrait; polaroid beat in results modal |
| vegetation*.js (581) | **Delete** | |

**New modules**: subjectGrime, oilMaterial (~200), uvCoverage (~280, pure), subjectLoader (~250), disposition (~300), releaseMoments (~250), scenes (~200), subjects (~300). Net ~7.6k lines — same order as today.

**Perf budget**: mask 1024² R8 = 1MB upload on dirty frames (≤ today's cost); cleanStatus stride-4 resample ≤150ms cadence; draw calls ≈65; subject GLB ≤4MB.

---

## 3. Content & experience design

### Narrative frame
Volunteer at **Driftwood Cove Wildlife Rescue** after the tanker *Peregrine* runs aground. "Waves" become **Patients within Days** (a Day = 2-3 patients). Linear **Intake Board** level select (oil-black polaroid silhouettes), replayable for hearts. Meta-reward: the **Release Wall** — a polaroid per rescued animal with heart rating and keepsakes (v1: polaroid beat on results modal; full wall is fast-follow).

### Full roster — 20 subjects, 5 acts (RS = rescue station, OUT = outdoor, SP = special staging)
| # | Act | Subject | Type | Hook |
|---|---|---|---|---|
| 1 | 1 · Harbor Lights | Channel Buoy "Old Red" | OUT | Tutorial; dead lamp relights — a watching seagull becomes Patient 2 |
| 2 | | Seagull "Pip" | RS | First animal + first fly-away; teaches the trust loop |
| 3 | | Dock Gear (life ring, cleat, rope) | OUT | Multi-target triage |
| 4 | | Mallard Duck | RS | Water-beads-off-clean-feathers shader payoff |
| 5 | 2 · Tide Pool Pals | Sea Otter "Momo" | RS | Dense fur, slow satisfying clean; belly-roll trust reveal |
| 6 | | Hermit Crab | SP | Magnifier rig; release = scuttles into a shiny new shell |
| 7 | | Sea Turtle Hatchling | RS | Shell scutes = natural zone grid |
| 8 | | Puffin | RS | Beak colors literally return with cleanliness |
| 9 | 3 · Open Water | Fishing Boat "Dottie" | OUT | Hull waterline ring + painted-name reveal |
| 10 | | Harbor Seal Pup | RS | Most huggable flinch→lean-in arc |
| 11 | | Pelican | RS | Pouch interior fiddly zone; comic gulp when happy |
| 12 | | Octopus "Inky" | SP | Eight arms = eight zones; holds arms up for you once trusting |
| 13 | | Lighthouse Lamp Room | OUT | Act capper; the beam sweeps back on |
| 14 | 4 · Storm Surge | Cormorant | RS | The iconic spill bird; frozen wings-spread → diving joyfully |
| 15 | | African Penguin | RS | Tuxedo reveal (real-world Treasure-2000 nod) |
| 16 | | Loggerhead Turtle | RS | Armored tar plates demand Power Nozzle |
| 17 | | Dolphin | SP | Half-submerged pool; squirts water back when happy |
| 18 | 5 · The Big One | Walrus "Chief" | RS | Huge canvas; harrumphs → proud bellows |
| 19 | | Albatross | RS | Majestic penultimate fly-away, sunset lap |
| 20 | | Humpback Calf "Baleen" | SP | FINALE: shallow-water sling, 5 pannable body sections; mother breaches at release |

Variety rule: no two consecutive patients share an archetype within an act. Difficulty arc: objects → birds (release payoff) → mammals (fur density = grimeResistance) → armored tar (tier gating) → whale scale finale.

### V1 subjects in depth
**Buoy "Old Red"** (tutorial, OUT, 2-2.5 min): zones = lamp cage (fiddly), bell, lettering band ("OLD RED" emerges), waterline grime ring (big sweep), base skirt + 2 hardened crusts. Objects emote too: rights itself at 50% with a proud bell "bong"; lamp flickers at 95%; **restored beat** = lamp blinks on + three bell tones + double-bob ring wave → smash cut: the watching gull is oil-soaked. She's Patient 2.

**Seagull "Pip"** (RS, 3-4 min): zones = head/face (fiddly), beak, chest, belly, wing tops, **under-wings (gated — revealed by the 50% wing-lift)**, back/tail, feet. Tar on wingtips/tail, crust on back, oil pocket at belly. Arc: hunched shivering ball, eyes shut → 25% eyes half-open → **50% stands, eyes fully open (slow-mo micro-moment), lifts one wing** → 75% tail wags, leans into stream → 95% full-body shake flinging droplets. **Release**: crouch → shake → three hops → spiral takeoff around the station → flies to the sun; one white feather drifts down; polaroid flash.

**Sea Otter "Momo"** (RS, 5-6 min, highest grimeResistance): zones = face (fiddly), head, chest, **belly (gated — 50% roll-over into float pose)**, paws (gated 25%), flanks, back, tail. Heavy belly slick, tar in paw webbing, crusts on back, chest oil pocket. Arc: covers face with paws → peeks → rolls over → plays with the stream → grooms vigorously. **Release**: towel rub → backflip into release pool → back-float, claps, cracks a celebratory scallop → waves.

### Disposition arc (data-driven, per-subject config)
| Stage | Clean % | Posture/idle | Eyes | Vocals (procedural) | Spray reaction |
|---|---|---|---|---|---|
| DISTRESSED | 0-24 | hunched, head tucked, strong shiver | shut | slow sad whimpers | small flinch |
| WARY | 25-49 | head up, watching, mild shiver | half-open | curious peeps | flinch fades, head tracks nozzle |
| TRUSTING | 50-74 | upright + **gated-zone reveal** | open, sparkle | first happy call + stinger | leans toward stream |
| HAPPY | 75-94 | perky, preens/plays | open | chirps on combos | eyes-closed lean-in |
| OVERJOYED | 95+ | shake, bounce | sparkle+ | rapid excited calls | chases the stream |
| RELEASED | ≥ target + zones | scripted release choreography | — | fanfare | — |

Stage-up = 0.6s micro-moment: camera nudge + brief slow-mo (exists) + stinger + posture change. Mood-face HUD portrait morphs sad→happy next to CLEANLINESS % (mood IS cleanliness in v1 — one variable). Species timbres in audio.js: gull = sawtooth squawk, otter = square-wave squeaks, buoy = FM bell.

**Pressure-too-strong: NO for v1** (cozy, purely positive). V2 hook: Comfort meter that pauses lean-in bonus if Turbo Cannon held on face zones — never fails or hurts the patient.

### Mechanics retheme map
| Existing | Becomes |
|---|---|
| Debris chunk | **Tar Glob** (same economy) |
| Armored variant | **Hardened Crust** — needs Power Nozzle (tier gating's teeth) |
| Cluster split | **Oil Pocket** — bursts into 4 droplet mini-globs |
| Gold variant | **Amber Glob** — keepsake inside (feather, ring, bottle cap) pinned to the polaroid |
| Stars | **Hearts** (1-3), "Rescue Rating" — same math |
| Par / Streak | **Triage Par** / **Rescue Streak** |
| Nozzle tiers/shapes | Keep names & mechanics; reflavor unlocks as rescue-org equipment approvals |

Copy retheme (verified locations): 'WAVE'→'PATIENT' (ui.js:228), 'ACTIVE SURFACE'→patient card 'PIP · SEAGULL' (:237,:406), 'SURFACE CLEARANCE'→'CLEANLINESS' (:256), title copy → 'WASH AWAY THE OIL · CLEAR THE TAR · EARN THEIR TRUST' (:383), 'SURFACE CLEAR'→'RESCUE COMPLETE' (:622), 'NEXT LEVEL'→'NEXT PATIENT' (:644), 'HOLD TO ENGAGE'→'HOLD TO WASH' (:770), pw_highWave → day count under v3 migration (:116).

### Juice list (what makes it sing)
1. Oil visibly drips off during washing (gravity-directed streaks in the oil shader)
2. The 50% eyes-open moment — slow-mo, sparkle, first eye contact with camera
3. Trust reveals physically open new zones (wing-lift, otter roll) — progress changes what you can *reach*
4. 95% full-body shake speckles the lens, then wipes clean
5. Towel-dry finisher — one interactive wipe pass before release
6. Polaroid snap freeze-frame at release → Release Wall
7. Rainbow-tinted mist during Pressure Surge
8. Continuity cameos — released animals reappear in later backdrops

---

## 4. Asset pipeline

### Acceptance spec (`docs/SUBJECT_SPEC.md` — the hand-off contract for both generators)
- **GLB**, single file, textures embedded, root node `subject_root`, no extensions (no Draco/quantization/basisu), no cameras/lights/skins/animations.
- **Tris**: hero animal 8-25k; prop 3-15k; staging ≤5k. (Budget IS the no-BVH mitigation.)
- **Meshes**: one paintable mesh named `body`; bird wings = separate nodes `wing_L`/`wing_R`, origin at shoulder, folded rest pose — flap = node rotation, zero rigging. **No rig/morphs required** (Tripo rig saved as `-rigged.glb` sibling, never loaded in v1).
- **Material**: exactly one on body(+wings), base-color only, 1024² PNG (props 512²), sRGB.
- **UVs (hard requirements)**: single set, islands in [0,1], **non-overlapping (≤2% multi-covered texels), no mirrored UVs**, padding ≥4px@1024, atlas coverage ≥50%, texel-density variance ≤4×, no degenerate UV tris.
- **Scale/orientation**: meters, +Y up, faces +Z, origin bottom-center; bbox within ±20% of manifest targetDims (seagull ≈ 0.30×0.35×0.40m, otter ≈ 0.35×0.30×0.75m, buoy ≈ 0.7×1.4×0.7m). Subtle/no baked eyes (decals provide expression).

### Validation
- **`tools/validate-glb.mjs`** — zero new deps (GLB header+JSON+BIN parse in plain Node): tri counts vs budget, material/texture audit, UV coverage % + **overlap %** (512² scanline occupancy raster, ~50 lines), degenerate/inverted UV tris, bbox/origin sanity vs manifest, node-name contract, forbidden content. `--json` output feeds generation-session iteration loops. npm script `validate:assets`.
- **`tools/uvRaster.mjs`** — the shared rasterizer, imported by BOTH the validator and the game's load-time coverage bake (write once).
- **In-game `?debug=paint`**: corner ortho overlay of the mask in UV space + UV wireframe; flood-paint mode proving 100% reachable; red mask-overlay toggle on the 3D subject. Note: GLTFLoader uses `flipY=false` — verify stamp texel-row math visually here.

### Repo layout & loading
```
assets/models/subjects/<id>/  <id>.glb  concept.png  notes.md
assets/models/staging/rescue-station/   table.glb bucket.glb towel.glb
assets/backdrops/  station_backdrop.png coast_horizon.png
assets/decals/     expressions.png
tools/             validate-glb.mjs uvRaster.mjs
src/subjects/      manifest.js subjectLoader.js
```
- **Manifest = JS module** (matches levels.js's Vite `?url` lazy-import pattern :22-28). Per entry: id, displayName, archetype, stage, glb import, targetDims, station placement, `paint.maskSize`, `zones[]` (local AABBs + optional `gatedUntil`), `release` params, `disposition` (faceAnchor, eyeScale, shiverAmp), `wings` (bird only).
- **Loader**: GLTFLoader; normalize scale/center; apply oilMaterial; run coverage/zone bake; **preload next subject when results modal opens** (mirrors `surface.preloadTheme` at main.js:327); cache max 2 resident with full dispose on evict.

### Generation recipes (per subject)
- **Step 0 (shared)**: concept via threejs-image-generator — front-¾, neutral pose, dot eyes, flat background, "cute rounded low-poly, Kirby/Animal-Crossing."
- **Recipe A — Tripo**: image-to-3D → stylize/low-poly at budget → texture → skip rig → download → `validate-glb --json` → fix loop (multi-material → rebake; UV overlap/mirroring → Blender MCP Smart UV Project + rebake diffuse onto new UVs; scale/origin → Blender transform). Bird: Blender finishing pass separates wings.
- **Recipe B — Blender MCP**: primitive blockout → voxel remesh → decimate to budget → Smart UV Project (margin 0.02) → bake base color 1024 → export (verbatim settings in spec doc).
- Iteration: ≤3 attempts per failure class, then flag in notes.md. Assets enter the manifest only after validator pass + debug-paint sweep.
- Expression atlas + backdrops: threejs-image-generator (one shared expression sheet works across v1 animals).

---

## 5. Implementation phases

> **Status (2026-07-18, night):** Phase 5 ✅ — legacy deleted: `surface.js`, `levels.js`, `dirtSystem.js`, `vegetation*.js`, `tests/endless.test.mjs`, and 608 MB of retired surface textures (git history preserves everything). `createSeededRng`/`deriveSeed` extracted to `src/rng.js` (bit-identical mixers — existing campaign seeds unaffected); `LEVEL_GENERATOR_VERSION` inlined into streak.js as legacy save metadata. Target-agnostic tests ported to `tests/career.test.mjs` (pressure gating, banked-result reconciliation, throughput curve, par normalization). CLAUDE.md rewritten for the rescue-game architecture. Production build: ~28 MB → **1.6 MB**. 81 tests green; full boot→release→results smoke passed post-surgery. **The pivot's code migration is complete** — remaining work is content: animal models (blocked on TRIPO/GEMINI keys or Blender MCP), intake board, Release Wall.
>
> **Status (2026-07-18, evening, cont.):** Phase 4 core ✅ — full HUD/modal/title copy retheme (PATIENT/CLEANLINESS/TAR/RESCUE COMPLETE/PATIENT RELEASED/NEXT PATIENT/HOLD TO WASH), **PROGRESS_VERSION 3** (`normalizeStoredProgress` exported + tested; v1/v2 saves keep their whole career and gain `rescued: []` — the Release Wall's source of truth, appended on every completion), **results polaroid** (center-crop JPEG captured right after `composer.render()` on completion; excluded from the banked pendingResult to keep localStorage lean), and the stylized-cute pass (brighter sky/water palette, sun disc, warmer stronger lights, bloom threshold raised so clean paint doesn't blow out). Verified headlessly incl. live v2→v3 migration in the browser. 88 tests green. Remaining Phase 4 scope: intake-board level select + Release Wall gallery (need the roster), otter (blocked on model).
>
> **Status (2026-07-18, evening):** Phase 3 core ✅ — disposition system shipped with a **procedural 3D eye kit** (`src/eyeKit.js`: real rotating eyelids/blinks, pupil look-at tracking the spray, catchlights, canvas-frame mouth) instead of the originally planned flat decals — chosen over Blender-side facial rigging so every subject gets full emotional range from code with zero per-model animation work. `src/disposition.js` (5-stage machine + hysteresis, procedural posture: shiver/slump/list/perk-up bounce, spray-calms-shivering), `src/releaseMoments.js` (buoy bobSparkle: bell tones, sparkle burst, lamp relights via `effects.celebrationBurst`), mood-face HUD (`ui.setMood`), stage-up slow-mo micro-moments + `playMoodStinger`/`playBellTone` in audio.js. Buoy verified end-to-end headlessly: distressed (eyes shut, listing) → trusting at 60% (eyes open, tracking spray, righted) → release → results. 84 tests green. **Remaining Phase 3 scope blocked on the seagull model** (no TRIPO/GEMINI keys): wing flap, gated under-wing zones, flyaway release.
>
> **Status (2026-07-18, later):** Phase 2 ✅ complete — `src/globSystem.js` ports the debris economy onto the mesh (MeshSurfaceSampler placement above the waterline, deterministic per wave; tar/amber/crust/pocket variants; hit-points, splits, and the armored spring reaction now animate in body-local space so they ride the turntable). Spray raycasts recursively (tar shields the surface — no painting through globs), main.js hit loop restores combos/Pressure Surge/`playComboTierUp`, and par/star bonuses are real again. 9 new unit tests (76 total); verified headlessly (8 globs spawn, spray destroys one, +10 popup, chain meter moves). Polish note: dark tar is subtle against the still-oily hull — consider a rim highlight in the Phase 3/4 art pass.
>
> **Status (2026-07-18):** Phase 0 ✅ complete (spec, uvRaster, validator, 26 pipeline tests) and hardened by an adversarial verification pass (21 confirmed findings fixed — NaN/index corruption gates, order-independent overlap detection, stacked-shell backstop, accessor bounds, fail-closed CLI). Phase 1 ✅ complete: procedural placeholder buoy (no Tripo/Gemini API keys available — recipes unchanged, swap the GLB when keys exist), mesh cleaning core, turntable, outdoor scene, win machine on `subject.cleanStatus()`, verified end-to-end headlessly (boot → spray raises clean fraction → rotate → 3-star completion modal, zero console errors). Carry-forward polish notes: scene reads dark/moody rather than stylized-cute (lighting + water pass needed), oil iridescent sheen is subtle at distance, HUD copy still surface-flavored (Phase 4), `streak.js` bonus component now vacuously satisfied when a job has no bonus targets (tar globs restore it in Phase 2).

**Phase 0 — Pipeline gates (nothing else starts until these exist)**
`docs/SUBJECT_SPEC.md`, `tools/uvRaster.mjs`, `tools/validate-glb.mjs`, `validate:assets` script. Node tests: uvRaster on synthetic quad/UV-sphere fixtures (assert coverage, overlap detection, 100%-reachable after erosion).

**Phase 1 — Mesh cleaning core, proven on the buoy**
Generate buoy GLB (Recipe A; simplest — no wings/expressions). `subjectLoader.js`, `oilMaterial.js`, `subjectGrime.js`, `uvCoverage.js`; spray.js → mesh raycast; drag input → turntable; win machine source swap (`subject.cleanStatus()`); `?debug=paint`. **Playable: wash a buoy start-to-finish.**

**Phase 2 — Globs & scoring**
`globSystem.js` (MeshSurfaceSampler placement, mechanics preserved); rewire main.js hit loop; combos/Surge/stars flow end-to-end on the buoy.

**Phase 3 — Disposition & release**
`disposition.js` (6 stages, procedural motion, spray-calm shiver suppression), expression decal system + generated atlas, `releaseMoments.js` (buoy lamp beat first), mood-face HUD, species vocals in audio.js. Then generate seagull → wings, gated under-wing zones, fly-away release.

**Phase 4 — Content & meta**
Otter (gated belly roll, towel+pool release), `subjects.js` manifest + patient sequencing (Day/Intake framing), `scenes.js` backdrops (station + outdoor via image generator), full UI copy retheme, results-modal polaroid, **PROGRESS_VERSION 3 migration** (test: v2 fixture → v3 keeps score/tier/streak).

**Phase 5 — Cleanup & ship**
Delete vegetation*.js + pan math + levels.js; retire old tests, port keepers (par/stars/streak tests are target-agnostic); update CLAUDE.md architecture section; README/title copy; full QA pass.

Deferred (fast-follow): Release Wall gallery, towel-dry finisher, Comfort meter, remaining 17 roster subjects (whale finale reuses pan math concepts — git history has it).

## 6. Verification
- **Unit** (`node --test`, all DOM-free): uvRaster fixtures, zone classification + gating exclusion, texel-density compensation clamp, disposition thresholds/hysteresis, migrateV2→V3, glob pool min-distance.
- **Asset gate**: `npm run validate:assets` green for all manifest entries; `?debug=paint` flood sweep reaches 100% per subject.
- **Playthrough per phase**: `npm run dev` → wash the subject end-to-end; confirm win → hearts → streak → next patient; reload mid-level and post-result (pendingResult banking must survive).
- **Perf**: existing `__POWERWASHER_*` dev instrumentation — frame time during full-spray + turntable drag; draw calls ≈65; no per-frame texture upload when not painting.
- **Build**: `npm run build` + `vite preview` smoke test (GLB/?url asset paths resolve in prod build).
