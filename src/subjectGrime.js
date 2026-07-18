// Per-subject oil mask: CPU-painted single-channel texture addressed by mesh
// UVs. The successor to surface.js's planar mask — the stamp falloff, dwell
// scaling, and completion sampling carry over; only the addressing changed
// (raycast UV + per-triangle texel density instead of world-XY on a plane).
import * as THREE from 'three';

// Same visual threshold as the shader's smoothstep(0.28, 0.52): a texel
// counts as clean when the blend has fully committed to the clean side.
const CLEAN_BYTE = Math.ceil(0.52 * 255);

// Dwell tuning transplanted from surface.js: stampFraction of full clean per
// NOMINAL_PASS_TIME seconds at the brush center; Power Jet clears near-instantly.
const NOMINAL_PASS_TIME = 0.06; // playtest-tuned: a touch strips grime fast, dwell finishes it
const POWER_JET_RATE = 255 / 0.02;

// Completion resampling: every 4th eroded texel, recomputed at most this often.
const SAMPLE_STRIDE = 4;
const STATUS_INTERVAL = 0.15;

const BRUSH_MIN_TEXELS = 2;
const BRUSH_MAX_TEXELS = 48;

// Zones need at least this many samples to participate in the per-zone
// completion minimum.
const MIN_ZONE_SAMPLES = 8;

export class SubjectGrime {
  constructor(size) {
    this.size = size;
    this.maskData = new Uint8Array(size * size); // 0 = oily, 255 = clean
    this.maskTexture = new THREE.DataTexture(
      this.maskData, size, size,
      THREE.RedFormat, THREE.UnsignedByteType,
    );
    this.maskTexture.magFilter = THREE.LinearFilter;
    this.maskTexture.minFilter = THREE.LinearFilter;
    this.maskTexture.generateMipmaps = false;
    this.maskTexture.needsUpdate = true;

    this._bake = null;
    this._sampleIndices = new Uint32Array(0);
    this._sampleZones = new Uint8Array(0);
    this._zoneSampleTotals = new Uint32Array(0);
    this._scoredZoneIds = [];

    this._brushWorldRadius = 0.3;
    this._stampRate = 0.18 * 255 / NOMINAL_PASS_TIME;

    this._statusDirty = true;
    this._statusClock = 0;
    this._statusCache = { global: 0, minSector: 0 };
  }

  setCoverage(bake) {
    this._bake = bake;
    const indices = [];
    const zones = [];
    const zoneTotals = new Uint32Array(bake.zones.length + 1);
    for (let i = 0; i < bake.eroded.length; i += SAMPLE_STRIDE) {
      if (!bake.eroded[i]) continue;
      indices.push(i);
      const zone = bake.zoneMap[i];
      zones.push(zone);
      zoneTotals[zone]++;
    }
    this._sampleIndices = Uint32Array.from(indices);
    this._sampleZones = Uint8Array.from(zones);
    this._zoneSampleTotals = zoneTotals;
    this._scoredZoneIds = bake.scoredZoneIds.filter(
      (z) => zoneTotals[z] >= MIN_ZONE_SAMPLES,
    );
    this._statusDirty = true;
  }

  // composed: composeTierShape() result; same contract as surface.setStampParams.
  setStampParams(composed, powerJetActive, grimeResistance = 1) {
    this._brushWorldRadius = brushWorldRadius(composed);
    const resistance = Math.max(1, grimeResistance);
    this._stampRate = powerJetActive
      ? POWER_JET_RATE / Math.sqrt(resistance)
      : (composed.stampFraction * 255 / NOMINAL_PASS_TIME) / resistance;
  }

  get brushRadius() {
    return this._brushWorldRadius;
  }

