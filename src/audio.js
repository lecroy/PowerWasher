let ctx = null;
let sprayGain = null;
let spraySource = null;
let masterGain = null;
let powerGain = null;
let powerInterval = null;
let _powerIdx = 0;
const POWER_NOTES = [523, 659, 784, 1047, 1319, 1047, 784, 659]; // C5-E5-G5-C6-E6 arp loop

function getCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = ctx.createGain();
    masterGain.gain.value = 0.7;
    masterGain.connect(ctx.destination);
  }
  return ctx;
}

function makeNoise(ac, durationSec) {
  const bufLen = ac.sampleRate * durationSec;
  const buf = ac.createBuffer(1, bufLen, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

export function initAudio() {
  // Called on first pointerdown — unlocks AudioContext
  const ac = getCtx();
  if (ac.state === 'suspended') ac.resume();

  // Build spray loop: white noise → bandpass ~2.5kHz → gain (start at 0)
  const noiseBuf = makeNoise(ac, 2);
  spraySource = ac.createBufferSource();
  spraySource.buffer = noiseBuf;
  spraySource.loop = true;

  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2500;
  bp.Q.value = 0.8;

  const hp = ac.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 800;

  sprayGain = ac.createGain();
  sprayGain.gain.value = 0;

  spraySource.connect(bp).connect(hp).connect(sprayGain).connect(masterGain);
  spraySource.start();
}

export function setSprayActive(active) {
  if (!sprayGain) return;
  const ac = getCtx();
  const now = ac.currentTime;
  sprayGain.gain.cancelScheduledValues(now);
  if (active) {
    sprayGain.gain.setTargetAtTime(0.35, now, 0.04);
  } else {
    sprayGain.gain.setTargetAtTime(0, now, 0.08);
  }
}

export function playImpact(sizeClass) {
  const ac = getCtx();
  const now = ac.currentTime;

  // Short noise burst
  const dur = sizeClass === 'large' ? 0.12 : 0.07;
  const noiseBuf = makeNoise(ac, dur + 0.05);
  const src = ac.createBufferSource();
  src.buffer = noiseBuf;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;

  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = sizeClass === 'large' ? 1200 : 2200;

  const g = ac.createGain();
  g.gain.setValueAtTime(sizeClass === 'large' ? 0.7 : 0.45, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + dur);

  // Pitch sine drop
  const osc = ac.createOscillator();
  const oscGain = ac.createGain();
  osc.frequency.setValueAtTime(sizeClass === 'large' ? 320 : 450, now);
  osc.frequency.exponentialRampToValueAtTime(80, now + dur * 1.2);
  oscGain.gain.setValueAtTime(sizeClass === 'large' ? 0.25 : 0.15, now);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + dur * 1.2);
  osc.connect(oscGain).connect(masterGain);
  osc.start(now);
  osc.stop(now + dur * 1.2);

  src.connect(lp).connect(g).connect(masterGain);
  src.start(now);
  src.stop(now + dur + 0.05);
}

export function playComboTierUp(tier) {
  const ac = getCtx();
  const now = ac.currentTime;
  // Rising sine blip, pitch scales with tier
  const baseFreq = 440 * Math.pow(1.2, tier - 2);
  const osc = ac.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(baseFreq, now);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.5, now + 0.12);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.18, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
  osc.connect(g).connect(masterGain);
  osc.start(now);
  osc.stop(now + 0.2);
}

export function startPowerJetMusic() {
  const ac = getCtx();
  stopPowerJetMusic();

  powerGain = ac.createGain();
  powerGain.gain.setValueAtTime(0, ac.currentTime);
  powerGain.gain.linearRampToValueAtTime(0.25, ac.currentTime + 0.3);
  powerGain.connect(masterGain);

  _powerIdx = 0;
  powerInterval = setInterval(() => {
    if (!powerGain) return;
    const t = ac.currentTime;
    const freq = POWER_NOTES[_powerIdx % POWER_NOTES.length];
    _powerIdx++;
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.015, t + 0.08);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    osc.connect(g).connect(powerGain);
    osc.start(t);
    osc.stop(t + 0.2);
  }, 95);
}

export function stopPowerJetMusic() {
  if (powerInterval) { clearInterval(powerInterval); powerInterval = null; }
  if (powerGain) {
    const ac = getCtx();
    powerGain.gain.setTargetAtTime(0, ac.currentTime, 0.15);
    powerGain = null;
  }
}

export function playUpgradeChime() {
  const ac = getCtx();
  const notes = [659, 880, 1175]; // E5 A5 D6 — bright ascending chime
  notes.forEach((freq, i) => {
    const t = ac.currentTime + i * 0.08;
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(g).connect(masterGain);
    osc.start(t);
    osc.stop(t + 0.35);
  });
}

export function playCleanFanfare() {
  const ac = getCtx();
  const notes = [523, 659, 784, 1047]; // C5 E5 G5 C6
  notes.forEach((freq, i) => {
    const t = ac.currentTime + i * 0.12;
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    osc.connect(g).connect(masterGain);
    osc.start(t);
    osc.stop(t + 0.4);
  });
}
