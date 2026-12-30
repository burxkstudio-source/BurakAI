import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

interface AmbientBackdropProps {
  intensity: 'high' | 'balanced' | 'off';
  paused?: boolean;
}

interface Ripple {
  id: number;
  x: number;
  y: number;
}

export function AmbientBackdrop({intensity, paused: pausedProp = false}: AmbientBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glowRef = useRef<HTMLDivElement | null>(null);
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const nextIdRef = useRef(1);

  useEffect(() => {
    if (intensity === 'off' || pausedProp) return;
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isMobile = window.innerWidth < 768;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const nodeCount =
      intensity === 'high' ? (isMobile ? 18 : 42) : isMobile ? 11 : 24;
    const colors = ['#0284C7', '#2563EB', '#7C3AED', '#0EA5E9', '#6366F1'];

    const nodes = Array.from({length: nodeCount}, (_, i) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.42,
      vy: (Math.random() - 0.5) * 0.42,
      r: 1.5 + Math.random() * 2.1,
      color: colors[i % colors.length],
      alpha: 0.22 + Math.random() * 0.34,
    }));

    const pointer = {x: width * 0.5, y: height * 0.4, active: false};
    let glowX = pointer.x;
    let glowY = pointer.y;
    let paused = false;
    let animId = 0;

    const onMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };

    const onLeave = () => {
      pointer.active = false;
    };

    const onPointerDown = (e: PointerEvent) => {
      // Gentle impulse burst pushing nearby particles outward
      for (const n of nodes) {
        const dx = n.x - e.clientX;
        const dy = n.y - e.clientY;
        const dist = Math.hypot(dx, dy);
        if (dist > 1 && dist < 190) {
          const force = (1 - dist / 190) * 2.4;
          n.vx += (dx / dist) * force;
          n.vy += (dy / dist) * force;
        }
      }

      if (intensity === 'high') {
        const target = e.target as HTMLElement | null;
        if (target?.closest('input, textarea, select')) return;
        const id = nextIdRef.current++;
        setRipples((prev) => [...prev.slice(-3), {id, x: e.clientX, y: e.clientY}]);
        window.setTimeout(() => {
          setRipples((prev) => prev.filter((r) => r.id !== id));
        }, 880);
      }
    };

    const onVisibility = () => {
      paused = document.hidden;
    };

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onMove, {passive: true});
    window.addEventListener('pointerleave', onLeave);
    window.addEventListener('pointerdown', onPointerDown, {passive: true});
    document.addEventListener('visibilitychange', onVisibility);

    const linkDist = isMobile ? 105 : 142;
    const pointerRadius = 175;

    const render = () => {
      animId = requestAnimationFrame(render);
      if (paused) return;

      // Smooth cursor halo tracking (desktop)
      if (!isMobile && glowRef.current) {
        glowX += (pointer.x - glowX) * 0.1;
        glowY += (pointer.y - glowY) * 0.1;
        glowRef.current.style.transform = `translate3d(${glowX - 280}px, ${glowY - 280}px, 0)`;
      }

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];

        // Gentle magnetic attraction/orbit toward cursor/touch
        if (pointer.active) {
          const dx = pointer.x - n.x;
          const dy = pointer.y - n.y;
          const dist = Math.hypot(dx, dy);
          if (dist < pointerRadius && dist > 1) {
            const pull = (1 - dist / pointerRadius) * 0.08;
            n.vx += (dx / dist) * pull;
            n.vy += (dy / dist) * pull;
          }
        }

        // Velocity damping so bursts feel silky and settle naturally
        n.vx *= 0.992;
        n.vy *= 0.992;

        // Maintain minimum ambient drift
        const spd = Math.hypot(n.vx, n.vy);
        if (spd < 0.18) {
          n.vx += (Math.random() - 0.5) * 0.04;
          n.vy += (Math.random() - 0.5) * 0.04;
        } else if (spd > 2.6) {
          n.vx = (n.vx / spd) * 2.6;
          n.vy = (n.vy / spd) * 2.6;
        }

        n.x += n.vx;
        n.y += n.vy;

        if (n.x < -10) n.x = width + 10;
        if (n.x > width + 10) n.x = -10;
        if (n.y < -10) n.y = height + 10;
        if (n.y > height + 10) n.y = -10;

        // Draw connecting silky threads
        for (let j = i + 1; j < nodes.length; j++) {
          const m = nodes[j];
          const dx = n.x - m.x;
          const dy = n.y - m.y;
          const dist = Math.hypot(dx, dy);
          if (dist < linkDist) {
            const alpha = (1 - dist / linkDist) * 0.19;
            ctx.beginPath();
            ctx.moveTo(n.x, n.y);
            ctx.lineTo(m.x, m.y);
            ctx.strokeStyle = `rgba(37, 99, 235, ${alpha})`;
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }
        }

        // Connect nearby nodes straight to active pointer for tactile magic
        if (pointer.active) {
          const pdx = pointer.x - n.x;
          const pdy = pointer.y - n.y;
          const pdist = Math.hypot(pdx, pdy);
          if (pdist < pointerRadius) {
            const alpha = (1 - pdist / pointerRadius) * 0.34;
            ctx.beginPath();
            ctx.moveTo(n.x, n.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.strokeStyle = `rgba(14, 165, 233, ${alpha})`;
            ctx.lineWidth = 1.05;
            ctx.stroke();
          }
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fillStyle = n.color;
        ctx.globalAlpha = n.alpha;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    };

    animId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intensity, pausedProp]);

  if (intensity === 'off') {
    return <div className="pointer-events-none fixed inset-0 z-0 bg-[#F8FAFD]" aria-hidden="true" />;
  }

  return (
    <>
      <div
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-gradient-to-br from-[#FFFFFF] via-[#F4F8FF] to-[#EEF4FF]"
        aria-hidden="true"
      >
        {/* Subtle Architectural Grid */}
        <div
          className="absolute inset-0 opacity-[0.42]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(15,23,42,0.03) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.03) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            maskImage: 'radial-gradient(ellipse 82% 72% at 50% 45%, #000 40%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 82% 72% at 50% 45%, #000 40%, transparent 100%)',
          }}
        />

        {/* Liquid Silk Aurora Blobs (Ice Blue + Electric Blue + Soft Purple) */}
        <div
          className="animate-silk-a absolute -top-[18%] left-[4%] h-[580px] w-[760px] rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgba(56,189,248,0.24) 0%, rgba(59,130,246,0.11) 42%, transparent 72%)',
          }}
        />
        <div
          className="animate-silk-b absolute -bottom-[22%] right-[0%] h-[620px] w-[760px] rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgba(139,92,246,0.19) 0%, rgba(99,102,241,0.1) 46%, transparent 74%)',
          }}
        />
        <div
          className="animate-silk-c absolute top-[22%] right-[16%] h-[460px] w-[560px] rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgba(167,139,250,0.13) 0%, rgba(14,165,233,0.08) 44%, transparent 72%)',
          }}
        />

        {/* Interactive Neural Grid & Magnetic Constellation Canvas */}
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

        {/* Cursor-Following Ice-Violet Ambient Spotlight Halo */}
        <div
          ref={glowRef}
          className="hidden h-[560px] w-[560px] rounded-full md:block"
          style={{
            background:
              'radial-gradient(circle, rgba(14,165,233,0.11) 0%, rgba(139,92,246,0.07) 36%, transparent 68%)',
            willChange: 'transform',
          }}
        />
      </div>

      {ripples.length > 0 &&
        createPortal(
          <>
            {ripples.map((r) => (
              <span key={r.id} className="caustic-ripple" style={{left: r.x, top: r.y}} />
            ))}
          </>,
          document.body
        )}
    </>
  );
}
