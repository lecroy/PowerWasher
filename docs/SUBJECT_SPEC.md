# Subject Model Acceptance Spec

The contract every cleanable-subject GLB must pass before it enters
`src/subjects/manifest.js` — regardless of whether it was generated with
Tripo, Blender MCP, or by hand. The in-game cleaning system paints a
per-texel mask addressed by the model's UVs; the UV rules below are what
make that mechanic work. **A model is accepted only when
`node tools/validate-glb.mjs <file> --archetype <a>` passes AND an in-game
`?debug=paint` flood sweep reaches 100%.**

Hand this document, verbatim, to any model-generation session.

## 1. File & scene

| Rule | Level |
|---|---|
| glTF 2.0 **binary (.glb)**, single file, all textures embedded | FAIL |
| One scene, exactly one root node named `subject_root` | FAIL |
| No extensions: `KHR_draco_mesh_compression`, `KHR_mesh_quantization`, `KHR_texture_basisu`, `KHR_lights_punctual` | FAIL |
| No cameras, no skins, no animations in the file | FAIL |
| Other extensions present | WARN (ignored at load) |

Rigged/animated variants from Tripo may be kept as `<id>-rigged.glb`
siblings for future use — they are never loaded in v1.

## 2. Geometry budgets (triangles)

| Archetype | Budget | Over max | Under min |
|---|---|---|---|
| Hero animal subject (`bird`, `animal`) | 8,000–25,000 | FAIL | WARN |
| Prop subject (`object`: buoy, boat) | 3,000–15,000 | FAIL | WARN |
| Staging prop (table, bucket, towel) | ≤ 5,000 | FAIL | — |

The max is a raycast-performance gate (no BVH dependency in v1); the min is
an art-quality floor. Triangles only (glTF primitive mode 4).

## 3. Meshes & naming

- Exactly one paintable mesh node named **`body`**. Optional non-paintable
  children: `detail_*`.
- **Bird archetype**: wings are separate child mesh nodes **`wing_L`** /
  **`wing_R`**, each node's local origin at its shoulder joint, resting pose
  folded. The game flaps them by rotating the node — no bones, no morphs.
  Wings share the body's material and atlas (their own non-overlapping
  islands).
- **No rig or morph targets required.** Disposition (sad → happy) is done
  in-game with procedural motion and swappable eye/mouth decals. Models
  should have **subtle or no baked eyes** so the decal expressions read.

## 4. Material & texture

| Rule | Level |
|---|---|
| Exactly **one material** shared by `body` (+ wings) | FAIL |
| Base color texture ≤ **1024×1024** (hero), 512 fine for props | FAIL if larger |
| Texture embedded in the GLB (no external URIs) | FAIL |
| PNG preferred (JPEG artifacts show on the clean reveal) | WARN |
| Normal / metallic-roughness / occlusion / emissive maps | WARN (stripped at load) |
| Square, power-of-two texture | WARN |

The game composites the oil layer procedurally in the shader — do **not**
author an oily/dirty texture. Deliver the model clean.

## 5. UVs — hard requirements (the paint mask depends on these)

| Rule | Level |
|---|---|
| Single UV set (`TEXCOORD_0`), all islands inside [0,1] | FAIL |
| **Non-overlapping**: ≤ 2% of covered texels claimed by distant surface points | FAIL |
| **No mirrored/shared/stacked UVs** — each face gets its own island (mirroring makes cleaning one wing clean the other). Caught two ways: distant claimants (overlap gate) and multiply-claimed texels > 35% (stacked gate; > 5% warns) | FAIL |
| Atlas coverage ≥ **50%** of the texture area | FAIL |
| Texel density spread ≤ **4×** (weighted p95/p05 across triangles) | FAIL |
| No zero-area UV triangles; no NaN/Infinity UVs or positions; indices in range | FAIL |
| Zero-area **3D** triangles (their UV texels are unpaintable and get excluded from completion) | WARN |
| Island padding ≥ 4 px at 1024 | best practice (erosion + shader dilation absorb small violations) |
| Flipped-winding UV islands | WARN (fine if unique) |

## 6. Scale, origin, orientation

- Real-world **meters** (validator gates dims when a target is known; sizes
  outside 5 cm–10 m only warn).
- **+Y up**, subject **faces +Z** — *manual visual check*: the validator cannot
  detect orientation. Confirm at the `?debug=paint` load that the subject
  stands upright and faces the camera.
