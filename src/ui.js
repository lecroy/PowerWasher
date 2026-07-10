export class UI {
  constructor() {
    this.score = 0;
    this._displayScore = 0;
    this.combo = 0;
    this.multiplier = 1;
    this._comboTimer = 0;
    this._comboWindow = 1.6;
    this._waveNumber = 1;
    this._totalPieces = 0;
    this._remaining = 0;
    this._waveStartScore = 0;
    this._waveStartTime = 0;
    this._maxCombo = 0;
    this._hitsThisWave = 0;

    // Power Jet state
    this._powerBuildup  = 0;
    this._powerActive   = false;
    this._powerTimer    = 0;
    this._powerTime     = 0;
    this.POWER_THRESHOLD = 4.0;
    this.POWER_DURATION  = 6.0;

    // Best scores (persisted)
    this.highScore = parseInt(localStorage.getItem('pw_highScore') || '0', 10);
    this.highWave  = parseInt(localStorage.getItem('pw_highWave')  || '1', 10);

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      #ui {
        position: fixed;
        top: 0; left: 0; right: 0;
        z-index: 20;
        pointer-events: none;
        user-select: none;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        padding: 14px 18px;
        font-family: 'Arial Black', 'Segoe UI', sans-serif;
      }

      /* ── Left cluster: score + combo ─────────────────────── */
      #hud-left { display: flex; flex-direction: column; gap: 6px; min-width: 180px; }

      #score {
        color: #e8f4ff;
        font-size: 30px;
        letter-spacing: 2px;
        text-shadow: 0 2px 12px rgba(80,180,255,0.7);
        transition: transform 0.08s cubic-bezier(0.175,0.885,0.32,1.6);
        white-space: nowrap;
      }
      #score.pulse { transform: scale(1.18); }

      #combo-display {
        font-size: 18px;
        letter-spacing: 1px;
        height: 24px;
        opacity: 0;
        transition: opacity 0.15s;
        white-space: nowrap;
        color: #7fdcff;
      }

      #combo-bar-wrap {
        width: 160px;
        height: 4px;
        background: rgba(255,255,255,0.1);
        border-radius: 2px;
        overflow: hidden;
      }
      #combo-bar {
        height: 100%;
        border-radius: 2px;
        width: 100%;
        transform-origin: left;
        transition: background 0.2s;
        background: #7fdcff;
      }

      /* ── Nozzle tier + progress-to-next-unlock ───────────── */
      #nozzle-tier {
        font-size: 15px;
        letter-spacing: 1px;
        white-space: nowrap;
        color: #ffe066;
        text-shadow: 0 0 8px rgba(255,224,102,0.6);
      }
      #nozzle-progress-wrap {
        width: 160px;
        height: 4px;
        background: rgba(255,255,255,0.1);
        border-radius: 2px;
        overflow: hidden;
      }
      #nozzle-progress {
        height: 100%;
        border-radius: 2px;
        width: 0%;
        transition: width 0.2s;
        background: linear-gradient(90deg, #ffe066, #ff8800);
      }

      /* ── Nozzle shape (streak-earned, at risk) + streak counter ────── */
      #shape-display {
        font-size: 14px;
        letter-spacing: 1px;
        white-space: nowrap;
        color: #7fffd4;
        text-shadow: 0 0 8px rgba(127,255,212,0.6);
      }
      #streak-display {
        font-size: 13px;
        letter-spacing: 1px;
        white-space: nowrap;
        color: rgba(255,180,80,0.9);
      }

      /* ── Level-clear stars / near-miss / streak lines ────────────────── */
      .clean-stars {
        font-size: 26px;
        letter-spacing: 4px;
        color: #ffe066;
        text-shadow: 0 0 12px rgba(255,224,102,0.8);
      }
      .clean-near-miss {
        font-size: 14px;
        color: rgba(255,220,180,0.85);
      }
      .clean-streak {
        font-size: 16px;
        color: #ff9a44;
        text-shadow: 0 0 10px rgba(255,154,68,0.6);
      }

      /* ── Right cluster: wave + progress ──────────────────── */
      #hud-right {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }

      #wave-label {
        color: rgba(200,230,255,0.7);
        font-size: 13px;
        letter-spacing: 3px;
        text-transform: uppercase;
      }
      #wave-number {
        color: #e8f4ff;
        font-size: 30px;
        letter-spacing: 2px;
        text-shadow: 0 2px 12px rgba(80,180,255,0.7);
        text-align: right;
      }

      #pieces-pips {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 3px;
        max-width: 180px;
      }
      .pip {
        width: 7px; height: 7px;
        border-radius: 1px;
        background: rgba(120,200,255,0.55);
        transition: background 0.15s, transform 0.15s;
      }
      .pip.cleared {
        background: rgba(120,200,255,0.12);
        transform: scale(0.6);
      }

      /* ── Score popups ────────────────────────────────────── */
      .score-popup {
        position: fixed;
        z-index: 30;
        pointer-events: none;
        font-family: 'Arial Black', sans-serif;
        font-size: 22px;
        font-weight: 900;
        text-shadow: 0 0 10px currentColor, 0 2px 4px rgba(0,0,0,0.8);
        will-change: transform, opacity;
        user-select: none;
        color: #ffffff;
        transform: translate(-50%, -50%);
        animation: popIn 0.12s cubic-bezier(0.175,0.885,0.32,1.8) forwards;
      }
      .score-popup[data-tier="3"] { color: #ffdd44; font-size: 26px; }
      .score-popup[data-tier="5"] { color: #ff8800; font-size: 30px; }
      .score-popup[data-tier="8"] { color: #ff44cc; font-size: 34px; }
      @keyframes popIn {
        from { transform: translate(-50%,-50%) scale(0.2); }
        to   { transform: translate(-50%,-50%) scale(1.0); }
      }

      /* ── Power Jet buildup bar ──────────────────────────── */
      #power-bar-wrap {
        width: 160px;
        height: 3px;
        background: rgba(255,255,255,0.08);
        border-radius: 2px;
        overflow: hidden;
        opacity: 0;
        transition: opacity 0.2s;
      }
      #power-bar-wrap.visible { opacity: 1; }
      #power-bar {
        height: 100%;
        width: 0%;
        border-radius: 2px;
        background: linear-gradient(90deg, #ff44cc, #ffcc00, #44ffcc);
      }

      /* ── Power Jet active label ─────────────────────────── */
      #power-label {
        font-size: 16px;
        letter-spacing: 4px;
        height: 20px;
        opacity: 0;
        transition: opacity 0.2s;
        white-space: nowrap;
        text-transform: uppercase;
        color: #ffffff;
        text-shadow: 0 0 12px #ff44cc, 0 0 24px #ff44cc;
        animation: powerPulse 0.5s ease-in-out infinite alternate;
      }
      #power-label.visible { opacity: 1; }
      @keyframes powerPulse {
        from { text-shadow: 0 0 12px #ff44cc, 0 0 24px #ff44cc; }
        to   { text-shadow: 0 0 20px #ffcc00, 0 0 40px #44ffcc; }
      }

      /* ── Screen-edge Power Jet glow ──────────────────────── */
      #power-glow {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 15;
        opacity: 0;
        transition: opacity 0.4s;
      }

      /* ── High score ─────────────────────────────────────── */
      #high-score {
        color: rgba(200,230,255,0.45);
        font-size: 12px;
        letter-spacing: 2px;
        white-space: nowrap;
        margin-top: 2px;
      }

      /* ── Title screen ───────────────────────────────────── */
      #title-screen {
        position: fixed;
        inset: 0;
        z-index: 50;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        background: radial-gradient(ellipse at 50% 60%, rgba(40,150,180,0.85) 0%, rgba(10,55,40,0.93) 100%);
        pointer-events: none;
        transition: opacity 0.6s ease;
      }
      #title-screen.hidden { opacity: 0; }
      #title-name {
        font-family: 'Arial Black', sans-serif;
        font-size: 72px;
        font-weight: 900;
        letter-spacing: 8px;
        color: #aef3ff;
        text-shadow: 0 0 40px rgba(90,220,255,1), 0 0 80px rgba(90,220,255,0.5);
        text-transform: uppercase;
        margin-bottom: 20px;
      }
      #title-prompt {
        font-family: 'Arial Black', sans-serif;
        font-size: 22px;
        letter-spacing: 5px;
        color: rgba(200,240,255,0.7);
        text-transform: uppercase;
        animation: titlePulse 1.4s ease-in-out infinite;
      }
      @keyframes titlePulse {
        0%, 100% { opacity: 0.5; }
        50%       { opacity: 1.0; }
      }

      /* ── Clean / wave-complete overlay ───────────────────── */
      #clean-message {
        position: fixed;
        top: 50%; left: 50%;
        transform: translate(-50%,-50%) scale(0);
        z-index: 40;
        pointer-events: none;
        text-align: center;
        transition: transform 0.4s cubic-bezier(0.175,0.885,0.32,1.8), opacity 0.3s;
        opacity: 0;
      }
      #clean-message.visible {
        transform: translate(-50%,-50%) scale(1.0);
        opacity: 1;
      }
      #clean-title {
        color: #aef3ff;
        font-family: 'Arial Black', sans-serif;
        font-size: 52px;
        font-weight: 900;
        letter-spacing: 4px;
        text-shadow: 0 0 30px rgba(90,220,255,0.95), 0 0 60px rgba(90,220,255,0.5);
        white-space: nowrap;
      }
      #clean-stats {
        margin-top: 12px;
        color: rgba(200,240,255,0.85);
        font-family: 'Arial Black', sans-serif;
        font-size: 18px;
        letter-spacing: 2px;
        line-height: 1.8;
        text-shadow: 0 0 10px rgba(90,220,255,0.6);
      }

      /* ── Upgrade unlocked overlay ─────────────────────────── */
      /* Offset above center so it never overlaps the wave-clear banner. */
      #upgrade-message {
        position: fixed;
        top: 22%; left: 50%;
        transform: translate(-50%,-50%) scale(0);
        z-index: 41;
        pointer-events: none;
        text-align: center;
        transition: transform 0.35s cubic-bezier(0.175,0.885,0.32,1.8), opacity 0.3s;
        opacity: 0;
      }
      #upgrade-message.visible {
        transform: translate(-50%,-50%) scale(1.0);
        opacity: 1;
      }
      #upgrade-title {
        color: #ffe066;
        font-family: 'Arial Black', sans-serif;
        font-size: 36px;
        font-weight: 900;
        letter-spacing: 3px;
        text-shadow: 0 0 24px rgba(255,224,102,0.95), 0 0 48px rgba(255,136,0,0.5);
        white-space: nowrap;
      }
      #upgrade-stats {
        margin-top: 8px;
        color: rgba(255,240,210,0.9);
        font-family: 'Arial Black', sans-serif;
        font-size: 20px;
        letter-spacing: 2px;
        text-shadow: 0 0 10px rgba(255,224,102,0.6);
      }
    `;
    document.head.appendChild(style);

    // Restyle existing #ui div or create it
    let uiDiv = document.getElementById('ui');
    if (!uiDiv) {
      uiDiv = document.createElement('div');
      uiDiv.id = 'ui';
      document.body.appendChild(uiDiv);
    }
    uiDiv.innerHTML = '';

    // Left cluster
    const left = document.createElement('div');
    left.id = 'hud-left';

    this.scoreEl = document.createElement('div');
    this.scoreEl.id = 'score';
    this.scoreEl.textContent = 'SCORE 0';
    left.appendChild(this.scoreEl);

    this.comboEl = document.createElement('div');
    this.comboEl.id = 'combo-display';
    left.appendChild(this.comboEl);

    const barWrap = document.createElement('div');
    barWrap.id = 'combo-bar-wrap';
    this.comboBar = document.createElement('div');
    this.comboBar.id = 'combo-bar';
    barWrap.appendChild(this.comboBar);
    left.appendChild(barWrap);

    // Nozzle tier label + progress-to-next-unlock bar
    this._nozzleTierEl = document.createElement('div');
    this._nozzleTierEl.id = 'nozzle-tier';
    left.appendChild(this._nozzleTierEl);

    const nozzleBarWrap = document.createElement('div');
    nozzleBarWrap.id = 'nozzle-progress-wrap';
    this._nozzleProgressEl = document.createElement('div');
    this._nozzleProgressEl.id = 'nozzle-progress';
    nozzleBarWrap.appendChild(this._nozzleProgressEl);
    left.appendChild(nozzleBarWrap);

    // Nozzle shape (streak-earned) + streak counter
    this._shapeEl = document.createElement('div');
    this._shapeEl.id = 'shape-display';
    left.appendChild(this._shapeEl);

    this._streakEl = document.createElement('div');
    this._streakEl.id = 'streak-display';
    left.appendChild(this._streakEl);

    // Power Jet buildup bar
    this._powerBarWrap = document.createElement('div');
    this._powerBarWrap.id = 'power-bar-wrap';
    this._powerBarEl = document.createElement('div');
    this._powerBarEl.id = 'power-bar';
    this._powerBarWrap.appendChild(this._powerBarEl);
    left.appendChild(this._powerBarWrap);

    // Power Jet label
    this._powerLabelEl = document.createElement('div');
    this._powerLabelEl.id = 'power-label';
    this._powerLabelEl.textContent = '⚡ POWER JET ⚡';
    left.appendChild(this._powerLabelEl);

    // High score
    this._highScoreEl = document.createElement('div');
    this._highScoreEl.id = 'high-score';
    this._highScoreEl.textContent = this.highScore > 0 ? `BEST ${this.highScore.toLocaleString()}` : '';
    left.appendChild(this._highScoreEl);

    uiDiv.appendChild(left);

    // Right cluster
    const right = document.createElement('div');
    right.id = 'hud-right';

    const waveLabel = document.createElement('div');
    waveLabel.id = 'wave-label';
    waveLabel.textContent = 'WAVE';
    right.appendChild(waveLabel);

    this.waveEl = document.createElement('div');
    this.waveEl.id = 'wave-number';
    this.waveEl.textContent = '01';
    right.appendChild(this.waveEl);

    this.pipsEl = document.createElement('div');
    this.pipsEl.id = 'pieces-pips';
    right.appendChild(this.pipsEl);

    uiDiv.appendChild(right);

    // Clean message overlay
    this.cleanEl = document.createElement('div');
    this.cleanEl.id = 'clean-message';
    this.cleanTitle = document.createElement('div');
    this.cleanTitle.id = 'clean-title';
    this.cleanStats = document.createElement('div');
    this.cleanStats.id = 'clean-stats';
    this.cleanEl.appendChild(this.cleanTitle);
    this.cleanEl.appendChild(this.cleanStats);
    document.body.appendChild(this.cleanEl);

    // Power Jet glow overlay
    this._powerGlowEl = document.createElement('div');
    this._powerGlowEl.id = 'power-glow';
    document.body.appendChild(this._powerGlowEl);

    // Upgrade unlocked overlay
    this._upgradeEl = document.createElement('div');
    this._upgradeEl.id = 'upgrade-message';
    this._upgradeTitleEl = document.createElement('div');
    this._upgradeTitleEl.id = 'upgrade-title';
    this._upgradeStatsEl = document.createElement('div');
    this._upgradeStatsEl.id = 'upgrade-stats';
    this._upgradeEl.appendChild(this._upgradeTitleEl);
    this._upgradeEl.appendChild(this._upgradeStatsEl);
    document.body.appendChild(this._upgradeEl);
    this._upgradeHideTimer = null;

    // Title screen
    this._titleEl = document.createElement('div');
    this._titleEl.id = 'title-screen';
    const titleName = document.createElement('div');
    titleName.id = 'title-name';
    titleName.textContent = 'PowerWasher';
    const titlePrompt = document.createElement('div');
    titlePrompt.id = 'title-prompt';
    titlePrompt.textContent = 'Hold to wash';
    this._titleEl.appendChild(titleName);
    this._titleEl.appendChild(titlePrompt);
    document.body.appendChild(this._titleEl);
    this._titleVisible = true;
  }

  startWave(waveNumber, totalPieces) {
    this._waveNumber = waveNumber;
    this._totalPieces = totalPieces;
    this._remaining = totalPieces;
    this._waveStartScore = this.score;
    this._waveStartTime = performance.now();
    this._maxCombo = 0;
    this._hitsThisWave = 0;

    this.waveEl.textContent = String(waveNumber).padStart(2, '0');
    this._rebuildPips(totalPieces);
  }

  _rebuildPips(count) {
    this.pipsEl.innerHTML = '';
    const show = Math.min(count, 40); // cap visual pips at 40
    for (let i = 0; i < show; i++) {
      const pip = document.createElement('div');
      pip.className = 'pip';
      this.pipsEl.appendChild(pip);
    }
  }

  clearPip() {
    this._remaining = Math.max(0, this._remaining - 1);
    this._hitsThisWave++;
    // Mark the last uncleared pip
    const pips = this.pipsEl.querySelectorAll('.pip:not(.cleared)');
    if (pips.length > 0) pips[pips.length - 1].classList.add('cleared');
  }

  update(delta) {
    let powerJetStarted = false, powerJetEnded = false;

    if (this.combo > 0) {
      this._comboTimer -= delta;
      const frac = Math.max(0, this._comboTimer / this._comboWindow);
      this.comboBar.style.width = (frac * 100) + '%';
      const colors = ['#7fdcff','#7fdcff','#aaff44','#ffdd44','#ff8800','#ff4400','#ff44cc','#ff44cc','#ffffff'];
      this.comboBar.style.background = colors[Math.min(this.multiplier, colors.length - 1)];
      if (this._comboTimer <= 0) this._resetCombo();
    }

    // Power Jet buildup / active
    if (this._powerActive) {
      this._powerTimer -= delta;
      this._powerTime  += delta;
      if (this._powerTimer <= 0) {
        this._powerActive = false;
        this._powerBuildup = 0;
        this._powerBarEl.style.width = '0%';
        this._powerBarWrap.classList.remove('visible');
        this._powerLabelEl.classList.remove('visible');
        this._powerGlowEl.style.opacity = '0';
        powerJetEnded = true;
      } else {
        // Animate screen-edge glow with cycling hue
        const hue = (this._powerTime * 60) % 360;
        const intensity = Math.min(1, this._powerTimer / 1.0);
        this._powerGlowEl.style.opacity = String(intensity * 0.85);
        this._powerGlowEl.style.boxShadow =
          `inset 0 0 120px hsla(${hue}, 100%, 60%, 0.55),` +
          `inset 0 0 60px hsla(${(hue + 120) % 360}, 100%, 60%, 0.35)`;
      }
    } else if (this.multiplier >= 8) {
      this._powerBuildup += delta;
      this._powerBarWrap.classList.add('visible');
      const prog = Math.min(1, this._powerBuildup / this.POWER_THRESHOLD);
      this._powerBarEl.style.width = (prog * 100) + '%';
      if (this._powerBuildup >= this.POWER_THRESHOLD) {
        this._powerActive = true;
        this._powerTimer  = this.POWER_DURATION;
        this._powerTime   = 0;
        this._powerBarWrap.classList.remove('visible');
        this._powerLabelEl.classList.add('visible');
        this._powerGlowEl.style.opacity = '0.85';
        powerJetStarted = true;
      }
    } else {
      if (this._powerBuildup > 0) {
        this._powerBuildup = Math.max(0, this._powerBuildup - delta * 1.5);
        const prog = Math.min(1, this._powerBuildup / this.POWER_THRESHOLD);
        this._powerBarEl.style.width = (prog * 100) + '%';
        if (this._powerBuildup === 0) this._powerBarWrap.classList.remove('visible');
      }
    }

    const diff = this.score - this._displayScore;
    if (Math.abs(diff) > 0.5) {
      this._displayScore += diff * Math.min(1, delta * 12);
      this.scoreEl.textContent = 'SCORE ' + Math.round(this._displayScore);
    }

    return { powerJetStarted, powerJetEnded };
  }

  get powerActive() { return this._powerActive; }

  hit() {
    this.combo++;
    this._comboTimer = this._comboWindow;
    this.multiplier = Math.min(8, 1 + Math.floor(this.combo / 3));
    if (this.multiplier > this._maxCombo) this._maxCombo = this.multiplier;

    if (this.multiplier > 1) {
      this.comboEl.style.opacity = '1';
      this.comboEl.textContent = '×' + this.multiplier + ' COMBO';
      const colors = ['','','#aaff44','#ffdd44','#ff8800','#ff4400','#ff44cc','#ff44cc','#ff44cc'];
      this.comboEl.style.color = colors[Math.min(this.multiplier, colors.length - 1)] || '#7fdcff';
      this.comboEl.style.textShadow = `0 0 12px ${this.comboEl.style.color}`;
    }
    return this.multiplier;
  }

  addPoints(basePoints, multiplier) {
    const earned = basePoints * multiplier;
    this.score += earned;
    this.scoreEl.classList.remove('pulse');
    void this.scoreEl.offsetWidth;
    this.scoreEl.classList.add('pulse');
    setTimeout(() => this.scoreEl.classList.remove('pulse'), 150);
    return earned;
  }

  _resetCombo() {
    this.combo = 0;
    this.multiplier = 1;
    this._comboTimer = 0;
    this.comboEl.style.opacity = '0';
    this.comboBar.style.width = '0%';
    if (!this._powerActive) this._powerBuildup = 0;
  }

  // Read-only snapshot of this wave's performance, for star-rating computation.
  getWaveStats() {
    return {
      waveScore: this.score - this._waveStartScore,
      elapsed: (performance.now() - this._waveStartTime) / 1000,
      maxCombo: this._maxCombo,
    };
  }

  // levelName: current LEVEL_THEMES entry's name; rating: streak.computeStars()
  // result; streakEvent: streak.advanceStreak() event, for streak framing.
  showCleanMessage(levelName, rating, streakEvent) {
    const elapsed = ((performance.now() - this._waveStartTime) / 1000).toFixed(1);
    const waveScore = this.score - this._waveStartScore;

    // Save best scores
    let newBest = false;
    if (this.score > this.highScore) {
      this.highScore = this.score;
      localStorage.setItem('pw_highScore', String(this.highScore));
      newBest = true;
    }
    if (this._waveNumber > this.highWave) {
      this.highWave = this._waveNumber;
      localStorage.setItem('pw_highWave', String(this.highWave));
    }
    this._highScoreEl.textContent = this.highScore > 0 ? `BEST ${this.highScore.toLocaleString()}` : '';

    this.cleanTitle.textContent = newBest ? 'NEW BEST!' : 'SURFACE CLEAN!';

    let statsHtml =
      `${levelName ? levelName + ' &nbsp;·&nbsp; ' : ''}WAVE ${this._waveNumber} &nbsp;·&nbsp; +${waveScore.toLocaleString()} PTS<br>` +
      `TIME ${elapsed}s &nbsp;·&nbsp; MAX COMBO ×${this._maxCombo}`;

    if (rating) {
      const stars = '★'.repeat(rating.stars) + '☆'.repeat(3 - rating.stars);
      statsHtml += `<br><span class="clean-stars">${stars}</span>`;
      if (rating.nearMiss) {
        const nm = rating.nearMiss;
        statsHtml += nm.axis === 'three-star'
          ? `<br><span class="clean-near-miss">So close to 3★ — needed ${nm.parScore.toLocaleString()} pts or ×8 combo</span>`
          : `<br><span class="clean-near-miss">So close to 2★ — needed ${nm.parTime.toFixed(0)}s or ×6 combo</span>`;
      }
    }
    if (streakEvent) {
      statsHtml += `<br><span class="clean-streak">${this._describeStreakEvent(streakEvent)}</span>`;
    }
    this.cleanStats.innerHTML = statsHtml;
    requestAnimationFrame(() => this.cleanEl.classList.add('visible'));
  }

  _describeStreakEvent(event) {
    switch (event.type) {
      case 'shape-gained':
        return `🔥 STREAK ${event.streakCount} — ${event.shape.icon} ${event.shape.name.toUpperCase()} UNLOCKED!`;
      case 'streak-continued':
        return `🔥 STREAK ${event.streakCount}${event.shieldGained ? ' — SHIELD EARNED 🛡️' : ''}`;
      case 'shield-saved':
        return `🛡️ STREAK SHIELD USED — streak survives!`;
      case 'demoted':
        return `Streak lost — ${event.shape.icon} ${event.shape.name.toUpperCase()} retained. Win it back!`;
      default:
        return '';
    }
  }

  endPowerJetUI() {
    this._powerActive  = false;
    this._powerTimer   = 0;
    this._powerBuildup = 0;
    this._powerLabelEl.classList.remove('visible');
    this._powerBarWrap.classList.remove('visible');
    this._powerGlowEl.style.opacity = '0';
  }

  hideCleanMessage() {
    this.cleanEl.classList.remove('visible');
  }

  // tier: current NOZZLE_TIERS entry (see progression.js)
  setNozzleTier(tier) {
    this._nozzleTierEl.textContent = `${tier.icon} ${tier.name.toUpperCase()}`;
  }

  // fraction: 0..1 progress toward the next tier (1 if already maxed)
  setNozzleProgress(fraction) {
    this._nozzleProgressEl.style.width = (fraction * 100) + '%';
  }

  // shape: current NOZZLE_SHAPES entry (see progression.js); streakCount: current streak
  setShapeDisplay(shape, streakCount) {
    this._shapeEl.textContent = `${shape.icon} ${shape.name.toUpperCase()}`;
    this._streakEl.textContent = streakCount > 0 ? `🔥 STREAK ${streakCount}` : '';
  }

  showUpgradeBanner(tier) {
    this._upgradeTitleEl.textContent = 'NOZZLE UPGRADED!';
    this._upgradeStatsEl.innerHTML = `${tier.icon} ${tier.name.toUpperCase()}`;
    this._upgradeEl.classList.add('visible');
    clearTimeout(this._upgradeHideTimer);
    this._upgradeHideTimer = setTimeout(() => this._upgradeEl.classList.remove('visible'), 2500);
  }

  hideTitle() {
    if (!this._titleVisible) return;
    this._titleVisible = false;
    this._titleEl.classList.add('hidden');
    setTimeout(() => { if (this._titleEl.parentNode) this._titleEl.parentNode.removeChild(this._titleEl); }, 700);
  }
}
