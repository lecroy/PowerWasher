# Armored Chunk Grime Material Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the armored dirt chunk's flat-color + wireframe-shell look with a real PBR mud-over-rusty-metal material (from Polyhaven) that visibly wears from grimy to clean as hits land, behind a small theme registry for future map variety.

**Architecture:** A new `src/materials.js` owns a `GRIME_THEMES` registry and a single shared `MeshStandardMaterial` per theme, extended via `onBeforeCompile` to blend a second "clean" texture set on top of the normal map/normalMap/roughnessMap sampling using a `wear` uniform. Because the material is shared across every armored chunk (for bounded GPU/texture memory), each chunk's independent wear/flash state is pushed into the shared uniforms via a per-mesh `onBeforeRender` hook immediately before that chunk's own draw call — the standard Three.js technique for per-instance values on a shared material. `src/dirtSystem.js` is updated to build armored chunks from this new material instead of the old wireframe shell, and to drive wear/flash state from its existing hit-count logic.

**Tech Stack:** Three.js 0.167 (`MeshStandardMaterial.onBeforeCompile`), Vite asset imports (`?url`), Polyhaven CC0 textures fetched via `dl.polyhaven.org`.

**Verification approach:** This project has no test framework configured (`package.json` has no test script) and this is a rendering/visual feature not well suited to unit tests. Each task's steps substitute "run the dev server and check the browser console / visually confirm X" for the usual write-test/run-test cadence. The final task is a manual playtest checklist covering the trickiest correctness property: that chunks sharing one material still wear independently.

---

### Task 1: Download the Polyhaven textures

**Files:**
- Create: `assets/textures/grime/mud_cracked_dry_03_diff_1k.jpg`
- Create: `assets/textures/grime/mud_cracked_dry_03_nor_gl_1k.jpg`
- Create: `assets/textures/grime/mud_cracked_dry_03_rough_1k.jpg`
- Create: `assets/textures/grime/rusty_metal_02_diff_1k.jpg`
- Create: `assets/textures/grime/rusty_metal_02_nor_gl_1k.jpg`
- Create: `assets/textures/grime/rusty_metal_02_rough_1k.jpg`

- [ ] **Step 1: Create the directory and download all six files**

```bash
mkdir -p assets/textures/grime
curl -sL -o assets/textures/grime/mud_cracked_dry_03_diff_1k.jpg   "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mud_cracked_dry_03/mud_cracked_dry_03_diff_1k.jpg"
curl -sL -o assets/textures/grime/mud_cracked_dry_03_nor_gl_1k.jpg "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mud_cracked_dry_03/mud_cracked_dry_03_nor_gl_1k.jpg"
curl -sL -o assets/textures/grime/mud_cracked_dry_03_rough_1k.jpg  "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mud_cracked_dry_03/mud_cracked_dry_03_rough_1k.jpg"
curl -sL -o assets/textures/grime/rusty_metal_02_diff_1k.jpg       "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rusty_metal_02/rusty_metal_02_diff_1k.jpg"
curl -sL -o assets/textures/grime/rusty_metal_02_nor_gl_1k.jpg     "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rusty_metal_02/rusty_metal_02_nor_gl_1k.jpg"
curl -sL -o assets/textures/grime/rusty_metal_02_rough_1k.jpg      "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rusty_metal_02/rusty_metal_02_rough_1k.jpg"
```

- [ ] **Step 2: Verify all six files downloaded and are real JPEGs (not error pages)**

```bash
file assets/textures/grime/*.jpg
```

Expected: all six lines report `JPEG image data`, none report `HTML` or `ASCII text` (which would indicate a failed download returned an error page). Each file should be at least 50KB — Polyhaven 1K JPEGs of this kind are typically 100KB-800KB.

```bash
ls -la assets/textures/grime/
```

Expected: six files, all non-trivial size (reject anything under ~10KB as a likely failed/truncated download).

- [ ] **Step 3: Commit**

```bash
git add assets/textures/grime/
git commit -m "Add Polyhaven mud/rusty-metal textures for armored dirt chunks"
```

---

### Task 2: Build the grime theme registry and shared wear-blend material

**Files:**
- Create: `src/materials.js`

- [ ] **Step 1: Write `src/materials.js`**

