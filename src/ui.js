import './ui.css';

const ICONS = {
  rescue: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.5c2.7 3.3 5.7 6.6 5.7 10.1A5.7 5.7 0 0 1 6.3 12.6C6.3 9.1 9.3 5.8 12 2.5Z" />
      <path d="M9.1 13.2c.5 1.6 1.5 2.4 3.2 2.5" />
      <path d="m17.2 5.3 1.1 2.1 2.3.4-1.7 1.7.4 2.3-2.1-1.1-2.1 1.1.4-2.3-1.7-1.7 2.3-.4 1.1-2.1Z" />
    </svg>`,
  pressure: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13.2 2 6.8 12h5l-1 10L17.2 11h-5l1-9Z" />
    </svg>`,
  nozzle: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 8h8.5l4 4-4 4H3" />
      <path d="M16.5 8.5 21 6M17.5 12H22M16.5 15.5 21 18" />
      <path d="M6 8v8" />
    </svg>`,
  pointer: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 11V6a4 4 0 0 1 8 0v5" />
      <path d="M8 9H6.8A2.8 2.8 0 0 0 4 11.8V14a8 8 0 0 0 8 8h.5a7.5 7.5 0 0 0 7.5-7.5V11a2 2 0 0 0-4 0v-1a2 2 0 0 0-4 0V9a2 2 0 0 0-4 0" />
    </svg>`,
  restart: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 5v6h6" />
      <path d="M5.5 10.5A7.5 7.5 0 1 1 6.8 18" />
    </svg>`,
  next: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h13" />
      <path d="m14 7 5 5-5 5" />
    </svg>`,
  welfare: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20.5 5.9c-2-2.1-5.2-1.8-7 .4L12 8.1l-1.8-1.8c-1.8-2.2-5-2.5-7-.4-2 2-1.9 5.4.2 7.3L12 21l8.6-7.8c2.1-1.9 2.2-5.3-.1-7.3Z" />
      <path d="M6.2 12h3l1.2-2.2 2.1 4.4 1.2-2.2h4" />
    </svg>`,
  lock: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </svg>`,
};

const COMBO_COLORS = [
  '#6de2f5',
  '#6de2f5',
  '#86f4c1',
  '#b8f28b',
  '#ffc85a',
  '#ffad4f',
  '#ff8b43',
  '#ff735f',
  '#fff2cf',
];

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI'];
const MOOD_STAGES = ['DISTRESSED', 'WARY', 'TRUSTING', 'HAPPY', 'OVERJOYED'];
const RATING_LABELS = ['RECOVERY COMPLETE', 'STRONG RESPONSE', 'HEROIC RESPONSE'];

