// Level-streak state: star rating, streak/shield tracking, and persistence.
// The permanent NOZZLE_TIERS ladder (lifetime score) is never touched here —
// this module only governs the separate, at-risk NOZZLE_SHAPES track.
import { NOZZLE_SHAPES, shapeForStreak, demoteShape } from './progression.js';

const STORAGE_KEY = 'pw_progress';
const MAX_SHIELDS = 2;

function defaultProgress() {
  return { version: 1, levelIndex: 0, streakCount: 0, shapeRank: 0, shields: 0 };
}

export function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultProgress();
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1) return defaultProgress();
    return parsed;
  } catch {
    return defaultProgress();
  }
}

export function saveProgress(progress) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Storage unavailable/quota exceeded — non-fatal, progress just won't persist.
  }
}

// First-pass par formula (flagged for playtest tuning, same as NOZZLE_TIERS
// thresholds) — driven by wave number and this wave's actual piece count so
// levels stay wave-indexed rather than hand-authored.
export function computeParForWave(wave, pieceCount) {
  return {
    parScore: Math.round(pieceCount * 15),
    parTime: 40 + wave * 1.2,
  };
}

// Star rating for a completed level, from stats ui.js already tracks.
export function computeStars({ waveScore, elapsed, maxCombo, parScore, parTime }) {
  const meetsTime = elapsed <= parTime;
  const meetsCombo2 = maxCombo >= 6;
  if (!(meetsTime || meetsCombo2)) {
    return {
      stars: 1,
      keepsStreak: false,
      nearMiss: { axis: 'time-or-combo', parTime, elapsed, needCombo: 6, maxCombo },
    };
  }
  const meetsCombo3 = maxCombo >= 8;
  const meetsScore3 = waveScore >= parScore * 1.25;
  if (meetsTime && (meetsCombo3 || meetsScore3)) {
    return { stars: 3, keepsStreak: true, nearMiss: null };
  }
  return {
    stars: 2,
    keepsStreak: true,
    nearMiss: { axis: 'three-star', parScore: Math.round(parScore * 1.25), waveScore, needCombo: 8, maxCombo },
  };
}

// Advances (or demotes) the streak/shape state given this level's star rating.
// Returns { progress, event } — `progress` is the clean state to persist,
// `event` describes what happened for the caller to show a banner.
export function advanceStreak(progress, stars) {
  const currentShape = NOZZLE_SHAPES[progress.shapeRank] || NOZZLE_SHAPES[0];

  if (stars >= 2) {
    const streakCount = progress.streakCount + 1;
    const shields = stars === 3 ? Math.min(MAX_SHIELDS, progress.shields + 1) : progress.shields;
    const shieldGained = shields > progress.shields;
    const newShape = shapeForStreak(streakCount);
    const next = { version: 1, levelIndex: progress.levelIndex, streakCount, shapeRank: newShape.id, shields };
    return {
      progress: next,
      event: {
        type: newShape.id > currentShape.id ? 'shape-gained' : 'streak-continued',
        shape: newShape,
        streakCount,
        shieldGained,
      },
    };
  }

  // Below 2 stars — a banked shield absorbs the hit, otherwise demote by one rank.
  if (progress.shields > 0) {
    const next = { ...progress, shields: progress.shields - 1 };
    return {
      progress: next,
      event: { type: 'shield-saved', shape: currentShape, streakCount: progress.streakCount },
    };
  }

  const demoted = demoteShape(currentShape);
  // Reset streak to the RETAINED rank's own milestone (not to 0) so the next
  // level is a short, achievable "win it back" rather than starting over.
  const next = {
    version: 1,
    levelIndex: progress.levelIndex,
    streakCount: demoted.streakMilestone,
    shapeRank: demoted.id,
    shields: progress.shields,
  };
  return {
    progress: next,
    event: {
      type: demoted.id < currentShape.id ? 'demoted' : 'streak-lost-no-change',
      shape: demoted,
      previousShape: currentShape,
      streakCount: next.streakCount,
    },
  };
}
