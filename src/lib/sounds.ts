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

export function playPowerBreakaway(mode: 'deep' | 'fast') {
  if (mode === 'deep') {
    // Deep resonant bass drop + crystalline violet chord shimmer
    playTone(115, 0.34, 'triangle', 0.085, 48);
    playTone(220, 0.28, 'sine', 0.055, 165);
    setTimeout(() => playTone(392, 0.24, 'triangle', 0.06, 523.25), 40);
    setTimeout(() => playTone(587.33, 0.3, 'sine', 0.055, 784), 90);
  } else {
    // Crisp electric turbo sweep + sparkling cyan ping
    playTone(320, 0.16, 'sawtooth', 0.04, 960);
    playTone(480, 0.22, 'triangle', 0.065, 1180);
    setTimeout(() => playTone(1046.5, 0.24, 'sine', 0.06, 1568), 55);
  }
}

export function playPowerSnapBack() {
  playTone(260, 0.09, 'sine', 0.045, 160);
}