- Origin at **bottom-center** (the contact point with table/water):
  bbox `min.y ≈ 0` (FAIL beyond max(2 cm, 5% of height)), bbox X/Z center on
  the origin (FAIL beyond 10% of the largest dimension).
- Model bbox within **±20%** of the manifest `targetDims` (FAIL).

V1 target dims (W × H × D, meters):

| Subject | targetDims |
|---|---|
| seagull | 0.30 × 0.35 × 0.40 |
| otter | 0.35 × 0.30 × 0.75 |
| buoy | 0.70 × 1.40 × 0.70 |

## 7. Repo layout & naming

```
assets/models/subjects/<id>/   <id>.glb   concept.png   notes.md   [<id>-rigged.glb]
assets/models/staging/<set>/   table.glb  bucket.glb ...
```
Files kebab-case. `notes.md` records generation source, prompt, and any
validation fix-ups applied.

## 8. Validation workflow

```bash
node tools/validate-glb.mjs path/to/model.glb --archetype bird          # human report
node tools/validate-glb.mjs path/to/model.glb --archetype bird --json  # for generation sessions
node tools/validate-glb.mjs path/to/model.glb --subject seagull        # archetype+dims from manifest
npm run validate:assets                                                # scan everything under assets/models/
```

Non-zero exit = rejected (`--subject` with an unresolvable manifest entry also
rejects — pass `--archetype`/`--dims` explicitly in that case). Iterate at
most 3 times per failure class, then flag for human review in `notes.md`.
After the validator passes, two manual acceptance steps in-game with
`?debug=paint`:
1. Flood-sweep (hold F) to confirm 100% cleanliness is reachable.
2. Visually confirm the subject stands upright (+Y) and faces the camera
   (+Z) — the validator cannot detect orientation.

## 9. Generation recipes

**Shared step 0 — concept image** (threejs-image-generator): front-¾ view,
neutral symmetric standing pose, simple dot eyes, flat pastel background, no
ground shadow. Style: "cute rounded low-poly, soft matte colors,
Kirby/Animal-Crossing warmth." Save as `concept.png` beside the model.

**Recipe A — Tripo (threejs-3d-generator skill)**
1. Image-to-3D from `concept.png` (or text-to-3D); stylized/low-poly at the
   archetype budget; generate texture; skip rigging (or save it as
   `-rigged.glb`, never blocking).
2. `node tools/normalize-glb.mjs <file> --height <meters> [--yaw <deg>]` —
   fixes the naming contract, origin, scale, texture size/format, and strips
   extra PBR maps in one pass (this is expected for every Tripo output).
   `node tools/find-eyes.mjs <file>` detects the model's facing and prints the
   `--yaw` fix plus manifest-ready eye placements.
3. **`node tools/bake-reachability.mjs <file>` — MANDATORY.** Marks triangles
   the spray can never hit (occluded under folded limbs, cavity interiors,
   facing the table) and emits `<id>.reach.json`; wire it into the manifest's
   `reachability` entry. Skipping this ships an UNCOMPLETABLE level whenever
   the model has any self-occlusion. Completability must then be proven by a
   real spray sweep (rotate + grid-aim until the win fires), not by flood
   fills — debug fills paint unreachable texels and hide the failure.
4. Validate. Common failures → fixes:
   - multiple materials → Tripo retexture/bake pass, or Blender MCP merge + rebake
   - UV overlap / mirroring → Blender MCP: Smart UV Project (island margin
     0.02), then bake the old-UV diffuse onto the new UVs
   - wrong scale/origin → already handled by normalize-glb
5. Bird only: `node tools/find-wings.mjs <file>` — finds the wing feather
   triangles by texture color and emits `<id>.wings.json`; the loader splits
   them into flappable shoulder-pivot sub-meshes (no Blender needed).
6. Re-export, re-validate, in-game flood sweep + real-spray completability run.

**Recipe B — Blender MCP**
1. Blockout from primitives per concept → join → voxel remesh (0.015–0.02 m)
   → decimate to budget → shade smooth.
2. Smart UV Project (margin 0.02) → single material → bake base color to a
   1024 PNG.
3. Bird: model wings as separate objects from the start.
4. **Export settings (use exactly):** format glTF Binary (.glb); +Y up; Apply
   Modifiers ON; include UVs + Normals only; Materials: export, images PNG;
   Animation OFF; Skinning OFF; Shape Keys OFF; Cameras/Lights OFF;
   Compression OFF.
5. Validate → flood sweep.
