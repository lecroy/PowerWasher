// Deterministic seeded RNG, extracted verbatim from the retired levels.js so
// campaign seeds and glob layouts stay bit-identical across the pivot.
// deriveSeed keeps producing the same values for existing saves' campaignSeed
// derivations — do not change these mixers.

const DEFAULT_CAMPAIGN_SEED = 0x50a5e21d;

function mix32(value) {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

export function deriveSeed(campaignSeed, levelNumber, namespace = 0) {
  const campaign = Number.isFinite(campaignSeed) ? campaignSeed >>> 0 : DEFAULT_CAMPAIGN_SEED;
  const level = Math.max(
    1,
    Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(levelNumber) || 1)),
  );
  const levelLow = level >>> 0;
  const levelHigh = Math.floor(level / 0x100000000) >>> 0;
  return mix32(
    campaign
      ^ Math.imul(levelLow, 0x9e3779b1)
      ^ Math.imul(levelHigh, 0x85ebca6b)
      ^ namespace,
  );
}

export function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