  // uv: THREE.Vector2 from the raycast intersection; faceIndex for texel-density
  // compensation; delta: frame time (dwell scaling).
  stampUV(uv, faceIndex, delta) {
    if (!this._bake) return;
    const size = this.size;
    const elapsed = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    if (elapsed === 0) return;

    const density = this._bake.triDensity[faceIndex] || this._bake.meanDensity;
    const radius = THREE.MathUtils.clamp(
      this._brushWorldRadius * density,
      BRUSH_MIN_TEXELS,
      BRUSH_MAX_TEXELS,
    );
    const cx = uv.x * size;
    const cy = uv.y * size;
    const reach = Math.ceil(radius);
    const paintable = this._bake.paintable;
    const maskData = this.maskData;
    const rate = this._stampRate;
    let painted = false;

    for (let dy = -reach; dy <= reach; dy++) {
      const py = Math.round(cy + dy);
      if (py < 0 || py >= size) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const px = Math.round(cx + dx);
        if (px < 0 || px >= size) continue;
        const ndSq = (dx * dx + dy * dy) / (radius * radius);
        if (ndSq > 1) continue;
        const idx = py * size + px;
        if (!paintable[idx]) continue;
        const added = Math.round((1 - ndSq) * rate * elapsed);
        if (added <= 0) continue;
        const next = maskData[idx] + added;
        maskData[idx] = next > 255 ? 255 : next;
        painted = true;
      }
    }
    if (painted) {
      this.maskTexture.needsUpdate = true;
      this._statusDirty = true;
    }
  }

  // Same return shape as surface.cleanStatus(): {global, minSector}, where the
  // "sector" minimum is now the worst body zone — the win machine in main.js
  // consumes it unchanged.
  cleanStatus(delta = 0) {
    this._statusClock += Number.isFinite(delta) ? delta : 0;
    if (this._statusDirty && this._statusClock >= STATUS_INTERVAL) {
      this._refreshStatus();
      this._statusClock = 0;
      this._statusDirty = false;
    }
    return this._statusCache;
  }

  _refreshStatus() {
    const zoneClean = new Uint32Array(this._zoneSampleTotals.length);
    let cleanCount = 0;
    for (let i = 0; i < this._sampleIndices.length; i++) {
      if (this.maskData[this._sampleIndices[i]] < CLEAN_BYTE) continue;
      cleanCount++;
      zoneClean[this._sampleZones[i]]++;
    }
    const total = this._sampleIndices.length || 1;
    let minSector = 1;
    for (const zone of this._scoredZoneIds) {
      minSector = Math.min(minSector, zoneClean[zone] / this._zoneSampleTotals[zone]);
    }
    this._statusCache = {
      global: cleanCount / total,
      minSector: this._scoredZoneIds.length > 0 ? minSector : cleanCount / total,
    };
  }

  complete() {
    this.maskData.fill(255);
    this.maskTexture.needsUpdate = true;
    this._refreshStatus();
    this._statusDirty = false;
  }

  resetMask() {
    this.maskData.fill(0);
    this.maskTexture.needsUpdate = true;
    this._refreshStatus();
    this._statusDirty = false;
  }

  // Dev/test hook (?debug=paint flood sweep and __POWERWASHER_TEST_INPUT__):
  // marks the first `fraction` of covered texels fully clean.
  debugFill(fraction = 1) {
    if (!this._bake) return;
    const target = Math.floor(this._bake.coveredCount * fraction);
    let filled = 0;
    for (let i = 0; i < this.maskData.length && filled < target; i++) {
      if (!this._bake.covered[i]) continue;
      this.maskData[i] = 255;
      filled++;
    }
    this.maskTexture.needsUpdate = true;
    this._refreshStatus();
    this._statusDirty = false;
  }

  dispose() {
    this.maskTexture.dispose();
  }
}

// One shared definition of how a nozzle loadout maps to a world-space brush
// radius, so the spray cursor and the paint stamp can never disagree.
// hitHalfL is in legacy lens units (0.85 at tier 0); 0.52 world units per lens
// unit puts the tier-0 brush at ~0.44 world units on a 5.6-unit-tall subject
// (widened from 0.4 after playtest — the starter spray felt too surgical).
export function brushWorldRadius(composed) {
  return (composed?.hitHalfL || 0.85) * 0.52;
}