```js
import * as THREE from 'three';

import mudDiffUrl   from '../assets/textures/grime/mud_cracked_dry_03_diff_1k.jpg?url';
import mudNorUrl     from '../assets/textures/grime/mud_cracked_dry_03_nor_gl_1k.jpg?url';
import mudRoughUrl   from '../assets/textures/grime/mud_cracked_dry_03_rough_1k.jpg?url';
import rustDiffUrl   from '../assets/textures/grime/rusty_metal_02_diff_1k.jpg?url';
import rustNorUrl    from '../assets/textures/grime/rusty_metal_02_nor_gl_1k.jpg?url';
import rustRoughUrl  from '../assets/textures/grime/rusty_metal_02_rough_1k.jpg?url';

const _tLoader = new THREE.TextureLoader();
function _loadTex(url) {
  const t = _tLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Grime themes: each entry pairs a "grime" texture set (shown at wear=0)
// with a "clean" texture set (fully revealed at wear=1). Only one theme is
// active at a time (see getActiveGrimeTheme) — the registry exists so a
// future map/level can add an entry without touching the wear-blend shader
// in getArmoredMaterial() below.
export const GRIME_THEMES = {
  scrapyard: {
    grime: { diff: _loadTex(mudDiffUrl),  nor: _loadTex(mudNorUrl),  rough: _loadTex(mudRoughUrl) },
    clean: { diff: _loadTex(rustDiffUrl), nor: _loadTex(rustNorUrl), rough: _loadTex(rustRoughUrl) },
  },
};

export function getActiveGrimeTheme() {
  return 'scrapyard'; // hardcoded seam — no map-switcher exists yet
}

// One shared material per theme, cached, so texture/shader memory doesn't
// scale with the number of armored chunks on screen. IMPORTANT: this
// material's `wear` uniform and `emissiveIntensity` are shared state — do
// NOT set them directly per-chunk. Use attachWearUpdater() instead, which
// rewrites them immediately before each chunk's own draw call.
const _materialCache = new Map();

export function getArmoredMaterial(themeKey = getActiveGrimeTheme()) {
  if (_materialCache.has(themeKey)) return _materialCache.get(themeKey);

  const theme = GRIME_THEMES[themeKey];
  const material = new THREE.MeshStandardMaterial({
    map: theme.grime.diff,
    normalMap: theme.grime.nor,
    roughnessMap: theme.grime.rough,
    metalness: 0.15,
    roughness: 1.0,
    emissive: 0xffffff,
    emissiveIntensity: 0,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCleanDiff  = { value: theme.clean.diff };
    shader.uniforms.uCleanNor   = { value: theme.clean.nor };
    shader.uniforms.uCleanRough = { value: theme.clean.rough };
    shader.uniforms.uWear       = { value: 0 };
    material.userData.shader = shader; // stashed so attachWearUpdater() can reach it later

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCleanDiff;
        uniform sampler2D uCleanNor;
        uniform sampler2D uCleanRough;
        uniform float uWear;`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D( map, vMapUv );
          vec4 cleanDiffuseColor = texture2D( uCleanDiff, vMapUv );
          sampledDiffuseColor = mix( sampledDiffuseColor, cleanDiffuseColor, uWear );
          diffuseColor *= sampledDiffuseColor;
        #endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );
          vec4 cleanTexelRoughness = texture2D( uCleanRough, vRoughnessMapUv );
          texelRoughness = mix( texelRoughness, cleanTexelRoughness, uWear );
          roughnessFactor *= texelRoughness.g;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_OBJECTSPACE
          normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          #ifdef FLIP_SIDED
            normal = - normal;
          #endif
          #ifdef DOUBLE_SIDED
            normal = normal * faceDirection;
          #endif
          normal = normalize( normalMatrix * normal );
        #elif defined( USE_NORMALMAP_TANGENTSPACE )
          vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          vec3 cleanMapN = texture2D( uCleanNor, vNormalMapUv ).xyz * 2.0 - 1.0;
          mapN = normalize( mix( mapN, cleanMapN, uWear ) );
          mapN.xy *= normalScale;
          normal = normalize( tbn * mapN );
        #elif defined( USE_BUMPMAP )
          normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
        #endif`
      );
  };

  _materialCache.set(themeKey, material);
  return material;
}

