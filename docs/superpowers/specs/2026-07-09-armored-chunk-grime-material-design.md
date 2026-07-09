# Armored Chunk Grime Material — Design

Date: 2026-07-09

## Summary

Replace the current armored dirt chunk look (flat color tint + a cracking wireframe "shell" overlay) with a real PBR material sourced from Polyhaven: a mud-crust grime layer over a rusty-metal clean layer, blended by a shader `wear` uniform that eases toward "clean" as hits land. The result: armored chunks read as actual mud-caked scrap metal that visibly gets scrubbed clean over 2-3 hits, instead of a colored shape with a wireframe crack effect.

Textures are organized behind a small theme registry (`GRIME_THEMES`) so a future map/level can register a different grime/clean texture pair without touching the wear-blend logic. Only one theme (`scrapyard`) is wired up now — no map-switching system exists yet or is being built here.

## Goals

- Armored dirt chunks (`isArmored` in `dirtSystem.js`) get a photoreal grime material instead of a flat color + wireframe shell.
- Hits progressively "wash" the grime away, revealing a clean material underneath, blended smoothly rather than popping between states.
- The grime/clean texture pair is swappable per future map without refactoring the wear-blend code.

## Non-goals

- No map/level-switching system. This only creates the seam (a theme registry with one entry) so that future work doesn't need to touch the wear-blend logic.
- No localized wash mask (spray-position-accurate clearing per chunk, like the surface's clean-mask system). Wear blends uniformly across the whole chunk. Rejected because a per-chunk render target/mask texture is real GPU/CPU cost multiplied by however many armored chunks are on screen (can be 10-20+ concurrently at higher waves) for what is a background-tier decorative object. Requiring multiple real hits already delivers "wash for a while."
- No changes to gold, cluster, or normal dirt materials.
- No changes to `hitsRequired` counts, spawn odds, spin/knockback feedback, or scoring.

## Texture sourcing

Source: Polyhaven (CC0), via `api.polyhaven.com`, same license/provenance as the project's existing `assets/textures/*` set.

- **Grime layer**: `mud_cracked_dry_03` — diffuse + normal (nor_gl) + roughness, **1K** resolution.
- **Clean layer**: `rusty_metal_02` — diffuse + normal (nor_gl) + roughness, **1K** resolution (fetched fresh at 1K rather than reusing the existing 4K copy already in `assets/textures/`, so both blended layers match resolution/weight).

Rationale for 1K over the project's usual 4K: armored chunks are small (0.3–1.8 world units) and short-lived (destroyed within a few hits), so 4K is wasted texture memory/bandwidth relative to the ground-plane textures where 4K is visually justified.

New files land under `assets/textures/grime/`:
```
assets/textures/grime/mud_cracked_dry_03_diff_1k.jpg
assets/textures/grime/mud_cracked_dry_03_nor_gl_1k.jpg
assets/textures/grime/mud_cracked_dry_03_rough_1k.jpg
assets/textures/grime/rusty_metal_02_diff_1k.jpg
assets/textures/grime/rusty_metal_02_nor_gl_1k.jpg
assets/textures/grime/rusty_metal_02_rough_1k.jpg
```

## Architecture

### 1. Theme registry — `src/materials.js` (new file)

```js
export const GRIME_THEMES = {
  scrapyard: {
    grime: { diff: mudDiffUrl, nor: mudNorUrl, rough: mudRoughUrl },
    clean: { diff: rustDiffUrl, nor: rustNorUrl, rough: rustRoughUrl },
  },
  // future map themes add entries here
};

export function getActiveGrimeTheme() {
  return GRIME_THEMES.scrapyard; // hardcoded seam — no map-switcher exists yet
}
```

Textures for each theme are loaded once at module scope (mirroring the existing `_loadTex` pattern in `dirtSystem.js`/`surface.js`) and shared across every armored mesh instance via one shared material — not one material per chunk. This keeps GPU memory bounded regardless of how many armored chunks spawn in a wave.

### 2. Wear-reveal shader

Built as a **`MeshStandardMaterial` extended via `onBeforeCompile`**, not a from-scratch `ShaderMaterial`. This keeps the existing PBR lighting, shadow, fog, and tone-mapping integration that the rest of the scene relies on — writing a bespoke lit shader would mean reimplementing Three's PBR lighting model and would risk looking inconsistent with every other lit object in the scene. `onBeforeCompile` lets us inject a second (clean) texture set and a `wear` uniform into the standard shader's existing map/normalMap/roughnessMap sampling, blending grime → clean by `wear`.

- Base material: `MeshStandardMaterial` with the grime layer's diff/nor/rough as its normal `map`/`normalMap`/`roughnessMap`.
- Injected via `onBeforeCompile`: `cleanDiff/cleanNor/cleanRough` sampler uniforms + a `wear` (0..1) float uniform. Fragment shader chunk patches mix grime → clean samples by `wear` before the existing PBR lighting chunks consume them, so lighting/shadows/fog continue to work unmodified.
- The existing hit-flash mechanism (`mesh.material.emissiveIntensity = 3.0`, restored via `setTimeout`) keeps working unchanged since `emissiveIntensity` is a standard `MeshStandardMaterial` property untouched by the injected shader chunk.
- `wear` target is set in `dirtSystem.js`'s `hit()`: `wear = 1 - hpLeft / maxHp`. The material tweens its current wear value toward the target over ~150ms (eased) each hit, rather than snapping, so a hit visibly "scrubs" a layer rather than popping between states.

This **replaces** the current `shell` wireframe mesh entirely (`mesh.userData.shell`, the `MeshStandardMaterial({ wireframe: true, ... })` cracking overlay in `_spawnOne`). The material blend is now the damage tell.

Unchanged: the angular spin impulse (`angularVel`) and the knockback wiggle — neither is material-specific and both continue to work against the new material the same way they did before (position/rotation are plain mesh properties, untouched by the shader change).

### 3. Integration point — `dirtSystem.js`

- `_makeMaterial`'s armored branch (`isArmored` in `_spawnOne`) builds the wear-shader material from `getActiveGrimeTheme()` instead of the current `MeshStandardMaterial` + separate wireframe shell mesh. The `shell` child mesh and its userData entry are removed.
- `hit()`'s armored damage branch sets the new wear target instead of touching `shell.material.opacity`/`shell.scale`.
- Everything else in `dirtSystem.js` (hit counts, spawn odds, non-armored dirt types, chunk streaming/culling) is untouched.

## Data flow

1. Wave spawns an armored chunk → `_makeMaterial` requests `getActiveGrimeTheme()` → builds/reuses the shared wear-shader material for that theme, `wear = 0`.
2. Player hits it → `dirtSystem.hit()` decrements `hpLeft`, computes new `wear` target, mesh tweens toward it over ~150ms while also doing its existing flash/spin/knockback feedback.
3. Final hit → chunk destroyed via the existing `effects.blast()` path, unchanged.

## Testing / verification

- Manual playtest: spawn a wave with armored chunks present (waves ramp armor chance up to 25%), verify the grime→clean transition is visible and reads correctly across 2-hit and 3-hit (large) armored pieces.
- Verify shared-material reuse: confirm via a quick console check (`renderer.info.memory`) that armored chunk count doesn't scale texture memory linearly — i.e., one material/texture set serves all `scrapyard` armored chunks concurrently, not one per chunk.
- Visual check in both bright and Power Jet lighting states (existing bloom/tone-mapping pipeline) to make sure the new material doesn't blow out or read muddy under bloom.
- No automated test coverage exists in this project (`package.json` has no test script); this stays a manual playtest verification per the project's existing conventions.
