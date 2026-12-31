import {useCallback, useEffect, useRef, useState} from 'react';
import {Mic, MicOff, PhoneOff, Radio, Send, Volume2, X} from 'lucide-react';
import type {AppSettings, BanInfo} from '../types';
import {COIN_COSTS} from '../types';
import {FAST_MODEL_ORDER} from '../lib/modelModes';

interface LiveSphereModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  coins?: number;
  onBalanceChange?: (coins: number) => void;
  authToken: string;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
}

type SphereState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';

const PRESET_VOICES = [
  {id: 'Zephyr', label: 'Zephyr (Doğal)'},
  {id: 'Puck', label: 'Puck (Enerjik)'},
  {id: 'Kore', label: 'Kore (Sakin)'},
  {id: 'Charon', label: 'Charon (Derin)'},
  {id: 'Fenrir', label: 'Fenrir (Güçlü)'},
];

function floatTo16BitPCMBase64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64PCMToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(bytes.byteLength / 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return samples;
}

function downsampleTo16k(buffer: Float32Array, inputSampleRate: number): Float32Array {
  const targetRate = 16000;
  if (!inputSampleRate || inputSampleRate === targetRate) return buffer;
  if (inputSampleRate < targetRate) return buffer;
  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(buffer.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(buffer.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

export function LiveSphereModal({
  open,
  onClose,
  settings,
  coins,
  onBalanceChange,
  authToken,
  onBanned,
  onUnauthorized,
}: LiveSphereModalProps) {
  const [mode, setMode] = useState<'live' | 'pool'>('live');
  const [voice, setVoice] = useState('Zephyr');
  const [state, setState] = useState<SphereState>('idle');
  const [muted, setMuted] = useState(false);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantTranscript, setAssistantTranscript] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quickPrompt, setQuickPrompt] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const energyRef = useRef(0.08);
  const stateRef = useRef<SphereState>('idle');
  const mutedRef = useRef(false);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);

  const recognitionRef = useRef<{stop: () => void} | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const silenceMonitorRef = useRef<number | null>(null);
  const recorderCancelledRef = useRef(false);
  const poolHistoryRef = useRef<Array<{role: 'user' | 'assistant'; content: string}>>([]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const stopAllAudio = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
  }, []);

  const cleanupConnections = useCallback(() => {
    stopAllAudio();
    if (silenceMonitorRef.current !== null) {
      window.clearInterval(silenceMonitorRef.current);
      silenceMonitorRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      recorderCancelledRef.current = true;
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    recordedChunksRef.current = [];
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
        processorRef.current.onaudioprocess = null;
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    analyserRef.current = null;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [stopAllAudio]);

  // Luminous Porcelain Cobalt Particle Sphere
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 340;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    ctx.scale(dpr, dpr);

    const count = 200;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const points = Array.from({length: count}, (_, i) => {
      const y = 1 - (i / (count - 1)) * 2;
      const radiusAtY = Math.sqrt(1 - y * y);
      const theta = goldenAngle * i;
      return {
        x: Math.cos(theta) * radiusAtY,
        y,
        z: Math.sin(theta) * radiusAtY,
        phase: Math.random() * Math.PI * 2,
      };
    });

    const freqData = new Uint8Array(64);
    let animId = 0;
    let t = 0;

    const render = () => {
      t += 0.015;
      let targetEnergy = 0.06;

      if (analyserRef.current && !mutedRef.current) {
        analyserRef.current.getByteFrequencyData(freqData);
        let sum = 0;
        for (let i = 0; i < freqData.length; i++) sum += freqData[i];
        targetEnergy = Math.min(1, sum / (freqData.length * 140));
      } else if (stateRef.current === 'speaking') {
        targetEnergy = 0.44 + Math.sin(t * 7.5) * 0.18 + Math.cos(t * 4.2) * 0.12;
      } else if (stateRef.current === 'thinking' || stateRef.current === 'connecting') {
        targetEnergy = 0.25 + Math.sin(t * 5) * 0.1;
      } else if (stateRef.current === 'listening') {
        targetEnergy = 0.14 + Math.sin(t * 2.5) * 0.05;
      }

      energyRef.current += (targetEnergy - energyRef.current) * 0.14;
      const e = energyRef.current;

      ctx.clearRect(0, 0, size, size);
      const cx = size / 2;
      const cy = size / 2;

      const palette =
        stateRef.current === 'speaking'
          ? {
              core: 'rgba(14,165,233,',
              glow: 'rgba(139,92,246,',
              dot: '#0284C7',
              innerA: '#E0F2FE',
              innerB: '#38BDF8',
              innerC: '#2563EB',
              innerD: '#6D28D9',
            }
          : stateRef.current === 'listening'
            ? {
                core: 'rgba(37,99,235,',
                glow: 'rgba(124,58,237,',
                dot: '#2563EB',
                innerA: '#DBEAFE',
                innerB: '#60A5FA',
                innerC: '#2563EB',
                innerD: '#4F46E5',
              }
            : stateRef.current === 'thinking' || stateRef.current === 'connecting'
              ? {
                  core: 'rgba(124,58,237,',
                  glow: 'rgba(14,165,233,',
                  dot: '#7C3AED',
                  innerA: '#EDE9FE',
                  innerB: '#A78BFA',
                  innerC: '#6366F1',
                  innerD: '#0284C7',
                }
              : stateRef.current === 'error'
                ? {
                    core: 'rgba(225,29,72,',
                    glow: 'rgba(244,63,94,',
                    dot: '#E11D48',
                    innerA: '#FFE4E6',
                    innerB: '#FB7185',
                    innerC: '#E11D48',
                    innerD: '#9F1239',
                  }
                : {
                    core: 'rgba(56,189,248,',
                    glow: 'rgba(139,92,246,',
                    dot: '#3B82F6',
                    innerA: '#F0F9FF',
                    innerB: '#7DD3FC',
                    innerC: '#3B82F6',
                    innerD: '#6366F1',
                  };

      // Atmospheric ambient glow halo
      const halo = ctx.createRadialGradient(cx, cy, 24, cx, cy, 152 + e * 24);
      halo.addColorStop(0, `${palette.core}${0.24 + e * 0.22})`);
      halo.addColorStop(0.5, `${palette.glow}${0.12 + e * 0.14})`);
      halo.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, 168, 0, Math.PI * 2);
      ctx.fill();

      const baseR = 80 + e * 22;

      // Helper to draw orbital satellite particles behind or in front of sphere
      const orbitalSatellites = [
        {rx: 126 + e * 14, ry: 38 + e * 8, tilt: 0.36, speed: 0.72, phase: 0, size: 3.6, color: '#0EA5E9'},
        {rx: 126 + e * 14, ry: 38 + e * 8, tilt: 0.36, speed: 0.72, phase: Math.PI, size: 2.8, color: '#7C3AED'},
        {rx: 118 + e * 12, ry: 52 + e * 10, tilt: -0.48, speed: -0.58, phase: 1.1, size: 3.2, color: '#2563EB'},
        {rx: 118 + e * 12, ry: 52 + e * 10, tilt: -0.48, speed: -0.58, phase: 4.2, size: 2.4, color: '#38BDF8'},
        {rx: 108 + e * 10, ry: 74 + e * 8, tilt: 1.18, speed: 0.48, phase: 2.2, size: 2.6, color: '#8B5CF6'},
      ];

      const drawSatellites = (front: boolean) => {
        for (const sat of orbitalSatellites) {
          const ang = t * sat.speed + sat.phase;
          const depth = Math.sin(ang);
          if (front ? depth < 0 : depth >= 0) continue;
          const lx = Math.cos(ang) * sat.rx;
          const ly = depth * sat.ry;
          const sx = cx + lx * Math.cos(sat.tilt) - ly * Math.sin(sat.tilt);
          const sy = cy + lx * Math.sin(sat.tilt) + ly * Math.cos(sat.tilt);
          const sR = sat.size * (0.72 + (depth + 1) * 0.25);

          ctx.save();
          ctx.globalAlpha = front ? 0.92 : 0.36;
          const pGlow = ctx.createRadialGradient(sx, sy, 0, sx, sy, sR * 3.1);
          pGlow.addColorStop(0, sat.color);
          pGlow.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = pGlow;
          ctx.beginPath();
          ctx.arc(sx, sy, sR * 3.1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(sx, sy, sR * 0.62, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      };

      // Back orbital rings & back particles
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = `${palette.core}${0.26 + e * 0.22})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(0, 0, 126 + e * 14, 38 + e * 8, 0.36, Math.PI, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `${palette.glow}${0.24 + e * 0.2})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, 118 + e * 12, 52 + e * 10, -0.48, Math.PI, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      drawSatellites(false);

      // 3D Shaded Living AI Orb Glass Core
      const coreGrad = ctx.createRadialGradient(
        cx - baseR * 0.3,
        cy - baseR * 0.34,
        baseR * 0.08,
        cx,
        cy,
        baseR * 0.96
      );
      coreGrad.addColorStop(0, palette.innerA);
      coreGrad.addColorStop(0.28, palette.innerB);
      coreGrad.addColorStop(0.66, palette.innerC);
      coreGrad.addColorStop(1, palette.innerD);

      ctx.save();
      ctx.globalAlpha = 0.26 + e * 0.14;
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 0.92, 0, Math.PI * 2);
      ctx.fill();

      // Inner rim specular highlight
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 0.91, -Math.PI * 0.85, -Math.PI * 0.25);
      ctx.stroke();
      ctx.restore();

      // 3D Fibonacci neural particle shell
      const rotY = t * (0.48 + e * 0.95);
      const rotX = Math.sin(t * 0.38) * 0.32;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const wobble = Math.sin(t * 4.5 + p.phase) * e * 15;
        const r = baseR + wobble;

        const x1 = p.x * cosY - p.z * sinY;
        const z1 = p.x * sinY + p.z * cosY;
        const y2 = p.y * cosX - z1 * sinX;
        const z2 = p.y * sinX + z1 * cosX;

        const depth = (z2 + 1.25) / 2.25;
        const px = cx + x1 * r;
        const py = cy + y2 * r;
        const dotSize = 1.15 + depth * (1.85 + e * 1.45);

        ctx.globalAlpha = Math.max(0.18, Math.min(0.95, depth * 0.88 + e * 0.2));
        ctx.fillStyle = i % 5 === 0 ? '#7C3AED' : palette.dot;
        ctx.beginPath();
        ctx.arc(px, py, dotSize, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Front orbital ring arcs & front glowing satellites
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = `${palette.core}${0.4 + e * 0.25})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(0, 0, 126 + e * 14, 38 + e * 8, 0.36, 0, Math.PI);
      ctx.stroke();
      ctx.strokeStyle = `${palette.glow}${0.34 + e * 0.22})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, 118 + e * 12, 52 + e * 10, -0.48, 0, Math.PI);
      ctx.stroke();
      ctx.restore();
      drawSatellites(true);

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [open]);

  const startLiveApi = useCallback(async () => {
    cleanupConnections();
    setErrorMsg(null);
    setUserTranscript('');
    setAssistantTranscript('');

    if (typeof coins === 'number' && coins < COIN_COSTS.voice) {
      setErrorMsg(`Yetersiz Coin! Sesli sohbet için en az ${COIN_COSTS.voice} Coin gerekiyor.`);
      stateRef.current = 'error';
      setState('error');
      return;
    }

    stateRef.current = 'connecting';
    setState('connecting');

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('NO_MEDIA');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      const inputCtx = new AudioCtx({sampleRate: 16000});
      const outputCtx = new AudioCtx({sampleRate: 24000});
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;

      // Ensure Safari / mobile AudioContexts wake up on user gesture
      await inputCtx.resume().catch(() => {});
      await outputCtx.resume().catch(() => {});
      nextStartTimeRef.current = outputCtx.currentTime;

      const source = inputCtx.createMediaStreamSource(stream);
      const analyser = inputCtx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      analyserRef.current = analyser;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(
        `${proto}//${window.location.host}/live?voice=${encodeURIComponent(voice)}`
      );
      wsRef.current = ws;

      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (e) => {
        if (mutedRef.current || ws.readyState !== WebSocket.OPEN) return;
        const raw = e.inputBuffer.getChannelData(0);
        const resampled = downsampleTo16k(raw, inputCtx.sampleRate);
        const base64 = floatTo16BitPCMBase64(resampled);
        ws.send(JSON.stringify({audio: base64}));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            audio?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            interrupted?: boolean;
            turnComplete?: boolean;
            coins?: number;
            error?: string;
            banned?: boolean;
            ban?: BanInfo;
          };

          if (typeof msg.coins === 'number' && Number.isFinite(msg.coins)) {
            onBalanceChange?.(msg.coins);
          }
          if (msg.ready) {
            stateRef.current = 'listening';
            setState('listening');
          } else if (msg.inputTranscript) {
            setUserTranscript(msg.inputTranscript);
          } else if (msg.outputTranscript) {
            setAssistantTranscript((prev) => prev + msg.outputTranscript);
          } else if (msg.audio && outputCtxRef.current) {
            stateRef.current = 'speaking';
            setState('speaking');
            const ctx = outputCtxRef.current;
            if (ctx.state === 'suspended') {
              ctx.resume().catch(() => {});
            }
            const samples = base64PCMToFloat32(msg.audio);
            const buffer = ctx.createBuffer(1, samples.length, 24000);
            buffer.getChannelData(0).set(samples);
            const bufSrc = ctx.createBufferSource();
            bufSrc.buffer = buffer;
            bufSrc.connect(ctx.destination);

            const startAt = Math.max(ctx.currentTime + 0.02, nextStartTimeRef.current);
            bufSrc.start(startAt);
            nextStartTimeRef.current = startAt + buffer.duration;
            activeSourcesRef.current.push(bufSrc);

            bufSrc.onended = () => {
              activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== bufSrc);
              if (activeSourcesRef.current.length === 0 && stateRef.current === 'speaking') {
                stateRef.current = 'listening';
                setState('listening');
              }
            };
          } else if (msg.interrupted) {
            stopAllAudio();
            stateRef.current = 'listening';
            setState('listening');
          } else if (msg.turnComplete) {
            if (activeSourcesRef.current.length === 0) {
              stateRef.current = 'listening';
              setState('listening');
            }
          } else if (msg.error) {
            if (msg.banned && msg.ban) {
              cleanupConnections();
              onClose();
              onBanned(msg.ban);
              return;
            }
            stateRef.current = 'error';
            setErrorMsg(msg.error);
            setState('error');
          }
        } catch {
          // ignore
        }
      };

      ws.onerror = () => {
        stateRef.current = 'error';
        setErrorMsg('Canlı ses soketine bağlanılamadı. Hızlı Ses (Havuz) moduna geçebilirsin.');
        setState('error');
      };

      ws.onclose = () => {
        if (stateRef.current !== 'error' && stateRef.current !== 'idle') {
          stateRef.current = 'idle';
          setState('idle');
        }
      };
    } catch (err) {
      stateRef.current = 'error';
      if (err instanceof Error && err.message === 'NO_MEDIA') {
        setErrorMsg('Bu tarayıcı mikrofon erişimini desteklemiyor. Hızlı Ses modunda yazarak konuşabilirsin.');
      } else {
        setErrorMsg('Mikrofon izni alınamadı. Tarayıcı izinlerini kontrol edip tekrar dene.');
      }
      setState('error');
    }
  }, [cleanupConnections, coins, onBalanceChange, onBanned, onClose, stopAllAudio, voice]);

  const askViaPoolVoice = useCallback(
    async (spokenText: string) => {
      if (!spokenText.trim()) return;
      if (typeof coins === 'number' && coins < 0.5) {
        setErrorMsg('Yetersiz Coin! Sesli yanıt için en az 0.5 Coin gerekiyor.');
        stateRef.current = 'error';
        setState('error');
        return;
      }

      setErrorMsg(null);
      setUserTranscript(spokenText);
      setAssistantTranscript('');
      stateRef.current = 'thinking';
      setState('thinking');

      const messages = [
        ...poolHistoryRef.current.slice(-8),
        {role: 'user' as const, content: spokenText},
      ];

      try {
        const res = await fetch('/api/chat/stream', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            messages,
            systemInstruction:
              'Sen Canlı Küre sesli asistanısın. Yanıtlarını sesli okunmaya uygun, kısa (1-3 cümle), akıcı ve samimi Türkçe olarak ver. Markdown işareti kullanma.',
            preferredOrder: FAST_MODEL_ORDER,
            strictOrder: true,
            autoFailover: true,
          }),
        });
        if (!res.ok || !res.body) {
          if (res.status === 405) {
            const isStaticShared = window.location.host.startsWith('ais-pre-');
            throw new Error(
              isStaticShared
                ? `Paylaşılan önizleme (${window.location.host}) POST isteklerini kabul etmiyor (405). Canlı Dev bağlantısından deneyin.`
                : `Sunucu /api/chat/stream için POST isteğini reddetti (405 · ${window.location.host}). Canlı Node.js sunucusu açık olan bağlantıyı kullanın.`
            );
          }
          const errData = (await res.json().catch(() => ({}))) as {
            error?: string;
            coins?: number;
            banned?: boolean;
            ban?: BanInfo;
          };
          if (typeof errData.coins === 'number' && Number.isFinite(errData.coins)) {
            onBalanceChange?.(errData.coins);
          }
          if (res.status === 403 && errData.banned && errData.ban) {
            cleanupConnections();
            onClose();
            onBanned(errData.ban);
            return;
          }
          if (res.status === 401) {
            cleanupConnections();
            onClose();
            onUnauthorized();
            return;
          }
          throw new Error(errData.error || 'Ses yanıtı alınamadı.');
        }

        const headerCoinsRaw = res.headers.get('X-Burak-Remaining-Coins');
        const headerCoins = headerCoinsRaw !== null ? Number(headerCoinsRaw) : NaN;
        if (Number.isFinite(headerCoins) && headerCoins >= 0) {
          onBalanceChange?.(headerCoins);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';
        let currentEvent = '';

        while (true) {
          const {done, value} = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, {stream: true});
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const raw of lines) {
            const line = raw.trimEnd();
            if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) {
              try {
                const payload = JSON.parse(line.slice(5).trim()) as {
                  text?: string;
                  message?: string;
                  coins?: number;
                };
                if (typeof payload.coins === 'number' && Number.isFinite(payload.coins)) {
                  onBalanceChange?.(payload.coins);
                }
                if (currentEvent === 'delta' && payload.text) {
                  fullText += payload.text;
                  setAssistantTranscript(fullText);
                } else if (currentEvent === 'error') {
                  throw new Error(payload.message || 'Hata oluştu.');
                }
              } catch {
                // ignore
              }
            }
          }
        }

        poolHistoryRef.current = [...messages, {role: 'assistant', content: fullText}];
        if ('speechSynthesis' in window && fullText.trim()) {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(fullText.replace(/[*_`#]/g, ''));
          utter.lang = 'tr-TR';
          utter.rate = 1.04;
          utter.onstart = () => {
            stateRef.current = 'speaking';
            setState('speaking');
          };
          utter.onend = () => {
            stateRef.current = 'idle';
            setState('idle');
          };
          utter.onerror = () => {
            stateRef.current = 'idle';
            setState('idle');
          };
          window.speechSynthesis.speak(utter);
        } else {
          stateRef.current = 'idle';
          setState('idle');
        }
      } catch (err) {
        stateRef.current = 'error';
        setErrorMsg(err instanceof Error ? err.message : 'Bağlantı hatası');
        setState('error');
      }
    },
    [authToken, cleanupConnections, coins, onBalanceChange, onBanned, onClose, onUnauthorized]
  );

  const startBrowserSpeechFallback = useCallback(() => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (e: {results: ArrayLike<{0: {transcript: string}; isFinal: boolean}>}) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (e: {results: ArrayLike<{0: {transcript: string}; isFinal: boolean}>}) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
    };

    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setErrorMsg('Tarayıcı ses tanımayı desteklemiyor. Aşağıdan yazarak konuşabilirsin.');
      stateRef.current = 'error';
      setState('error');
      return;
    }

    const rec = new SR();
    rec.lang = 'tr-TR';
    rec.continuous = false;
    rec.interimResults = true;
    let finalText = '';

    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) {
        text += e.results[i][0].transcript;
      }
      finalText = text;
      setUserTranscript(text);
    };
    rec.onend = () => {
      if (finalText.trim()) {
        askViaPoolVoice(finalText.trim());
      } else {
        stateRef.current = 'idle';
        setState('idle');
      }
    };
    rec.onerror = () => {
      setErrorMsg('Mikrofon dinlenemedi.');
      stateRef.current = 'error';
      setState('error');
    };

    recognitionRef.current = rec;
    stateRef.current = 'listening';
    setState('listening');
    rec.start();
  }, [askViaPoolVoice]);

  const finishPoolRecording = useCallback(() => {
    if (silenceMonitorRef.current !== null) {
      window.clearInterval(silenceMonitorRef.current);
      silenceMonitorRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      recorderCancelledRef.current = false;
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    } else if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
  }, []);

  const startPoolListening = useCallback(async () => {
    cleanupConnections();
    setErrorMsg(null);
    setUserTranscript('');

    if (typeof coins === 'number' && coins < COIN_COSTS.voice) {
      setErrorMsg(`Yetersiz Coin! Sesli yanıt için en az ${COIN_COSTS.voice} Coin gerekiyor.`);
      stateRef.current = 'error';
      setState('error');
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      startBrowserSpeechFallback();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      if (AudioCtx) {
        try {
          const inputCtx = new AudioCtx();
          inputCtxRef.current = inputCtx;
          await inputCtx.resume().catch(() => {});
          const src = inputCtx.createMediaStreamSource(stream);
          const analyser = inputCtx.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
          analyserRef.current = analyser;
        } catch {
          // Visualization optional
        }
      }

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const chosenMime = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = chosenMime
        ? new MediaRecorder(stream, {mimeType: chosenMime})
        : new MediaRecorder(stream);

      recorderCancelledRef.current = false;
      recordedChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (silenceMonitorRef.current !== null) {
          window.clearInterval(silenceMonitorRef.current);
          silenceMonitorRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        if (micStreamRef.current === stream) {
          micStreamRef.current = null;
        }
        analyserRef.current = null;
        if (inputCtxRef.current) {
          inputCtxRef.current.close().catch(() => {});
          inputCtxRef.current = null;
        }

        if (recorderCancelledRef.current) return;

        const audioMime = recorder.mimeType || chosenMime || 'audio/webm';
        const blob = new Blob(recordedChunksRef.current, {type: audioMime});
        recordedChunksRef.current = [];

        if (blob.size < 256) {
          stateRef.current = 'idle';
          setState('idle');
          return;
        }

        stateRef.current = 'thinking';
        setState('thinking');
        setUserTranscript('Ses çözümleniyor (Groq Whisper)...');

        try {
          const sttRes = await fetch('/api/voice/transcribe', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': audioMime,
              'X-Audio-Mime': audioMime,
              Authorization: `Bearer ${authToken}`,
            },
            body: blob,
          });
          const sttData = (await sttRes.json().catch(() => ({}))) as {
            ok?: boolean;
            text?: string;
            error?: string;
            banned?: boolean;
            ban?: BanInfo;
          };
          if (sttRes.status === 403 && sttData.banned && sttData.ban) {
            cleanupConnections();
            onClose();
            onBanned(sttData.ban);
            return;
          }
          if (sttRes.status === 401) {
            cleanupConnections();
            onClose();
            onUnauthorized();
            return;
          }
          if (!sttRes.ok) {
            if (sttRes.status === 503) {
              startBrowserSpeechFallback();
              return;
            }
            throw new Error(sttData.error || 'Ses çözümlenemedi.');
          }
          const transcript = (sttData.text || '').trim();
          if (!transcript) {
            setUserTranscript('');
            stateRef.current = 'idle';
            setState('idle');
            return;
          }
          await askViaPoolVoice(transcript);
        } catch (err) {
          stateRef.current = 'error';
          setErrorMsg(err instanceof Error ? err.message : 'Ses algılama hatası');
          setState('error');
        }
      };

      recorder.start(250);
      stateRef.current = 'listening';
      setState('listening');

      // Auto-stop shortly after user finishes speaking (only once speech energy is heard)
      const startedAt = Date.now();
      let heardVoice = false;
      let silenceMs = 0;
      const freq = new Uint8Array(64);
      silenceMonitorRef.current = window.setInterval(() => {
        if (stateRef.current !== 'listening' || !mediaRecorderRef.current) return;
        const elapsed = Date.now() - startedAt;
        if (elapsed > 20000) {
          finishPoolRecording();
          return;
        }
        if (analyserRef.current && !mutedRef.current) {
          analyserRef.current.getByteFrequencyData(freq);
          let sum = 0;
          for (let i = 0; i < freq.length; i++) sum += freq[i];
          const avg = sum / freq.length;
          if (avg > 14) {
            heardVoice = true;
            silenceMs = 0;
          } else if (heardVoice) {
            silenceMs += 150;
            if (silenceMs >= 1650 && elapsed > 900) {
              finishPoolRecording();
            }
          }
        }
      }, 150);
    } catch {
      startBrowserSpeechFallback();
    }
  }, [
    askViaPoolVoice,
    authToken,
    cleanupConnections,
    coins,
    finishPoolRecording,
    onBanned,
    onClose,
    onUnauthorized,
    startBrowserSpeechFallback,
  ]);

  useEffect(() => {
    if (!open) {
      cleanupConnections();
      setState('idle');
      setErrorMsg(null);
    }
    return () => {
      cleanupConnections();
    };
  }, [open, cleanupConnections]);

  if (!open) return null;

  const statusText: Record<SphereState, string> = {
    idle: 'Konuşmaya hazır',
    connecting: 'Küre bağlanıyor...',
    listening: 'Seni dinliyorum...',
    thinking: 'Düşünüyorum...',
    speaking: 'burakai-rebuilded konuşuyor',
    error: 'Bağlantı uyarısı',
  };

  const handleQuickSend = () => {
    const q = quickPrompt.trim();
    if (!q) return;
    setQuickPrompt('');
    if (mode === 'live' && wsRef.current?.readyState === WebSocket.OPEN) {
      setUserTranscript(q);
      setAssistantTranscript('');
      setState('thinking');
      wsRef.current.send(JSON.stringify({text: q}));
    } else {
      askViaPoolVoice(q);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-between bg-gradient-to-b from-white/97 via-[#F4F8FF]/97 to-[#EBF3FF]/97 p-5 backdrop-blur-2xl animate-view-enter">
      <div className="flex w-full max-w-4xl items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600 border border-sky-200/70">
            <Radio className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Canlı Küre</h2>
            <p className="text-[11.5px] font-medium text-slate-500">{statusText[state]}</p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-slate-900/[0.08] bg-white/80 p-1 shadow-sm">
          <button
            type="button"
            onClick={() => {
              cleanupConnections();
              setMode('live');
              setState('idle');
              setErrorMsg(null);
            }}
            className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition whitespace-nowrap ${
              mode === 'live'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Canlı API
          </button>
          <button
            type="button"
            onClick={() => {
              cleanupConnections();
              setMode('pool');
              setState('idle');
              setErrorMsg(null);
            }}
            className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition whitespace-nowrap ${
              mode === 'pool'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Hızlı Ses (Havuz)
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="btn-liquid flex h-10 w-10 items-center justify-center rounded-xl border border-slate-900/10 bg-white text-slate-600"
          aria-label="Kapat"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex flex-col items-center justify-center text-center">
        <canvas ref={canvasRef} className="max-w-full" />

        <div className="mt-2 min-h-[76px] max-w-xl space-y-2 px-4">
          {userTranscript && (
            <p className="text-[13px] text-slate-500">
              <span className="font-semibold text-slate-900">Sen:</span> {userTranscript}
            </p>
          )}
          {assistantTranscript && (
            <p className="text-[15px] font-medium leading-relaxed text-sky-700">
              {assistantTranscript}
            </p>
          )}
          {errorMsg && (
            <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[12.5px] font-medium text-rose-700">
              <p>{errorMsg}</p>
              {mode === 'live' && (
                <button
                  type="button"
                  onClick={() => {
                    cleanupConnections();
                    setMode('pool');
                    setErrorMsg(null);
                    stateRef.current = 'idle';
                    setState('idle');
                  }}
                  className="btn-liquid inline-flex items-center justify-center rounded-lg border border-sky-300 bg-white px-3.5 py-1.5 text-[12px] font-semibold text-sky-700"
                >
                  Hızlı Ses (Havuz) Moduna Geç
                </button>
              )}
            </div>
          )}
          {!userTranscript && !assistantTranscript && !errorMsg && (
            <p className="text-[13.5px] text-slate-500">
              {mode === 'live'
                ? 'Gerçek zamanlı sesli sohbet için aşağıdaki düğmeye dokun.'
                : 'Bas-konuş ile model havuzu üzerinden hızlı sesli yanıt al.'}
            </p>
          )}
        </div>
      </div>

      <div className="w-full max-w-xl space-y-4">
        <div className="glass-panel flex items-center gap-2 rounded-2xl p-1.5 pl-4">
          <input
            type="text"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleQuickSend();
            }}
            placeholder="Veya küreye yazılı sor..."
            className="flex-1 bg-transparent text-[13.5px] text-slate-900 placeholder-slate-400 outline-none"
          />
          <button
            type="button"
            onClick={handleQuickSend}
            className="btn-liquid flex h-9 w-9 items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sky-600"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3">
          {mode === 'live' && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-900/10 bg-white px-3 py-2 shadow-sm">
              <Volume2 className="h-4 w-4 text-slate-500" />
              <select
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
                disabled={state === 'listening' || state === 'speaking' || state === 'connecting'}
                className="bg-transparent text-[12.5px] font-medium text-slate-800 outline-none"
              >
                {PRESET_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {state === 'idle' || state === 'error' ? (
            <button
              type="button"
              onClick={mode === 'live' ? startLiveApi : startPoolListening}
              className="btn-liquid-primary inline-flex items-center gap-2 rounded-2xl px-7 py-3 text-[14px] font-semibold"
            >
              <Mic className="h-4.5 w-4.5" />
              {mode === 'live' ? 'Canlı Bağlantıyı Başlat' : 'Dinlemeyi Başlat'}
            </button>
          ) : (
            <>
              {mode === 'pool' && state === 'listening' && (
                <button
                  type="button"
                  onClick={finishPoolRecording}
                  className="btn-liquid-primary inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-[13.5px] font-semibold"
                >
                  <Send className="h-4 w-4" />
                  Bitir ve Gönder
                </button>
              )}
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className={`flex h-12 w-12 items-center justify-center rounded-2xl border transition ${
                  muted
                    ? 'border-amber-300 bg-amber-50 text-amber-600'
                    : 'border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                title={muted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
              >
                {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  cleanupConnections();
                  setState('idle');
                }}
                className="inline-flex items-center gap-2 rounded-2xl bg-rose-600 px-6 py-3 text-[14px] font-semibold text-white transition hover:bg-rose-500"
              >
                <PhoneOff className="h-4.5 w-4.5" />
                Bağlantıyı Bitir
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