// Wires a mesh's per-instance wear/flash state into the (shared) armored
// material. Call this once per armored mesh, right after creating it.
// The shared material has ONE uWear/emissiveIntensity value at any instant —
// this hook rewrites that value immediately before THIS mesh's draw call, so
// each chunk still wears/flashes independently despite sharing GPU resources
// with every other armored chunk. Relies on mesh.userData.wear and
// mesh.userData.emissiveFlash, which dirtSystem.js's hit()/update() maintain.
export function attachWearUpdater(mesh, material) {
  mesh.onBeforeRender = () => {
    const shader = material.userData.shader;
    if (shader) shader.uniforms.uWear.value = mesh.userData.wear || 0;
    material.emissiveIntensity = mesh.userData.emissiveFlash || 0;
  };
}
```

- [ ] **Step 2: Verify the module loads without errors**

```bash
npm run dev
```

Open the printed local URL in a browser. Expected: the game loads and plays exactly as before (this step doesn't wire the new material into `dirtSystem.js` yet, so there should be zero visible change). Check the browser console — expected: no errors mentioning `materials.js` or failed asset imports (a 404 on one of the six textures would show as a network error in the console and/or dev server terminal output).

Stop the dev server (Ctrl+C) once confirmed.

- [ ] **Step 3: Commit**

```bash
git add src/materials.js
git commit -m "Add grime theme registry and shared wear-blend armored material"
```

---

### Task 3: Wire armored chunks to the new material, remove the wireframe shell

**Files:**
- Modify: `src/dirtSystem.js`

- [ ] **Step 1: Replace the texture imports/loader block**

In `src/dirtSystem.js`, find:

```js
import * as THREE from 'three';
import plasterUrl from '../assets/textures/rough_plaster_brick_04_diff_4k.jpg?url';
import rustyUrl   from '../assets/textures/rusty_metal_02_diff_4k.jpg?url';

const _tLoader = new THREE.TextureLoader();
function _loadTex(url) {
  const t = _tLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
const plasterTex = _loadTex(plasterUrl);
const rustyTex   = _loadTex(rustyUrl);
```

Replace with:

```js
import * as THREE from 'three';
import plasterUrl from '../assets/textures/rough_plaster_brick_04_diff_4k.jpg?url';
import { getArmoredMaterial, attachWearUpdater } from './materials.js';

const _tLoader = new THREE.TextureLoader();
function _loadTex(url) {
  const t = _tLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
const plasterTex = _loadTex(plasterUrl);
```

(`rustyTex`/`rustyUrl` are removed — armored pieces no longer use `_makeMaterial`+`rustyTex`, they use `getArmoredMaterial()` instead. Nothing else in this file references `rustyTex`.)

- [ ] **Step 2: Replace the mesh-creation line in `_spawnOne`**

Find:

```js
    // Texture: armored → rusty metal, gold → none (shiny clean), others → plaster
    const texMap = isArmored ? rustyTex : (isGold ? null : plasterTex);

    const mesh = new THREE.Mesh(makeGeometry(size), _makeMaterial(colorHex, emissive, texMap));
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
```

Replace with:

```js
    // Texture: gold → none (shiny clean), others → plaster. Armored pieces
    // skip this — they use the shared wear-blend material below instead.
    const texMap = isGold ? null : plasterTex;

    const mesh = new THREE.Mesh(
      makeGeometry(size),
      isArmored ? getArmoredMaterial() : _makeMaterial(colorHex, emissive, texMap)
    );
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
```

- [ ] **Step 3: Replace the "Armored extras" block**

Find:

```js
    // Armored extras — set AFTER userData so the assignments aren't overwritten
    if (isArmored) {
      const shell = new THREE.Mesh(
        makeGeometry(size * 1.18),
        new THREE.MeshStandardMaterial({ color: 0xaabbcc, wireframe: true, transparent: true, opacity: 0.38 })
      );
      mesh.add(shell);
      mesh.userData.shell     = shell;
      mesh.userData.angularVel = new THREE.Vector3();
      mesh.userData.maxHp     = hitsRequired;
    }
```

Replace with:

```js
    // Armored extras — set AFTER userData so the assignments aren't overwritten
    if (isArmored) {
      mesh.userData.angularVel    = new THREE.Vector3();
      mesh.userData.maxHp         = hitsRequired;
      mesh.userData.wear          = 0; // 0 = full grime, 1 = fully clean
      mesh.userData.wearTarget    = 0;
      mesh.userData.emissiveFlash = 0; // hit-flash intensity, decays after each hit
      attachWearUpdater(mesh, mesh.material);
    }
```

- [ ] **Step 4: Verify armored chunks render with the new material and no console errors**

```bash
npm run dev
```

Open the browser, open the dev console, hold the spray to start a wave. Wait for (or repeatedly restart waves until) an armored piece spawns — armored chance rises with wave number (`armorChance = Math.min(0.25, this._wave * 0.04)`, so wave 1 has a ~4% chance per piece out of ~80-95 pieces, meaning armored pieces should appear almost every wave 1, and reliably by wave 2-3).

Expected:
- No shader compile errors in the console (a mistake in the `onBeforeCompile` string replacement would show as a `THREE.WebGLProgram: Shader Error` or GLSL compile log in the console).
- Armored chunks visibly render as a muddy/dirt-textured shape (not a flat blue-gray color, and no wireframe shell overlay).
- Spraying an armored chunk still knocks it back, spins it, and eventually destroys it after 2-3 hits (wear-blend visual isn't wired to hit() yet — that's Task 4 — so at this point the chunk will look static/muddy until destroyed, which is expected).

Stop the dev server once confirmed.

- [ ] **Step 5: Commit**

```bash
git add src/dirtSystem.js
git commit -m "Replace armored chunk wireframe shell with grime material"
```

---

### Task 4: Drive wear and hit-flash from hit()/update()

**Files:**
- Modify: `src/dirtSystem.js`

- [ ] **Step 1: Update the damaged-hit branch in `hit()`**

Find:

```js
    const hpLeft = hp - 1;
    this._hitPoints.set(mesh, hpLeft);

    // Flash white then restore to this piece's own emissive level
    const baseEmissive = mesh.userData.baseEmissive ?? 0.18;
    mesh.material.emissiveIntensity = 3.0;
    setTimeout(() => {
      if (mesh.material) mesh.material.emissiveIntensity = baseEmissive;
    }, 80);

    // Angular spin impulse — armored pieces visibly roll more with each hit
    if (mesh.userData.angularVel) {
      mesh.userData.angularVel.x += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.y += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.z += (Math.random() - 0.5) *  8.0;
    }

    // Shell cracks: fade opacity and expand scale toward the final hit
    if (mesh.userData.shell && mesh.userData.maxHp) {
      const frac = hpLeft / mesh.userData.maxHp; // 1.0 → 0.0 as hits accumulate
      const shell = mesh.userData.shell;
      shell.material.opacity = 0.12 + frac * 0.26;        // 0.38 → 0.12
      shell.scale.setScalar(1.0 + (1.0 - frac) * 0.18);  // swells slightly as it breaks
    }

    // Small knockback so it visibly reacts to the impact
    const wiggle = mesh.userData.normal.clone()
      .multiplyScalar(0.18)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.15, 0.08, 0));
    mesh.position.add(wiggle);
    setTimeout(() => { if (mesh.position) mesh.position.sub(wiggle); }, 55);

    return { type: 'damaged', hpLeft };