function element(tag, { id, className, text } = {}) {
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const node = element('span', { className: 'hud-icon' });
  node.innerHTML = ICONS[name];
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function formatScore(value) {
  return String(Math.max(0, Math.round(value))).padStart(6, '0');
}

function readStoredInt(key, fallback) {
  try {
    const value = parseInt(localStorage.getItem(key) || '', 10);
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredValue(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage can be denied by browser policy. Progress remains session-local.
  }
}

export class UI {
  constructor({ onResetProgress = null, onNextLevel = null } = {}) {
    this._onResetProgress = typeof onResetProgress === 'function'
      ? onResetProgress
      : null;
    this._onNextLevel = typeof onNextLevel === 'function' ? onNextLevel : null;
    this.score = 0;
    this._displayScore = 0;
    this.combo = 0;
    this.multiplier = 1;
    this._comboTimer = 0;
    this._comboWindow = 1.6;
    this._waveNumber = 1;
    this._totalPieces = 0;
    this._initialTargets = 0;
    this._remaining = 0;
    this._waveStartScore = 0;
    this._waveStartTime = 0;
    this._maxCombo = 0;
    this._hitsThisWave = 0;

    // Surface-wash objective (the actual win condition). Normalized 0..1
    // against the win threshold by setSurfaceProgress() so it can reach 100%.
    this._surfaceClean = 0;
    this._surfaceComplete = false;
    this._lastCleanMilestone = 0;
    this._moodStageIndex = 0;
    this._canAnnounceMood = false;
    this._rotateHintRequested = false;

    // UI-facing campaign resource contract. The economy is intentionally not
    // live yet, but the results card and future equipment bay can consume this
    // shape without another HUD rewrite.
    this._campaignSupport = {
      funds: null,
      target: null,
      status: 'DONATION NETWORK · STANDBY',
      nextAid: 'SOAP · SORBENTS · WILDLIFE CARE',
    };

    // Pressure Surge state. Gameplay reads this through powerActive.
    this._powerBuildup = 0;
    this._powerActive = false;
    this._powerTimer = 0;
    this._powerTime = 0;
    this.POWER_THRESHOLD = 4.0;
    this.POWER_DURATION = 6.0;

    this.highScore = readStoredInt('pw_highScore', 0);
    this.highWave = readStoredInt('pw_highWave', 1);
    this._nozzleProgressSignature = '';
    this._milestoneHideTimer = null;
    this._objectivePulseTimer = null;

    this._removeStaleUI();
    this._buildHud();
    this._buildOverlays();
    this._renderObjective();
    this._setPowerPresentation('idle', 0, 'HOLD ×8 TO PRIME');
  }

  _removeStaleUI() {
    for (const id of [
      'clean-message',
      'clean-backdrop',
      'power-glow',
      'upgrade-message',
      'milestone-message',
      'rotate-hint',
      'title-screen',
      'new-player-button',
    ]) {
      document.getElementById(id)?.remove();
    }
  }

  _buildHud() {
    let uiRoot = document.getElementById('ui');
    if (!uiRoot) {
      uiRoot = element('div', { id: 'ui' });
      document.body.appendChild(uiRoot);
    }
    uiRoot.innerHTML = '';
    this._uiRoot = uiRoot;

    // Low-emphasis test utility: kept separate from the gameplay HUD so it
    // cannot compete with objective and loadout information.
    this._newPlayerButton = element('button', { id: 'new-player-button' });
    this._newPlayerButton.type = 'button';
    this._newPlayerButton.title = 'Reset all progress and start as a new player';
    this._newPlayerButton.setAttribute('aria-label', 'Reset all progress and start as a new player');
    this._newPlayerButton.append(icon('restart'), element('span', { text: 'RESET ALL' }));

    // The game starts the sprayer from window.pointerdown. Let pointerup keep
    // bubbling so it can always stop an already-active spray after a drag.
    this._newPlayerButton.addEventListener('pointerdown', (event) => event.stopPropagation());
    this._newPlayerButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this._newPlayerButton.disabled = true;
      this._newPlayerButton.setAttribute('aria-busy', 'true');
      this._onResetProgress?.();
    });
    // Keep this test utility outside #ui so the results dialog can make the
    // gameplay HUD inert without disabling Reset All in the upper-right.
    document.body.appendChild(this._newPlayerButton);

    const frame = element('div', { id: 'hud-frame' });
    frame.classList.add('under-title');
    this._hudFrameEl = frame;
    const main = element('div', { id: 'hud-main' });

    // Pressure Surge rail: always visible so the activation rule is learnable.
    this._powerModuleEl = element('div', { id: 'power-module' });
    this._powerModuleEl.setAttribute('role', 'progressbar');
    this._powerModuleEl.setAttribute('aria-label', 'Pressure Surge charge');
    this._powerModuleEl.setAttribute('aria-valuemin', '0');
    this._powerModuleEl.setAttribute('aria-valuemax', '100');

    const powerTitle = element('div', { id: 'power-title' });
    powerTitle.append(icon('pressure'), document.createTextNode('PRESSURE SURGE'));
    this._powerBarWrap = element('div', { id: 'power-bar-wrap' });
    this._powerBarEl = element('div', { id: 'power-bar' });
    this._powerBarWrap.appendChild(this._powerBarEl);
    this._powerStatusEl = element('div', { id: 'power-status', text: 'HOLD ×8 TO PRIME' });
    this._powerModuleEl.append(powerTitle, this._powerBarWrap, this._powerStatusEl);
    frame.appendChild(this._powerModuleEl);

    // Left wing: earned impact and short-horizon cleaning momentum.
    const scorePod = element('section', { id: 'hud-score-pod', className: 'hud-pod' });
    scorePod.setAttribute('aria-label', 'Score and combo');
    const scoreHeading = element('div', { className: 'module-heading' });
    scoreHeading.appendChild(element('div', { className: 'hud-kicker', text: 'RESCUE SCORE' }));
    this._highScoreEl = element('div', {
      id: 'high-score',
      text: this.highScore > 0 ? `BEST ${this.highScore.toLocaleString()}` : 'BEST —',
    });
    scoreHeading.appendChild(this._highScoreEl);

    this.scoreEl = element('div', {
      id: 'score-value',
      className: 'hud-fixed-number',
      text: formatScore(0),
    });
    this.scoreEl.setAttribute('aria-label', 'Score 0');

    this.comboEl = element('div', { id: 'combo-module' });
    this.comboEl.style.setProperty('--combo-color', COMBO_COLORS[1]);
    this.comboEl.appendChild(element('div', { id: 'combo-label', text: 'MOMENTUM' }));
    this._comboValueEl = element('div', {
      id: 'combo-multiplier',
      className: 'hud-fixed-number',
      text: '×1',
    });
    this.comboEl.appendChild(this._comboValueEl);
    const comboBarWrap = element('div', { id: 'combo-bar-wrap' });
    comboBarWrap.setAttribute('role', 'progressbar');
    comboBarWrap.setAttribute('aria-label', 'Combo time remaining');
    comboBarWrap.setAttribute('aria-valuemin', '0');
    comboBarWrap.setAttribute('aria-valuemax', '100');
    this.comboBar = element('div', { id: 'combo-bar' });
    comboBarWrap.appendChild(this.comboBar);
    this._comboBarWrap = comboBarWrap;
    this.comboEl.appendChild(comboBarWrap);
    scorePod.append(scoreHeading, this.scoreEl, this.comboEl);

    // Center bridge: case identity and surface-wash objective. Debris counts
    // are shown here too, but only as bonus targets — never the win condition.
    const objectivePod = element('section', { id: 'hud-objective-pod', className: 'hud-pod' });
    objectivePod.setAttribute('aria-label', 'Current patient');
    const objectiveHeading = element('div', { id: 'objective-heading' });
    const waveLockup = element('div', { id: 'wave-lockup' });
    waveLockup.appendChild(element('div', { id: 'wave-label', text: 'CASE' }));
    this.waveEl = element('div', {
      id: 'wave-number',
      className: 'hud-fixed-number',
      text: '01',
    });
    waveLockup.appendChild(this.waveEl);

    const missionLockup = element('div', { id: 'mission-lockup' });
    this._levelNameEl = element('div', { id: 'level-name', text: 'INCOMING PATIENT' });
    this._zoneNameEl = element('div', { id: 'zone-name', text: 'INTAKE PENDING' });
    missionLockup.append(this._levelNameEl, this._zoneNameEl);
    this._clearanceEl = element('div', {
      id: 'clearance-percent',
      className: 'hud-fixed-number',
      text: '0%',
    });
    objectiveHeading.append(waveLockup, missionLockup, this._clearanceEl);

    this._objectiveProgressWrap = element('div', { id: 'objective-progress-wrap' });
    this._objectiveProgressWrap.setAttribute('role', 'progressbar');
    this._objectiveProgressWrap.setAttribute('aria-label', 'Cleanliness');
    this._objectiveProgressWrap.setAttribute('aria-valuemin', '0');
    this._objectiveProgressWrap.setAttribute('aria-valuemax', '100');
    this._objectiveProgressEl = element('div', { id: 'objective-progress' });
    this._objectiveProgressWrap.appendChild(this._objectiveProgressEl);

    const objectiveMeta = element('div', { id: 'objective-meta' });
    objectiveMeta.appendChild(element('span', { text: 'OIL REMOVAL' }));
    this._remainingTargetsEl = element('span', {
      id: 'remaining-targets',
      className: 'hud-fixed-number',
      text: '00 BONUS',
    });
    objectiveMeta.appendChild(this._remainingTargetsEl);

    const welfareModule = element('div', { id: 'welfare-module' });
    this._moodEl = element('div', { id: 'mood-status' });
    this._moodEl.appendChild(icon('welfare'));
    const welfareCopy = element('div', { id: 'welfare-copy' });
    welfareCopy.appendChild(element('span', { text: 'SUBJECT WELFARE' }));
    this._moodLabelEl = element('strong', { id: 'mood-label', text: 'DISTRESSED' });
    welfareCopy.appendChild(this._moodLabelEl);
    this._moodPipsEl = element('div', { id: 'mood-pips' });
    for (let i = 0; i < MOOD_STAGES.length; i++) {
      this._moodPipsEl.appendChild(element('span', {
        className: `mood-pip${i === 0 ? ' filled' : ''}`,
      }));
    }
    this._moodEl.append(welfareCopy, this._moodPipsEl);
    this._moodEl.setAttribute('role', 'img');
    welfareModule.appendChild(this._moodEl);
    objectivePod.append(
      objectiveHeading,
      this._objectiveProgressWrap,
      objectiveMeta,
      welfareModule,
    );

    // Right wing: performance-rated pressure tier, streak-earned pattern and guards.
    const loadoutPod = element('section', { id: 'hud-loadout-pod', className: 'hud-pod' });
    loadoutPod.setAttribute('aria-label', 'Sprayer equipment and response streak');
    const loadoutHeading = element('div', { id: 'loadout-heading', className: 'module-heading' });
    const nozzleMark = element('div', { id: 'nozzle-mark' });
    nozzleMark.appendChild(icon('nozzle'));
    const nozzleCopy = element('div', { id: 'nozzle-copy' });
    this._nozzleTierEl = element('div', { id: 'nozzle-tier', text: 'TRICKLE' });
    this._shapeEl = element('div', { id: 'shape-display', text: 'SPRAY / STANDARD' });
    nozzleCopy.append(this._nozzleTierEl, this._shapeEl);
    nozzleMark.appendChild(nozzleCopy);
    this._nozzleMarkEl = element('div', { id: 'nozzle-mk', text: 'MK I' });
    loadoutHeading.append(nozzleMark, this._nozzleMarkEl);

    const nozzleProgressMeta = element('div', { id: 'nozzle-progress-meta' });
    this._nozzleProgressLabelEl = element('span', {
      id: 'nozzle-progress-label',
      text: 'PRESSURE CALIBRATION',
    });
    this._nozzleProgressValueEl = element('span', {
      id: 'nozzle-progress-value',
      className: 'hud-fixed-number',
      text: '0%',
    });
    nozzleProgressMeta.append(this._nozzleProgressLabelEl, this._nozzleProgressValueEl);
    this._nozzleProgressWrap = element('div', { id: 'nozzle-progress-wrap' });
    this._nozzleProgressWrap.setAttribute('role', 'progressbar');
    this._nozzleProgressWrap.setAttribute('aria-label', 'Progress to next pressure tier');
    this._nozzleProgressWrap.setAttribute('aria-valuemin', '0');
    this._nozzleProgressWrap.setAttribute('aria-valuemax', '100');
    this._nozzleProgressEl = element('div', { id: 'nozzle-progress' });
    this._nozzleProgressWrap.appendChild(this._nozzleProgressEl);

    const loadoutFooter = element('div', { id: 'loadout-footer' });
    this._streakEl = element('div', { id: 'streak-display' });
    this._streakEl.appendChild(document.createTextNode('RESPONSE STREAK'));
    this._streakValueEl = element('span', {
      id: 'streak-value',
      className: 'hud-fixed-number',
      text: '00',
    });
    this._streakEl.appendChild(this._streakValueEl);

    this._shieldDisplayEl = element('div', { id: 'shield-display' });
    this._shieldDisplayEl.appendChild(element('span', { text: 'STREAK GUARD' }));
    this._shieldPipsEl = element('div', { id: 'shield-pips' });
    for (let i = 0; i < 2; i++) {
      this._shieldPipsEl.appendChild(element('span', { className: 'shield-pip' }));
    }
    this._shieldDisplayEl.appendChild(this._shieldPipsEl);
    loadoutFooter.append(this._streakEl, this._shieldDisplayEl);
    loadoutPod.append(
      loadoutHeading,
      nozzleProgressMeta,
      this._nozzleProgressWrap,
      loadoutFooter,
    );

    main.append(scorePod, objectivePod, loadoutPod);
    frame.appendChild(main);
    uiRoot.appendChild(frame);
  }

  _buildOverlays() {
    this._cleanBackdropEl = element('div', { id: 'clean-backdrop' });
    document.body.appendChild(this._cleanBackdropEl);

    this.cleanEl = element('div', { id: 'clean-message' });
    this.cleanEl.setAttribute('role', 'dialog');
    this.cleanEl.setAttribute('aria-modal', 'true');
    this.cleanEl.setAttribute('aria-labelledby', 'clean-title');
    this.cleanEl.setAttribute('aria-describedby', 'clean-stats');
    this.cleanEl.setAttribute('aria-hidden', 'true');

    const cleanHeader = element('div', { id: 'clean-header' });
    const cleanHeaderMark = element('div', { id: 'clean-header-mark' });
    cleanHeaderMark.appendChild(icon('rescue'));
    const cleanHeaderCopy = element('div', { id: 'clean-header-copy' });
    this._cleanCaseEl = element('div', {
      id: 'clean-case',
      text: 'COASTAL RECOVERY LOG // CASE 01',
    });
    this.cleanTitle = element('div', { id: 'clean-title' });
    this._cleanSubjectEl = element('div', { id: 'clean-subject' });
    cleanHeaderCopy.append(this._cleanCaseEl, this.cleanTitle, this._cleanSubjectEl);
    cleanHeader.append(cleanHeaderMark, cleanHeaderCopy);

    const cleanRating = element('div', { id: 'clean-rating' });
    const cleanRatingHeading = element('div', { id: 'clean-rating-heading' });
    this._cleanStarsEl = element('div', { id: 'clean-stars', text: '☆☆☆' });
    this._cleanRatingLabelEl = element('div', {
      id: 'clean-rating-label',
      text: 'RECOVERY COMPLETE',
    });
    cleanRatingHeading.append(this._cleanStarsEl, this._cleanRatingLabelEl);
    const cleanPerformanceTrack = element('div', { id: 'clean-performance-track' });
    this._cleanPerformanceFillEl = element('div', { id: 'clean-performance-fill' });
    cleanPerformanceTrack.appendChild(this._cleanPerformanceFillEl);
    cleanRating.append(cleanRatingHeading, cleanPerformanceTrack);

    this.cleanStats = element('div', { id: 'clean-stats' });
    const cleanMetrics = element('div', { id: 'clean-metrics' });
    const metric = (label) => {
      const item = element('div', { className: 'clean-metric' });
      const value = element('strong', { text: '—' });
      item.append(element('span', { text: label }), value);
      cleanMetrics.appendChild(item);
      return value;
    };
    this._cleanScoreEl = metric('RESCUE SCORE');
    this._cleanTimeEl = metric('RESPONSE TIME');
    this._cleanComboEl = metric('PEAK MOMENTUM');

    const cleanProgression = element('div', { id: 'clean-progression' });
    this._cleanStreakRowEl = element('div', { className: 'clean-progression-row' });
    this._cleanStreakRowEl.append(
      element('span', { text: 'FIELD RECORD' }),
      element('strong', { text: 'STREAK HELD' }),
    );
    this._cleanPressureRowEl = element('div', { className: 'clean-progression-row' });
    this._cleanPressureRowEl.append(
      element('span', { text: 'EQUIPMENT' }),
      element('strong', { text: 'PRESSURE RATING HELD' }),
    );
    this._cleanNearMissEl = element('div', {
      id: 'clean-near-miss',
      text: 'NEXT RATING: KEEP THE RESPONSE MOVING',
    });
    cleanProgression.append(
      this._cleanStreakRowEl,
      this._cleanPressureRowEl,
      this._cleanNearMissEl,
    );

    const supportPreview = element('div', { id: 'community-support-preview' });
    const supportMark = element('div', { id: 'community-support-mark' });
    supportMark.appendChild(icon('lock'));
    const supportCopy = element('div', { id: 'community-support-copy' });
    supportCopy.appendChild(element('span', { text: 'COMMUNITY RESPONSE' }));
    this._communityStatusEl = element('strong', {
      text: this._campaignSupport.status,
    });
    this._communityAidEl = element('small', { text: this._campaignSupport.nextAid });
    supportCopy.append(this._communityStatusEl, this._communityAidEl);
    supportPreview.append(supportMark, supportCopy);

    this.cleanStats.append(cleanMetrics, cleanProgression, supportPreview);

    const cleanActions = element('div', { id: 'clean-actions' });
    this._cleanNextButton = element('button', { id: 'clean-next-button' });
    this._cleanNextButton.type = 'button';
    this._cleanNextButton.disabled = true;
    this._cleanNextLabel = element('span', { text: 'DEPLOY TO NEXT CASE' });
    this._cleanNextButton.append(this._cleanNextLabel, icon('next'));
    this._cleanNextButton.addEventListener('pointerdown', (event) => event.stopPropagation());
    this._cleanNextButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!this._onNextLevel) return;
      this._cleanNextButton.disabled = true;
      this._cleanNextButton.setAttribute('aria-busy', 'true');
      this._onNextLevel();
    });
    this.cleanEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      this._cleanNextButton.focus({ preventScroll: true });
    });
    cleanActions.appendChild(this._cleanNextButton);
    // Release polaroid: a keepsake snapshot of the patient at its happiest,
    // pinned to the corner of the results card.
    this._polaroidEl = element('img', { id: 'clean-polaroid' });
    this._polaroidEl.alt = 'Snapshot of the rescued patient';
    this.cleanEl.append(
      this._polaroidEl,
      cleanHeader,
      cleanRating,
      this.cleanStats,
      cleanActions,
    );
    document.body.appendChild(this.cleanEl);
    this._cleanRevealFrame = null;

    this._powerGlowEl = element('div', { id: 'power-glow' });
    document.body.appendChild(this._powerGlowEl);

    this._milestoneEl = element('div', { id: 'milestone-message' });
    this._milestoneEl.setAttribute('aria-live', 'polite');
    this._milestoneKickerEl = element('div', {
      id: 'milestone-kicker',
      text: 'SUBJECT RESPONSE',
    });
    this._milestoneTitleEl = element('div', {
      id: 'milestone-title',
      text: 'TRUST BUILDING',
    });
    this._milestoneEl.append(this._milestoneKickerEl, this._milestoneTitleEl);
    document.body.appendChild(this._milestoneEl);

    // Rotation affordance — shown each patient until the player rotates once.
    this._rotateHintEl = element('div', { id: 'rotate-hint' });
    this._rotateHintEl.innerHTML = '⟲&nbsp; RIGHT-DRAG or ◄ ► TO ROTATE';
    document.body.appendChild(this._rotateHintEl);

    this._upgradeEl = element('div', { id: 'upgrade-message' });
    this._upgradeTitleEl = element('div', { id: 'upgrade-title' });
    this._upgradeStatsEl = element('div', { id: 'upgrade-stats' });
    this._upgradeEl.append(this._upgradeTitleEl, this._upgradeStatsEl);
    document.body.appendChild(this._upgradeEl);
    this._upgradeHideTimer = null;

    this._titleEl = element('div', { id: 'title-screen' });
    const titleEmblem = element('div', { id: 'title-emblem' });
    titleEmblem.appendChild(icon('rescue'));
    const titleKicker = element('div', {
      id: 'title-kicker',
      text: 'COASTAL RECOVERY INITIATIVE',
    });
    const titleName = element('div', { id: 'title-name' });
    titleName.innerHTML = 'OIL SPILL <span>HERO</span>';
    const titleSubtitle = element('div', {
      id: 'title-subtitle',
      text: 'RESTORE THE SHORE · RESCUE WILDLIFE · REBUILD HOPE',
    });
    const titlePrompt = element('div', { id: 'title-prompt' });
    titlePrompt.append(icon('pointer'), document.createTextNode('HOLD TO BEGIN RESCUE'));
    this._titlePromptEl = titlePrompt;
    this._titleEl.append(titleEmblem, titleKicker, titleName, titleSubtitle, titlePrompt);
    document.body.appendChild(this._titleEl);
    this._titleVisible = true;
  }

  startWave(waveNumber, totalPieces, context = {}) {
    this._waveNumber = waveNumber;
    this._totalPieces = Math.max(0, totalPieces);
    this._initialTargets = this._totalPieces;
    this._remaining = Math.max(0, totalPieces);
    this._waveStartScore = this.score;
    this._waveStartTime = performance.now();
    this._maxCombo = 0;
    this._hitsThisWave = 0;
    this._surfaceClean = 0;
    this._surfaceComplete = false;
    this._lastCleanMilestone = 0;
    this._canAnnounceMood = true;

    this.waveEl.textContent = String(waveNumber).padStart(2, '0');
    this._levelNameEl.textContent = context.levelName || 'INCOMING PATIENT';
    this._zoneNameEl.textContent = context.zoneLabel || (context.zoneName
      ? `${context.zoneName} BOUNDARY`
      : 'INTAKE PENDING');
    this._renderObjective();
  }

  // Keeps the bonus counter honest when streamed debris or split clusters
  // change the number of active targets after the wave's initial spawn.
  syncTargets(remaining) {
    const active = Math.max(0, Math.floor(remaining));
    const totalPieces = Math.max(this._totalPieces, active + this._hitsThisWave);
    if (active === this._remaining && totalPieces === this._totalPieces) return;
    this._remaining = active;
    this._totalPieces = totalPieces;
    this._renderObjective();
  }

  clearPip() {
    this._remaining = Math.max(0, this._remaining - 1);
    this._hitsThisWave++;
    this._totalPieces = Math.max(this._totalPieces, this._remaining + this._hitsThisWave);
    this._renderObjective();
  }

  // fraction: raw mask coverage 0..1; winFraction: the completion threshold.
  // Display normalizes against the threshold so a finished-looking surface
  // honestly reads 100% instead of stalling at 97%.
  setRotateHint(visible) {
    this._rotateHintRequested = !!visible;
    this._rotateHintEl?.classList.toggle(
      'visible',
      this._rotateHintRequested && !this._titleVisible,
    );
  }

  // The simulation owns the disposition stages. The HUD expresses the same
  // state with a stable label + five-notch welfare gauge (rather than relying
  // on platform-specific emoji artwork).
  setMood(face, label = '') {
    if (!this._moodEl) return;
    const normalizedLabel = String(label || 'DISTRESSED').toUpperCase();
    const nextStage = Math.max(0, MOOD_STAGES.indexOf(normalizedLabel));
    const previousStage = this._moodStageIndex;
    const changed = nextStage !== previousStage || this._moodLabelEl.textContent !== normalizedLabel;
    if (!changed) return;

    this._moodStageIndex = nextStage;
    this._moodLabelEl.textContent = normalizedLabel;
    this._moodEl.dataset.stage = String(nextStage);
    this._moodEl.setAttribute('aria-label', `Subject welfare: ${normalizedLabel.toLowerCase()}`);
    this._moodPipsEl.querySelectorAll('.mood-pip').forEach((pip, index) => {
      pip.classList.toggle('filled', index <= nextStage);
    });
    this._moodEl.classList.remove('mood-pop');
    void this._moodEl.offsetWidth;
    this._moodEl.classList.add('mood-pop');

    if (this._canAnnounceMood && nextStage > previousStage) {
      this._showMilestone(
        nextStage >= MOOD_STAGES.length - 1 ? 'WELFARE RESTORED' : 'TRUST BUILDING',
        normalizedLabel,
        nextStage,
      );
    }
  }

  setSurfaceProgress(fraction, winFraction = 1) {
    const normalized = Math.min(1, winFraction > 0 ? fraction / winFraction : fraction);
    if (normalized === this._surfaceClean) return;
    const previousMilestone = this._lastCleanMilestone;
    this._surfaceClean = normalized;
    this._lastCleanMilestone = Math.min(3, Math.floor((normalized + 0.002) * 4));
    if (this._lastCleanMilestone > previousMilestone && this._lastCleanMilestone < 4) {
      this._objectiveProgressWrap.classList.remove('milestone-hit');
      this._objectiveProgressWrap.dataset.milestone = String(this._lastCleanMilestone);
      void this._objectiveProgressWrap.offsetWidth;
      this._objectiveProgressWrap.classList.add('milestone-hit');
      clearTimeout(this._objectivePulseTimer);
      this._objectivePulseTimer = setTimeout(
        () => this._objectiveProgressWrap.classList.remove('milestone-hit'),
        680,
      );
    }
    this._renderObjective();
  }

  _showMilestone(kicker, title, stage = 0) {
    if (!this._milestoneEl) return;
    this._milestoneKickerEl.textContent = kicker;
    this._milestoneTitleEl.textContent = title;
    this._milestoneEl.dataset.stage = String(stage);
    this._milestoneEl.classList.remove('visible');
    void this._milestoneEl.offsetWidth;
    this._milestoneEl.classList.add('visible');
    clearTimeout(this._milestoneHideTimer);
    this._milestoneHideTimer = setTimeout(
      () => this._milestoneEl.classList.remove('visible'),
      1900,
    );
  }

  _renderObjective() {
    const clearance = this._surfaceComplete ? 1 : Math.min(0.99, this._surfaceClean);
    const percent = Math.round(clearance * 100);

    this._clearanceEl.textContent = `${percent}%`;
    this._objectiveProgressEl.style.width = `${percent}%`;
    this._objectiveProgressWrap.setAttribute('aria-valuenow', String(percent));
    this._objectiveProgressWrap.setAttribute(
      'aria-valuetext',
      this._surfaceComplete ? 'Spotless' : `${percent} percent clean`,
    );

    // Debris feeds score, combos, and Pressure Surge — never the objective.
    this._remainingTargetsEl.textContent = this._surfaceComplete
      ? 'SPOTLESS'
      : (this._remaining > 0
        ? `${String(this._remaining).padStart(2, '0')} TAR`
        : 'TAR CLEARED');
  }

  update(delta) {
    let powerJetStarted = false;
    let powerJetEnded = false;

    if (this.combo > 0) {
      this._comboTimer -= delta;
      const fraction = Math.max(0, this._comboTimer / this._comboWindow);
      this.comboBar.style.width = `${fraction * 100}%`;
      this._comboBarWrap.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
      if (this._comboTimer <= 0) this._resetCombo();
    }

    if (this._powerActive) {
      this._powerTimer -= delta;
      this._powerTime += delta;
      if (this._powerTimer <= 0) {
        this._powerActive = false;
        this._powerBuildup = 0;
        this._setPowerPresentation('idle', 0, 'HOLD ×8 TO PRIME');
        this._powerGlowEl.style.opacity = '0';
        powerJetEnded = true;
      } else {
        const remaining = Math.max(0, this._powerTimer / this.POWER_DURATION);
        const pulse = 0.82 + Math.sin(this._powerTime * 7) * 0.08;
        this._setPowerPresentation('active', remaining, `${this._powerTimer.toFixed(1)} SEC`);
        this._powerGlowEl.style.opacity = String(0.45 * pulse);
        this._powerGlowEl.style.boxShadow =
          'inset 0 0 115px rgba(84, 222, 255, 0.42), inset 0 -45px 90px rgba(96, 244, 206, 0.2)';
      }
    } else if (this.multiplier >= 8) {
      this._powerBuildup += delta;
      const progress = Math.min(1, this._powerBuildup / this.POWER_THRESHOLD);
      this._setPowerPresentation('charging', progress, `PRIMING ${Math.round(progress * 100)}%`);
      if (this._powerBuildup >= this.POWER_THRESHOLD) {
        this._powerActive = true;
        this._powerTimer = this.POWER_DURATION;
        this._powerTime = 0;
        this._setPowerPresentation('active', 1, 'SURGE ONLINE');
        this._powerGlowEl.style.opacity = '0.45';
        powerJetStarted = true;
      }
    } else if (this._powerBuildup > 0) {
      this._powerBuildup = Math.max(0, this._powerBuildup - delta * 1.5);
      const progress = Math.min(1, this._powerBuildup / this.POWER_THRESHOLD);
      this._setPowerPresentation(
        progress > 0 ? 'charging' : 'idle',
        progress,
        progress > 0 ? 'PRESSURE BLEED' : 'HOLD ×8 TO PRIME',
      );
    }

    const scoreDifference = this.score - this._displayScore;
    if (Math.abs(scoreDifference) > 0.05) {
      this._displayScore += scoreDifference * Math.min(1, delta * 12);
      this.scoreEl.textContent = formatScore(this._displayScore);
      this.scoreEl.setAttribute('aria-label', `Score ${Math.round(this._displayScore)}`);
    } else if (this._displayScore !== this.score) {
      this._displayScore = this.score;
      this.scoreEl.textContent = formatScore(this.score);
    }

    return { powerJetStarted, powerJetEnded };
  }

  _setPowerPresentation(mode, fraction, status) {
    this._powerModuleEl.classList.toggle('charging', mode === 'charging');
    this._powerModuleEl.classList.toggle('active', mode === 'active');
    this._powerBarEl.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    this._powerStatusEl.textContent = status;
    this._powerModuleEl.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
    this._powerModuleEl.setAttribute('aria-valuetext', status);
  }

  get powerActive() {
    return this._powerActive;
  }

  hit() {
    this.combo++;
    this._comboTimer = this._comboWindow;
    this.multiplier = Math.min(8, 1 + Math.floor(this.combo / 3));
    if (this.multiplier > this._maxCombo) this._maxCombo = this.multiplier;

    const comboColor = COMBO_COLORS[Math.min(this.multiplier, COMBO_COLORS.length - 1)];
    this.comboEl.classList.add('live');
    this.comboEl.style.setProperty('--combo-color', comboColor);
    this._comboValueEl.textContent = `×${this.multiplier}`;
    this.comboBar.style.width = '100%';
    this._comboBarWrap.setAttribute('aria-valuenow', '100');
    return this.multiplier;
  }

  addPoints(basePoints, multiplier) {
    const earned = basePoints * multiplier;
    this.score += earned;
    this.scoreEl.classList.remove('pulse');
    void this.scoreEl.offsetWidth;
    this.scoreEl.classList.add('pulse');
    setTimeout(() => this.scoreEl.classList.remove('pulse'), 180);
    return earned;
  }

  _resetCombo() {
    this.combo = 0;
    this.multiplier = 1;
    this._comboTimer = 0;
    this.comboEl.classList.remove('live');
    this.comboEl.style.setProperty('--combo-color', COMBO_COLORS[1]);
    this._comboValueEl.textContent = '×1';
    this.comboBar.style.width = '0%';
    this._comboBarWrap.setAttribute('aria-valuenow', '0');
    if (!this._powerActive) {
      this._powerBuildup = 0;
      this._setPowerPresentation('idle', 0, 'HOLD ×8 TO PRIME');
    }
  }

  getWaveStats() {
    return {
      waveScore: this.score - this._waveStartScore,
      elapsed: (performance.now() - this._waveStartTime) / 1000,
      maxCombo: this._maxCombo,
      peakMultiplier: this._maxCombo,
      bonusTargetsRemoved: this._hitsThisWave,
      initialTargetCount: this._initialTargets,
    };
  }

  bankCompletionRecords() {
    const newBest = this.score > this.highScore;
    if (newBest) {
      this.highScore = this.score;
      writeStoredValue('pw_highScore', this.highScore);
    }
    if (this._waveNumber > this.highWave) {
      this.highWave = this._waveNumber;
      writeStoredValue('pw_highWave', this.highWave);
    }
    this._highScoreEl.textContent = this.highScore > 0
      ? `BEST ${this.highScore.toLocaleString()}`
      : 'BEST —';
    return { newBest };
  }

  showCleanMessage(
    levelName,
    rating,
    streakEvent,
    pressureEvent,
    nextWaveNumber = this._waveNumber + 1,
    summary = null,
    recordEvent = null,
    polaroid = null,
  ) {
    if (this._polaroidEl) {
      if (polaroid) {
        this._polaroidEl.src = polaroid;
        this._polaroidEl.classList.add('visible');
        this.cleanEl.classList.add('has-polaroid');
      } else {
        this._polaroidEl.classList.remove('visible');
        this.cleanEl.classList.remove('has-polaroid');
      }
    }
    const liveSummary = this.getWaveStats();
    const resultSummary = summary || liveSummary;
    const elapsed = Number(resultSummary.elapsed || 0).toFixed(1);
    const waveScore = Math.round(resultSummary.waveScore || 0);
    const peakMultiplier = resultSummary.peakMultiplier || resultSummary.maxCombo || 1;

    const { newBest } = recordEvent || this.bankCompletionRecords();

    this.cleanTitle.textContent = newBest ? 'BEST RESCUE YET' : 'RESCUE COMPLETE';
    this._cleanCaseEl.textContent = `COASTAL RECOVERY LOG // CASE ${String(this._waveNumber).padStart(2, '0')}`;
    this._cleanSubjectEl.textContent = levelName
      ? `${String(levelName).toUpperCase()} · CLEARED FOR RELEASE`
      : 'SUBJECT CLEARED FOR RELEASE';
    this._cleanScoreEl.textContent = `+${waveScore.toLocaleString()}`;
    this._cleanTimeEl.textContent = `${elapsed}s`;
    this._cleanComboEl.textContent = `×${peakMultiplier}`;

    const starsEarned = Math.max(1, Math.min(3, Math.floor(rating?.stars || 1)));
    this._cleanStarsEl.textContent = '★'.repeat(starsEarned) + '☆'.repeat(3 - starsEarned);
    this._cleanRatingLabelEl.textContent = RATING_LABELS[starsEarned - 1];
    const performance = Math.max(0, Math.min(1, Number(rating?.performance || 0) / 1.03));
    this._cleanPerformanceFillEl.style.width = `${Math.round(performance * 100)}%`;

    const nearMiss = rating?.nearMiss;
    this._cleanNearMissEl.classList.toggle('visible', !!nearMiss);
    if (nearMiss) {
      this._cleanNearMissEl.textContent = `NEXT RATING // ${Math.round(nearMiss.target * 100)}% RESPONSE PERFORMANCE`;
    }

    const streakDescription = streakEvent ? this._describeStreakEvent(streakEvent) : '';
    const pressureDescription = pressureEvent ? this._describePressureEvent(pressureEvent) : '';
    this._cleanStreakRowEl.classList.toggle('hidden', !streakDescription);
    this._cleanPressureRowEl.classList.toggle('hidden', !pressureDescription);
    this._cleanStreakRowEl.querySelector('strong').textContent = streakDescription || 'STREAK HELD';
    this._cleanPressureRowEl.querySelector('strong').textContent = pressureDescription || 'PRESSURE RATING HELD';

    this._renderCampaignSupport();
    const paddedNextWave = String(Math.max(1, nextWaveNumber)).padStart(2, '0');
    this._cleanNextLabel.textContent = `DEPLOY TO CASE ${paddedNextWave}`;
    this._cleanNextButton.setAttribute('aria-label', `Continue to cleanup case ${nextWaveNumber}`);
    this._cleanNextButton.disabled = !this._onNextLevel;
    this._cleanNextButton.removeAttribute('aria-busy');
    this.cleanEl.setAttribute('aria-hidden', 'false');
    this._uiRoot.inert = true;
    this._rotateHintEl?.classList.remove('visible');
    this._milestoneEl?.classList.remove('visible');
    cancelAnimationFrame(this._cleanRevealFrame);
    this._cleanRevealFrame = requestAnimationFrame(() => {
      this._cleanRevealFrame = null;
      this._cleanBackdropEl.classList.add('visible');
      this.cleanEl.classList.add('visible');
      this._cleanNextButton.focus({ preventScroll: true });
    });
  }

  setCampaignSupport(support = {}) {
    this._campaignSupport = {
      ...this._campaignSupport,
      ...support,
    };
    this._renderCampaignSupport();
  }

  _renderCampaignSupport() {
    if (!this._communityStatusEl || !this._communityAidEl) return;
    const { funds, target, status, nextAid } = this._campaignSupport;
    const hasLiveFund = Number.isFinite(funds) && Number.isFinite(target) && target > 0;
    this._communityStatusEl.textContent = hasLiveFund
      ? `$${Math.max(0, funds).toLocaleString()} / $${target.toLocaleString()}`
      : status;
    this._communityAidEl.textContent = nextAid;
  }

  _describeStreakEvent(event) {
    switch (event.type) {
      case 'shape-gained':
        return `STREAK ${event.streakCount} — ${event.shape.name.toUpperCase()} UNLOCKED${event.shieldGained ? ' + STREAK GUARD' : ''}`;
      case 'streak-continued':
        return `STREAK ${event.streakCount}${event.shieldGained ? ' — STREAK GUARD EARNED' : ''}`;
      case 'shield-saved':
        return 'STREAK GUARD ABSORBED THE LOSS';
      case 'demoted':
        return `STREAK BROKEN — ${event.shape.name.toUpperCase()} RETAINED`;
      case 'streak-lost-no-change':
        return 'STREAK RESET — STANDARD NOZZLE RETAINED';
      case 'replay-no-reward':
        return 'RESULT ALREADY BANKED';
      default:
        return '';
    }
  }

  _describePressureEvent(event) {
    const delta = event.delta > 0 ? `+${event.delta}` : String(event.delta || 0);
    switch (event.type) {
      case 'pressure-promoted':
        return `PRESSURE ${delta} — ${event.toTierName.toUpperCase()} EARNED`;
      case 'pressure-demoted':
        return `PRESSURE ${delta} — DOWNGRADED TO ${event.toTierName.toUpperCase()}`;
      case 'pressure-gained':
        return `PRESSURE RATING ${delta} — ${event.rating}/28`;
      case 'pressure-lost':
        return `PRESSURE RATING ${delta} — ${event.rating}/28`;
      case 'pressure-replay':
        return `PRESSURE RATING HELD — ${event.rating}/28`;
      default:
        return '';
    }
  }

  endPowerJetUI() {
    this._powerActive = false;
    this._powerTimer = 0;
    this._powerBuildup = 0;
    this._setPowerPresentation('idle', 0, 'HOLD ×8 TO PRIME');
    this._powerGlowEl.style.opacity = '0';
  }

  endWaveState() {
    this.endPowerJetUI();
    this._resetCombo();
    this._surfaceComplete = true;
    this._renderObjective();
    this._showMilestone('COASTLINE RESTORED', 'READY FOR RELEASE', MOOD_STAGES.length);
  }

  hideCleanMessage() {
    cancelAnimationFrame(this._cleanRevealFrame);
    this._cleanRevealFrame = null;
    this.cleanEl.classList.remove('visible');
    this._cleanBackdropEl.classList.remove('visible');
    this.cleanEl.setAttribute('aria-hidden', 'true');
    this._uiRoot.inert = false;
    this._cleanNextButton.disabled = true;
    this._cleanNextButton.removeAttribute('aria-busy');
    this._cleanNextButton.blur();
  }

  setNozzleTier(tier) {
    this._nozzleTierEl.textContent = tier.name.toUpperCase();
    this._nozzleMarkEl.textContent = `MK ${ROMAN_NUMERALS[tier.id] || tier.id + 1}`;
  }

  setNozzleProgress(state) {
    const progress = Math.max(0, Math.min(1, state.fraction));
    const percent = Math.round(progress * 100);
    const label = state.label;
    const value = state.value;
    const ariaValue = state.ariaValue;

    const signature = `${percent}|${label}|${value}`;
    if (signature === this._nozzleProgressSignature) return;
    this._nozzleProgressSignature = signature;
    this._nozzleProgressEl.style.width = `${percent}%`;
    this._nozzleProgressLabelEl.textContent = label;
    this._nozzleProgressValueEl.textContent = value;
    this._nozzleProgressWrap.setAttribute('aria-valuenow', String(percent));
    this._nozzleProgressWrap.setAttribute('aria-valuetext', ariaValue);
  }

  setShapeDisplay(shape, streakCount, shields = 0) {
    this._shapeEl.textContent = `SPRAY / ${shape.name.toUpperCase()}`;
    this._streakValueEl.textContent = String(Math.max(0, streakCount)).padStart(2, '0');
    const pips = this._shieldPipsEl.querySelectorAll('.shield-pip');
    pips.forEach((pip, index) => pip.classList.toggle('filled', index < shields));
    this._shieldDisplayEl.setAttribute(
      'aria-label',
      `${Math.min(2, shields)} of 2 streak guards available`,
    );
  }

  showUpgradeBanner(tier, demoted = false) {
    this._upgradeTitleEl.textContent = demoted ? 'PRESSURE DOWNGRADE' : 'PRESSURE UPGRADE';
    const mark = ROMAN_NUMERALS[tier.id] || tier.id + 1;
    this._upgradeStatsEl.textContent = `MK ${mark} // ${tier.name}`;
    this._upgradeEl.classList.add('visible');
    clearTimeout(this._upgradeHideTimer);
    this._upgradeHideTimer = setTimeout(
      () => this._upgradeEl.classList.remove('visible'),
      2500,
    );
  }

  setGameReady(ready) {
    if (!this._titlePromptEl || !this._titleVisible) return;
    this._titlePromptEl.replaceChildren(
      icon(ready ? 'pointer' : 'pressure'),
      document.createTextNode(ready ? 'HOLD TO WASH' : 'PREPPING PATIENT'),
    );
    this._titlePromptEl.setAttribute('aria-live', 'polite');
  }

  actionOcclusion(gap = 0) {
    const rect = this._hudFrameEl?.getBoundingClientRect();
    // The HUD lives overhead. Keep input below its most conservative resting
    // edge while the entrance animation moves the live rectangle into place.
    const restingTop = this._hudFrameEl?.offsetTop;
    const restingBottom = Number.isFinite(restingTop)
      ? restingTop + (this._hudFrameEl?.offsetHeight || 0)
      : 0;
    const hudBottom = Math.max(
      rect?.bottom ?? 0,
      restingBottom,
    );
    return {
      hud: rect ? {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      } : null,
      safeTop: Math.max(0, Math.min(window.innerHeight, hudBottom + Math.max(0, gap))),
      safeBottom: window.innerHeight,
    };
  }

  hideTitle() {
    if (!this._titleVisible) return;
    this._titleVisible = false;
    this._waveStartTime = performance.now();
    this._hudFrameEl.classList.remove('under-title');
    this._titleEl.classList.add('hidden');
    this._rotateHintEl?.classList.toggle('visible', this._rotateHintRequested);
    setTimeout(() => this._titleEl.remove(), 620);
  }
}
