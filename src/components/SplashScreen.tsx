import {useEffect, useState} from 'react';

interface SplashScreenProps {
  onDone: () => void;
}

export function SplashScreen({onDone}: SplashScreenProps) {
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      onDone();
      return;
    }

    const exitTimer = window.setTimeout(() => {
      setExiting(true);
    }, 1720);

    const doneTimer = window.setTimeout(() => {
      onDone();
    }, 2140);

    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onDone]);

  const skip = () => {
    setExiting(true);
    window.setTimeout(onDone, 220);
  };

  return (
    <div
      onClick={skip}
      role="status"
      aria-label="burakai-rebuilded açılıyor"
      className={`fixed inset-0 z-[120] flex flex-col items-center justify-center bg-gradient-to-br from-[#FFFFFF] via-[#F4F8FF] to-[#F3F0FF] px-6 select-none cursor-pointer ${
        exiting ? 'splash-exit pointer-events-none' : ''
      }`}
    >
      {/* Ultra-light radial aura (zero heavy CSS blur for silky mobile 60fps) */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(14,165,233,0.14) 0%, rgba(139,92,246,0.08) 32%, rgba(255,255,255,0) 68%)',
        }}
      />

      <div className="relative flex flex-col items-center">
        {/* Cinematic 3D Planet Emblem with Dual Rotating Orbits */}
        <div className="relative flex h-36 w-36 items-center justify-center">
          <div className="splash-wave-expand pointer-events-none absolute inset-3 rounded-full border border-sky-400/50" />

          {/* Outer orbital particle ring */}
          <svg
            viewBox="0 0 144 144"
            className="splash-orbit-spin pointer-events-none absolute inset-0 h-36 w-36"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="72"
              cy="72"
              r="60"
              stroke="rgba(37,99,235,0.16)"
              strokeWidth="1"
              strokeDasharray="4 6"
            />
            <circle cx="132" cy="72" r="3.5" fill="#0EA5E9" />
            <circle cx="24" cy="108" r="2.2" fill="#8B5CF6" opacity="0.85" />
          </svg>

          {/* Counter-rotating accent arc */}
          <svg
            viewBox="0 0 144 144"
            className="splash-orbit-spin-rev pointer-events-none absolute inset-0 h-36 w-36"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="72"
              cy="72"
              r="50"
              stroke="rgba(139,92,246,0.2)"
              strokeWidth="1.2"
              strokeDasharray="24 44"
              strokeLinecap="round"
            />
            <circle cx="72" cy="22" r="2.6" fill="#7C3AED" />
          </svg>

          {/* Main Planet Core */}
          <svg viewBox="0 0 112 112" className="h-28 w-28" fill="none" aria-hidden="true">
            <defs>
              <radialGradient id="sp-planet" cx="36%" cy="30%" r="72%">
                <stop offset="0%" stopColor="#BAE6FD" />
                <stop offset="36%" stopColor="#38BDF8" />
                <stop offset="68%" stopColor="#2563EB" />
                <stop offset="100%" stopColor="#6D28D9" />
              </radialGradient>
              <linearGradient id="sp-ring" x1="8" y1="88" x2="104" y2="24" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.18" />
                <stop offset="50%" stopColor="#2563EB" />
                <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.55" />
              </linearGradient>
            </defs>

            <rect
              x="16"
              y="16"
              width="80"
              height="80"
              rx="26"
              fill="rgba(255,255,255,0.92)"
              stroke="rgba(15,23,42,0.08)"
              strokeWidth="1.4"
              className="splash-core-pop"
            />
            <circle cx="56" cy="56" r="22" fill="url(#sp-planet)" className="splash-core-pop" />
            {/* Specular highlight */}
            <ellipse
              cx="48.5"
              cy="46.5"
              rx="7.5"
              ry="4.2"
              transform="rotate(-28 48.5 46.5)"
              fill="rgba(255,255,255,0.48)"
              className="splash-core-pop"
            />
            <ellipse
              cx="56"
              cy="56"
              rx="38"
              ry="14.5"
              transform="rotate(-24 56 56)"
              stroke="url(#sp-ring)"
              strokeWidth="3.2"
              strokeLinecap="round"
              className="splash-ring-draw"
            />
            <circle cx="84.5" cy="39.5" r="4.5" fill="#0EA5E9" className="splash-core-pop" />
          </svg>
        </div>

        {/* Animated Brand Wordmark */}
        <h1 className="splash-text-rise mt-5 font-display text-[clamp(2.1rem,6.2vw,3.3rem)] font-extrabold tracking-[-0.045em] text-slate-900">
          burakai
          <span className="bg-gradient-to-r from-sky-500 via-blue-600 to-violet-600 bg-clip-text text-transparent">
            -rebuilded
          </span>
        </h1>
        <p className="splash-sub-rise mt-2 text-[13.5px] font-medium tracking-[0.02em] text-slate-500">
          Premium yapay zeka çalışma alanı
        </p>

        {/* Animated Blue-Purple Gradient Progress Line */}
        <div className="mt-7 h-[3px] w-48 overflow-hidden rounded-full bg-slate-200/85">
          <div className="splash-progress-fill h-full w-full rounded-full bg-gradient-to-r from-sky-400 via-blue-600 to-violet-600" />
        </div>
      </div>

      <span className="absolute bottom-7 text-[11.5px] font-medium text-slate-400">
        Geçmek için dokun
      </span>
    </div>
  );
}