```

Replace with:

```js
    const hpLeft = hp - 1;
    this._hitPoints.set(mesh, hpLeft);

    if (mesh.userData.isArmored) {
      // Step the wear target toward "clean"; update() tweens mesh.userData.wear
      // toward this over ~150ms. This is per-mesh state, not the material's —
      // the armored material is shared across every armored chunk (see
      // materials.js) so per-chunk state must live on the mesh, not the material.
      mesh.userData.wearTarget = 1 - hpLeft / mesh.userData.maxHp;
      mesh.userData.emissiveFlash = 3.0;
      setTimeout(() => { if (mesh.userData) mesh.userData.emissiveFlash = 0; }, 80);
    } else {
      // Flash white then restore to this piece's own emissive level
      const baseEmissive = mesh.userData.baseEmissive ?? 0.18;
      mesh.material.emissiveIntensity = 3.0;
      setTimeout(() => {
        if (mesh.material) mesh.material.emissiveIntensity = baseEmissive;
      }, 80);
    }

    // Angular spin impulse — armored pieces visibly roll more with each hit
    if (mesh.userData.angularVel) {
      mesh.userData.angularVel.x += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.y += (Math.random() - 0.5) * 14.0;
      mesh.userData.angularVel.z += (Math.random() - 0.5) *  8.0;
    }

    // Small knockback so it visibly reacts to the impact
    const wiggle = mesh.userData.normal.clone()
      .multiplyScalar(0.18)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.15, 0.08, 0));
    mesh.position.add(wiggle);
    setTimeout(() => { if (mesh.position) mesh.position.sub(wiggle); }, 55);

    return { type: 'damaged', hpLeft };
```

- [ ] **Step 2: Update `update(delta)` to tween wear**

Find:

```js
  update(delta) {
    for (const m of this._objects) {
      const v = m.userData.angularVel;
      if (!v || v.lengthSq() < 0.0002) continue;
      m.rotation.x += v.x * delta;
      m.rotation.y += v.y * delta;
      m.rotation.z += v.z * delta;
      // Slower decay — spin lingers ~1s so hits visibly stack
      const decay = Math.exp(-2.5 * delta);
      v.multiplyScalar(decay);
    }
  }
