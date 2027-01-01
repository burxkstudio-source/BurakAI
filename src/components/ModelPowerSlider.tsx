import {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {AlertTriangle, Brain, Flame, Sparkles, Zap} from 'lucide-react';
import {resolveModelMode} from '../lib/modelModes';
import {playPowerBreakaway, playPowerSnapBack} from '../lib/sounds';

interface ModelPowerSliderProps {
  value: number;
  onChange: (value: number) => void;
  coins: number;
  geminiReady: boolean;
  disabled?: boolean;
  soundEnabled?: boolean;
  pinnedModelLabel?: string | null;
  onClearPin?: () => void;
  onAutoFallback: (reason: string) => void;
}

interface BurstState {
  id: number;
  mode: 'deep' | 'fast';
  x: number;
  y: number;
}

// Resistance physics constants (in percentage of track [0..100])
const CENTER = 50;
const BREAKAWAY_DIST = 26; // Crossing |pointer - 50| >= 26 snaps violently to 0 or 100
const MAX_RESIST_VISUAL = 17; // Even at the brink of breakaway, thumb has only crept 17% visually
const RELEASE_FROM_MAX_DIST = 21; // Magnetic hold when pulling back out of MAX

const SPARK_ANGLES = [
  0, 24, 52, 78, 108, 134, 162, 188, 214, 240, 268, 296, 322, 344,
];

export function ModelPowerSlider({
  value,
  onChange,
  coins,
  geminiReady,
  disabled = false,
  soundEnabled = true,
  pinnedModelLabel = null,
  onClearPin,
  onAutoFallback,
}: ModelPowerSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const brokeThroughRef = useRef<'deep' | 'fast' | null>(null);
  const lastFallbackAtRef = useRef(0);
  const burstTimerRef = useRef<number | null>(null);

  // Visual state during drag (separate from committed value so resistance feels real)
  const [displayPos, setDisplayPos] = useState(value);
  const [isDragging, setIsDragging] = useState(false);
  const [tension, setTension] = useState(0); // 0..1 while fighting the magnetic detent
  const [tensionDir, setTensionDir] = useState<'deep' | 'fast' | null>(null);
  const [snapping, setSnapping] = useState(false);
  const [kickDir, setKickDir] = useState<'deep' | 'fast' | null>(null);
  const [burst, setBurst] = useState<BurstState | null>(null);

  // Sync visual position when external value changes (e.g., auto-fallback on send error)
  useEffect(() => {
    if (!draggingRef.current) {
      setDisplayPos(value);
      setTension(0);
      setTensionDir(null);
    }
  }, [value]);

  useEffect(() => {
    return () => {
      if (burstTimerRef.current !== null) {
        window.clearTimeout(burstTimerRef.current);
      }
    };
  }, []);

  const mode = resolveModelMode(value);
  const isDeepMax = !pinnedModelLabel && mode.zone === 'deep' && mode.isMax;
  const isFastMax = !pinnedModelLabel && mode.zone === 'fast' && mode.isMax;

  const fireBurst = useCallback(
    (burstMode: 'deep' | 'fast', originX?: number, originY?: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      const x =
        originX ??
        (rect
          ? burstMode === 'deep'
            ? rect.left + 26
            : rect.right - 26
          : window.innerWidth / 2);
      const y = originY ?? (rect ? rect.top + rect.height / 2 : window.innerHeight * 0.8);

      const id = Date.now();
      setBurst({id, mode: burstMode, x, y});
      setKickDir(burstMode);

      if (soundEnabled) {
        playPowerBreakaway(burstMode);
      }

      if (burstTimerRef.current !== null) {
        window.clearTimeout(burstTimerRef.current);
      }
      burstTimerRef.current = window.setTimeout(() => {
        setBurst((curr) => (curr && curr.id === id ? null : curr));
      }, 980);
      window.setTimeout(() => {
        setKickDir((curr) => (curr === burstMode ? null : curr));
      }, 460);
    },
    [soundEnabled]
  );

  const triggerFallback = useCallback(
    (reason: string) => {
      const now = Date.now();
      onChange(50);
      setDisplayPos(50);
      setTension(0);
      setTensionDir(null);
      setSnapping(true);
      if (soundEnabled) playPowerSnapBack();
      window.setTimeout(() => setSnapping(false), 380);
      if (now - lastFallbackAtRef.current > 900) {
        lastFallbackAtRef.current = now;
        onAutoFallback(reason);
      }
    },
    [onAutoFallback, onChange, soundEnabled]
  );

  const commitMode = useCallback(
    (targetValue: number, fireFx = true) => {
      if (disabled) return;
      if (pinnedModelLabel && onClearPin) {
        onClearPin();
      }

      if (targetValue <= 33) {
        if (coins < 2) {
          triggerFallback(
            'Derin Düşünme için en az 2 Coin gerekiyor — Standart moda dönüldü.'
          );
          return;
        }
        if (!geminiReady) {
          triggerFallback(
            'Gemini Helium & Hydrogen şu an yanıt veremiyor (anahtar yok) — Standart moda dönüldü.'
          );
          return;
        }
      }

      onChange(targetValue);
      setDisplayPos(targetValue);
      setTension(0);
      setTensionDir(null);

      if (fireFx && targetValue === 0) {
        fireBurst('deep');
      } else if (fireFx && targetValue === 100) {
        fireBurst('fast');
      } else if (targetValue === 50 && soundEnabled) {
        playPowerSnapBack();
      }
    },
    [coins, disabled, fireBurst, geminiReady, onChange, onClearPin, pinnedModelLabel, soundEnabled, triggerFallback]
  );

  const getRawPct = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return CENTER;
    return Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
  };

  const applyDragPointer = (clientX: number, clientY: number) => {
    const rawPct = getRawPct(clientX);
    const delta = rawPct - CENTER;
    const absDelta = Math.abs(delta);
    const dir: 'deep' | 'fast' = delta < 0 ? 'deep' : 'fast';

    // Already broke through during this drag gesture -> lock magnetically on the edge
    if (brokeThroughRef.current) {
      if (brokeThroughRef.current === 'deep' && delta > -RELEASE_FROM_MAX_DIST) {
        brokeThroughRef.current = null;
        onChange(50);
        setDisplayPos(50);
        setTension(0);
        setTensionDir(null);
        if (soundEnabled) playPowerSnapBack();
      } else if (brokeThroughRef.current === 'fast' && delta < RELEASE_FROM_MAX_DIST) {
        brokeThroughRef.current = null;
        onChange(50);
        setDisplayPos(50);
        setTension(0);
        setTensionDir(null);
        if (soundEnabled) playPowerSnapBack();
      } else {
        // Subtle elastic pull-back near edge
        const lockedPos = brokeThroughRef.current === 'deep' ? 0 : 100;
        setDisplayPos(lockedPos);
        setTension(0);
        setTensionDir(null);
      }
      return;
    }

    // Starting inside MAX mode? Hold magnetically until pulled past release threshold
    if (value <= 12 && delta < -RELEASE_FROM_MAX_DIST) {
      setDisplayPos(0);
      setTension(0.25);
      setTensionDir('deep');
      return;
    }
    if (value >= 88 && delta > RELEASE_FROM_MAX_DIST) {
      setDisplayPos(100);
      setTension(0.25);
      setTensionDir('fast');
      return;
    }

    // Heavy magnetic resistance zone before breaking through!
    if (absDelta < BREAKAWAY_DIST) {
      const normalized = absDelta / BREAKAWAY_DIST; // 0..1
      // Power curve > 1 makes the beginning feel heavy/stubborn before accelerating slightly
      const resistedOffset = Math.sign(delta) * Math.pow(normalized, 1.6) * MAX_RESIST_VISUAL;
      setDisplayPos(CENTER + resistedOffset);
      setTension(normalized);
      setTensionDir(absDelta > 3 ? dir : null);
      return;
    }

    // BREAKAWAY! User overpowered the magnetic barrier -> SNAP straight to MAX and EXPLODE!
    if (dir === 'deep') {
      if (coins < 2) {
        draggingRef.current = false;
        setIsDragging(false);
        triggerFallback(
          'Derin Düşünme için en az 2 Coin gerekiyor — Standart moda dönüldü.'
        );
        return;
      }
      if (!geminiReady) {
        draggingRef.current = false;
        setIsDragging(false);
        triggerFallback(
          'Gemini Helium & Hydrogen şu an yanıt veremiyor (anahtar yok) — Standart moda dönüldü.'
        );
        return;
      }
      if (pinnedModelLabel && onClearPin) onClearPin();
      brokeThroughRef.current = 'deep';
      onChange(0);
      setDisplayPos(0);
      setTension(0);
      setTensionDir(null);
      fireBurst('deep', clientX, clientY);
    } else {
      if (pinnedModelLabel && onClearPin) onClearPin();
      brokeThroughRef.current = 'fast';
      onChange(100);
      setDisplayPos(100);
      setTension(0);
      setTensionDir(null);
      fireBurst('fast', clientX, clientY);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    brokeThroughRef.current = null;
    setIsDragging(true);
    applyDragPointer(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    applyDragPointer(e.clientX, e.clientY);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    draggingRef.current = false;
    setIsDragging(false);

    // If user released without breaking through, spring back to Standart (center)
    if (!brokeThroughRef.current) {
      const distFromCenter = Math.abs(displayPos - CENTER);
      if (distFromCenter < MAX_RESIST_VISUAL + 1) {
        onChange(50);
        setDisplayPos(50);
        setTension(0);
        setTensionDir(null);
        if (distFromCenter > 4 && soundEnabled) {
          playPowerSnapBack();
        }
      }
    }
    brokeThroughRef.current = null;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (value > 50) commitMode(50, false);
      else if (value !== 0) commitMode(0, true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (value < 50) commitMode(50, false);
      else if (value !== 100) commitMode(100, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commitMode(0, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      commitMode(100, true);
    }
  };

  // Fill geometry from center (50%) to current visual thumb position
  const isLeft = displayPos < CENTER;
  const isRight = displayPos > CENTER;
  const fillLeftPct = isLeft ? displayPos : CENTER;
  const fillWidthPct = Math.abs(displayPos - CENTER);

  // Determine thumb icon & colors
  const activeVisualZone =
    displayPos <= 18
      ? 'deep'
      : displayPos >= 82
        ? 'fast'
        : tensionDir ?? (mode.zone === 'deep' ? 'deep' : mode.zone === 'fast' ? 'fast' : 'standard');

  const thumbBorderClass =
    activeVisualZone === 'deep'
      ? isDeepMax || tension > 0.5
        ? 'border-violet-600 text-violet-700 shadow-[0_6px_22px_-4px_rgba(124,58,237,0.68),0_0_0_4px_rgba(124,58,237,0.22)]'
        : 'border-indigo-500 text-indigo-600 shadow-[0_4px_14px_-2px_rgba(79,70,229,0.4)]'
      : activeVisualZone === 'fast'
        ? isFastMax || tension > 0.5
          ? 'border-cyan-500 text-cyan-700 shadow-[0_6px_22px_-4px_rgba(6,182,212,0.72),0_0_0_4px_rgba(16,185,129,0.24)]'
          : 'border-sky-500 text-sky-600 shadow-[0_4px_14px_-2px_rgba(6,182,212,0.4)]'
        : 'border-sky-500 text-sky-700 shadow-[0_4px_16px_-2px_rgba(37,99,235,0.34),0_0_0_3px_rgba(56,189,248,0.18)]';

  const thumbPercentClamped = Math.max(0, Math.min(100, displayPos));
  const showTensionShake = isDragging && tension > 0.42 && !isDeepMax && !isFastMax;

  return (
    <>
      {/* Site-wide background energy burst & persistent subtle MAX edge glow */}
      {typeof document !== 'undefined' &&
        (burst || isDeepMax || isFastMax) &&
        createPortal(
          <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[60] overflow-hidden">
            {/* Persistent calm ambient edge glow while locked in MAX mode */}
            {isDeepMax && (
              <div className="power-ambient-edge-deep absolute inset-0 transition-opacity duration-500" />
            )}
            {isFastMax && (
              <div className="power-ambient-edge-fast absolute inset-0 transition-opacity duration-500" />
            )}

            {/* Explosive burst on breakaway */}
            {burst && (
              <div
                key={burst.id}
                style={
                  {
                    '--burst-x': `${burst.x}px`,
                    '--burst-y': `${burst.y}px`,
                  } as React.CSSProperties
                }
                className="absolute inset-0"
              >
                {/* Full-screen radial light wash */}
                <div
                  className={`absolute inset-0 ${
                    burst.mode === 'deep' ? 'power-burst-wash-deep' : 'power-burst-wash-fast'
                  }`}
                />

                {/* Bright core bloom originating from thumb */}
                <div
                  style={{left: `${burst.x}px`, top: `${burst.y}px`}}
                  className={`absolute h-[52vmax] w-[52vmax] rounded-full ${
                    burst.mode === 'deep' ? 'power-burst-core-deep' : 'power-burst-core-fast'
                  }`}
                />

                {/* Primary shockwave ring */}
                <div
                  style={{left: `${burst.x}px`, top: `${burst.y}px`}}
                  className={`absolute h-[95vmax] w-[95vmax] rounded-full ${
                    burst.mode === 'deep' ? 'power-burst-ring-deep' : 'power-burst-ring-fast'
                  }`}
                />

                {/* Secondary delayed shockwave ring */}
                <div
                  style={{
                    left: `${burst.x}px`,
                    top: `${burst.y}px`,
                    animationDelay: '110ms',
                  }}
                  className={`absolute h-[70vmax] w-[70vmax] rounded-full opacity-0 ${
                    burst.mode === 'deep' ? 'power-burst-ring-deep' : 'power-burst-ring-fast'
                  }`}
                />

                {/* Directional energy sparks */}
                {SPARK_ANGLES.map((angle, i) => (
                  <div
                    key={angle}
                    style={
                      {
                        left: `${burst.x}px`,
                        top: `${burst.y}px`,
                        '--spark-angle': `${angle}deg`,
                        '--spark-dist': `${240 + (i % 4) * 115}px`,
                        animationDelay: `${(i % 3) * 28}ms`,
                      } as React.CSSProperties
                    }
                    className={`absolute h-[3px] w-14 rounded-full ${
                      burst.mode === 'deep' ? 'power-burst-spark-deep' : 'power-burst-spark-fast'
                    }`}
                  />
                ))}
              </div>
            )}
          </div>,
          document.body
        )}

      <div
        className={`power-slider-wrap rounded-t-[19px] border-b border-slate-900/[0.07] px-3 pt-2.5 pb-2.5 ${
          isDeepMax
            ? 'is-max-deep'
            : isFastMax
              ? 'is-max-fast'
              : 'bg-slate-50/60'
        } ${snapping ? 'is-snapping' : ''} ${
          kickDir === 'deep'
            ? 'is-kick-deep'
            : kickDir === 'fast'
              ? 'is-kick-fast'
              : ''
        }`}
      >
        {/* Top meta row: status / MAX badge / tension indicator / coin cost */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {pinnedModelLabel ? (
              <button
                type="button"
                onClick={onClearPin}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-900/10 bg-white/85 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-600 transition hover:border-sky-300 hover:text-sky-700 whitespace-nowrap"
                title="Çubuğa geri dönmek için tıkla"
              >
                <span className="max-w-[130px] truncate">Sabit: {pinnedModelLabel}</span>
                <span className="text-sky-600">· Çubuğu Aç</span>
              </button>
            ) : isDeepMax || isFastMax ? (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold tracking-[0.07em] text-white whitespace-nowrap ${
                  isDeepMax ? 'max-mode-badge-deep' : 'max-mode-badge-fast'
                }`}
              >
                {isDeepMax ? (
                  <Flame className="h-3 w-3 fill-white/85" />
                ) : (
                  <Zap className="h-3 w-3 fill-white/90" />
                )}
                {mode.maxLabel}
              </span>
            ) : isDragging && tension > 0.18 ? (
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-bold transition-colors ${
                  tensionDir === 'deep' ? 'text-violet-700' : 'text-cyan-700'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    tensionDir === 'deep' ? 'bg-violet-600' : 'bg-cyan-500'
                  }`}
                />
                {tension > 0.72
                  ? 'Biraz daha çek — patlamak üzere!'
                  : tensionDir === 'deep'
                    ? 'Derin Düşünme kilidi açılıyor...'
                    : 'MAX Hız kilidi açılıyor...'}
              </span>
            ) : (
              <span className="truncate text-[11px] font-medium text-slate-500">
                {mode.description}
              </span>
            )}
          </div>

          {!pinnedModelLabel && (
            <span
              className={`shrink-0 rounded-lg px-2 py-0.5 font-mono text-[10.5px] font-bold tabular-nums ${
                mode.zone === 'deep'
                  ? 'bg-violet-500/14 text-violet-700'
                  : mode.zone === 'fast'
                    ? 'bg-cyan-500/14 text-cyan-800'
                    : 'bg-sky-500/12 text-sky-700'
              }`}
            >
              {mode.coinCost} Coin
            </span>
          )}
        </div>

        {/* Thick luminous gradient capsule slider */}
        <div
          ref={trackRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label="Model düşünme ve hız çubuğu"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={value}
          aria-valuetext={`${mode.label} (${mode.coinCost} Coin)`}
          aria-disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={handleKeyDown}
          className={`power-track-gradient relative flex h-11 w-full select-none touch-none items-center rounded-full border p-1 transition-all duration-200 ${
            isDeepMax
              ? 'is-max-deep border-violet-400/75'
              : isFastMax
                ? 'is-max-fast border-cyan-400/80'
                : 'border-slate-900/10'
          } ${disabled ? 'cursor-not-allowed opacity-55' : 'cursor-grab active:cursor-grabbing'} ${
            pinnedModelLabel ? 'opacity-45' : ''
          }`}
        >
          {/* Active center-origin glowing fill */}
          {fillWidthPct > 0.5 && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-1 bottom-1 rounded-full ${
                isDragging ? '' : 'transition-all duration-300 ease-[cubic-bezier(0.22,1.35,0.36,1)]'
              } ${
                isLeft
                  ? 'power-slider-fill-deep opacity-85 shadow-[0_0_20px_rgba(124,58,237,0.45)]'
                  : 'power-slider-fill-fast opacity-85 shadow-[0_0_20px_rgba(6,182,212,0.45)]'
              }`}
              style={{
                left: `calc(${fillLeftPct}% + 2px)`,
                width: `max(12px, calc(${fillWidthPct}% - 4px))`,
              }}
            />
          )}

          {/* Magnetic breakaway threshold gates (left 24% & right 76%) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute top-1.5 bottom-1.5 left-[24%] w-[2px] -translate-x-1/2 rounded-full transition-all duration-150 ${
              tensionDir === 'deep' && tension > 0.35
                ? 'bg-violet-600 shadow-[0_0_10px_#7c3aed] scale-y-110'
                : 'bg-white/65'
            }`}
          />
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute top-1.5 bottom-1.5 left-[76%] w-[2px] -translate-x-1/2 rounded-full transition-all duration-150 ${
              tensionDir === 'fast' && tension > 0.35
                ? 'bg-cyan-500 shadow-[0_0_10px_#06b6d4] scale-y-110'
                : 'bg-white/65'
            }`}
          />

          {/* Embedded clickable zone labels */}
          <div className="pointer-events-none relative z-10 grid w-full grid-cols-3 items-center px-2 text-[11px] font-bold tracking-[-0.01em]">
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => commitMode(0, value !== 0)}
              className={`pointer-events-auto flex items-center justify-start gap-1 rounded-full px-2 py-1 text-left transition ${
                isDeepMax
                  ? 'text-white drop-shadow-[0_1px_2px_rgba(46,16,101,0.45)]'
                  : 'text-indigo-950/75 hover:text-violet-900'
              }`}
              title="Derin Düşünme · Gemini Helium & Hydrogen (2 Coin)"
            >
              <Brain className="h-3.5 w-3.5 shrink-0" />
              <span>Derin</span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => commitMode(50, false)}
              className={`pointer-events-auto mx-auto flex items-center justify-center gap-1 rounded-full px-2 py-1 transition ${
                !isDeepMax && !isFastMax && mode.zone === 'standard'
                  ? 'text-sky-950/85'
                  : 'text-slate-700/75 hover:text-slate-950'
              }`}
              title="Standart · Gemma 4 31B & Flash Lite (0.5 Coin)"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>Standart</span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => commitMode(100, value !== 100)}
              className={`pointer-events-auto flex items-center justify-end gap-1 rounded-full px-2 py-1 text-right transition ${
                isFastMax
                  ? 'text-white drop-shadow-[0_1px_2px_rgba(8,51,68,0.45)]'
                  : 'text-cyan-950/75 hover:text-cyan-900'
              }`}
              title="MAX Hız · Gemma 4 26B MoE & hızlı Groq (0.5 Coin)"
            >
              <span>Hızlı</span>
              <Zap className="h-3.5 w-3.5 shrink-0" />
            </button>
          </div>

          {/* Thick sculpted draggable thumb handle */}
          <div
            aria-hidden="true"
            style={{
              left: `calc(4px + (100% - 52px) * ${thumbPercentClamped / 100})`,
              transform:
                !showTensionShake && isDragging
                  ? `scale(${1 + tension * 0.08}, ${1 - tension * 0.05})`
                  : undefined,
            }}
            className={`absolute top-1 z-20 flex h-9 w-11 touch-none items-center justify-center rounded-full border-2 bg-white/98 backdrop-blur-md ${
              disabled ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
            } ${
              isDragging
                ? ''
                : 'transition-[left,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.22,1.35,0.36,1)]'
            } ${thumbBorderClass} ${showTensionShake ? 'power-thumb-tension' : ''}`}
          >
            {/* Inner subtle glossy sheen */}
            <span className="pointer-events-none absolute inset-x-2 top-[3px] h-[5px] rounded-full bg-white/90" />
            {activeVisualZone === 'deep' ? (
              isDeepMax ? (
                <Flame className="h-4 w-4 fill-violet-500 text-violet-600" />
              ) : (
                <Brain className="h-4 w-4" />
              )
            ) : activeVisualZone === 'fast' ? (
              <Zap className={`h-4 w-4 ${isFastMax ? 'fill-cyan-500 text-cyan-600' : ''}`} />
            ) : (
              <div className="flex items-center gap-[3px]">
                <span className="h-3.5 w-[2.5px] rounded-full bg-sky-500/70" />
                <span className="h-4.5 w-[2.5px] rounded-full bg-gradient-to-b from-indigo-500 via-sky-500 to-cyan-500" />
                <span className="h-3.5 w-[2.5px] rounded-full bg-cyan-500/70" />
              </div>
            )}
          </div>
        </div>

        {!pinnedModelLabel && mode.zone === 'fast' && (
          <div
            role="status"
            className="mt-2 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 rounded-xl border border-amber-400/35 bg-amber-50/85 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>
                Bu model sadece basit sohbet içindir. Karmaşık sorular veya tutarlı cevap için{' '}
                <strong className="font-semibold">Standart</strong> veya{' '}
                <strong className="font-semibold">Derin</strong> moda geçin.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2 font-semibold">
              <button
                type="button"
                disabled={disabled}
                onClick={() => commitMode(50, false)}
                className="underline decoration-amber-500/60 underline-offset-2 transition hover:text-amber-950 disabled:opacity-50"
              >
                Standart
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => commitMode(0, value !== 0)}
                className="underline decoration-amber-500/60 underline-offset-2 transition hover:text-amber-950 disabled:opacity-50"
              >
                Derin
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
