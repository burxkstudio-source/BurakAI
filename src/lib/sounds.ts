let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AC =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playTone(
  freq: number,
  duration = 0.09,
  type: OscillatorType = 'sine',
  volume = 0.07,
  endFreq?: number
) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
  }
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration);
}

export function playStarCharge(step = 1) {
  const base = 320 + step * 110;
  playTone(base, 0.14, 'triangle', 0.08, base * 1.35);
}

export function playRarityReveal(tier: 'common' | 'rare' | 'legendary') {
  if (tier === 'legendary') {
    playTone(220, 0.28, 'sawtooth', 0.05, 440);
    setTimeout(() => playTone(523.25, 0.18, 'triangle', 0.09, 784), 80);
    setTimeout(() => playTone(784, 0.28, 'sine', 0.09, 1046.5), 180);
    setTimeout(() => playTone(1046.5, 0.42, 'triangle', 0.08, 1568), 290);
  } else if (tier === 'rare') {
    playTone(440, 0.12, 'triangle', 0.08, 659);
    setTimeout(() => playTone(659, 0.18, 'sine', 0.08, 880), 90);
    setTimeout(() => playTone(880, 0.25, 'triangle', 0.07, 1174), 190);
  } else {
    playTone(523.25, 0.1, 'sine', 0.07, 659);
    setTimeout(() => playTone(659, 0.16, 'triangle', 0.07, 784), 80);
  }
}

export function playCoinReward() {
  playTone(784, 0.08, 'sine', 0.07, 1046);
  setTimeout(() => playTone(1046, 0.14, 'sine', 0.07, 1318), 65);
}

export function playSoftClick() {
  playTone(520, 0.035, 'sine', 0.035, 380);
}