```

Replace with:

```js
  update(delta) {
    for (const m of this._objects) {
      const v = m.userData.angularVel;
      if (v && v.lengthSq() >= 0.0002) {
        m.rotation.x += v.x * delta;
        m.rotation.y += v.y * delta;
        m.rotation.z += v.z * delta;
        // Slower decay — spin lingers ~1s so hits visibly stack
        const decay = Math.exp(-2.5 * delta);
        v.multiplyScalar(decay);
      }

      // Wear tween must NOT be gated behind the angularVel early-exit above —
      // spin decays to ~0 within a second of the last hit, but wear should
      // keep easing toward its target independently of that.
      if (m.userData.isArmored) {
        m.userData.wear += (m.userData.wearTarget - m.userData.wear) * Math.min(1, delta * 8);
      }
    }
  }
```

(Note: this restructures the original `if (!v || ...) continue;` early-exit into an `if` block. This is required, not stylistic — with the original `continue`, an armored chunk whose spin has already decayed to near-zero (which happens within ~1s of its last hit, per the existing decay comment) would skip the rest of the loop body entirely, silently breaking wear tweening for any chunk that isn't actively spinning.)

- [ ] **Step 3: Verify wear-blend renders correctly and independently per chunk**

```bash
npm run dev
```

Open the browser, open the dev console. Start a wave, find two armored chunks visible on screen at the same time (restart waves if needed until two are visible simultaneously — armor chance is per-piece so this should happen often by wave 2-3).

Expected, in order:
1. Spray one armored chunk once (a 2-hit piece) or twice (a 3-hit piece) without destroying it. Confirm it visibly transitions from muddy to a partly-clean rusty-metal look over roughly 150ms per hit (not an instant snap).
2. **Critical check:** confirm the *other*, un-hit armored chunk on screen stays fully muddy while the first one is partway clean. This is the check that the shared-material-with-per-instance-uniform mechanism (`attachWearUpdater`) is actually working — if both chunks change together, the wear state is leaking across instances and the `onBeforeRender` hook isn't taking effect.
3. Confirm the white hit-flash still plays on the chunk you hit and does *not* flash the other un-hit armored chunk.
4. Destroy the armored chunk with a final hit — confirm it blasts apart normally (this path is unchanged, `effects.blast()` still runs the same as before).
5. Open the browser's Network tab and confirm only 6 grime/clean texture files were ever fetched (not one set per armored chunk), even after many armored chunks have spawned and been destroyed across multiple waves — this confirms the material/texture sharing is actually working rather than accidentally cloning per chunk.

Stop the dev server once confirmed.

- [ ] **Step 4: Commit**

```bash
git add src/dirtSystem.js
git commit -m "Drive armored chunk wear and hit-flash from per-hit state"
```

---

### Task 5: Remove the now-orphaned 4K rusty metal asset

**Files:**
- Delete: `assets/textures/rusty_metal_02_diff_4k.jpg`

- [ ] **Step 1: Confirm nothing still references it**

```bash
grep -rn "rusty_metal_02_diff_4k" src/
```

Expected: no output (Task 3 already removed the only import of this file, in `dirtSystem.js`).

- [ ] **Step 2: Delete the file**

```bash
git rm assets/textures/rusty_metal_02_diff_4k.jpg
```

(Leave `rusty_metal_02_disp_4k.png`, `rusty_metal_02_nor_gl_4k.exr`, and `rusty_metal_02_rough_4k.jpg` alone — those were already unused before this change, unrelated to this task's scope.)

- [ ] **Step 3: Commit**

```bash
git commit -m "Remove 4K rusty metal texture orphaned by the new grime material"
```

---

### Task 6: Full playtest verification

**Files:** none (verification only)

- [ ] **Step 1: Run a full playtest session**

```bash
npm run dev
```

Open the browser. Play through at least 3 full waves, spraying normally (not specifically hunting armored pieces), covering:

- Normal, gold, and cluster dirt pieces still look and behave exactly as before (unaffected by this change).
- Armored pieces consistently show the mud-to-rust wear transition across multiple encounters, including pieces requiring 2 hits (small/medium) and 3 hits (large).
- No visible seams, flickering, or wrong-looking geometry on the armored material (check from a few different angles/distances as the surface pans).
- No new console errors or warnings throughout the session.
- Frame rate/feel is unaffected — spam-spraying a screen full of armored chunks across a couple of waves should feel the same as before (this validates the shared-material approach is actually delivering the intended GPU/memory benefit rather than accidentally cloning per chunk).

- [ ] **Step 2: Fix any issues found, otherwise proceed**

If Step 1 surfaces a bug, fix it in the relevant file (`src/materials.js` or `src/dirtSystem.js`), re-verify, and commit the fix with a message describing what was wrong. If no issues are found, no commit is needed for this task.
