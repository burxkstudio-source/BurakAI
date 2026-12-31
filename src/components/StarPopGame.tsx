import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Clock, Coins, Flame, History, Orbit, Sparkles, Star} from 'lucide-react';
import type {BanInfo, StarDropRarity, StarDropRecord} from '../types';
import {playRarityReveal, playStarCharge} from '../lib/sounds';
import type {NoticeTone} from './NotificationCenter';

interface StarPopGameProps {
  coins: number;
  onBalanceChange: (coins: number) => void;
  soundEnabled: boolean;
  authToken: string;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
  onNotify?: (title: string, message?: string, tone?: NoticeTone) => void;
}

interface LootEntry {
  rarity: StarDropRarity;
  name: string;
  tierLabel: string;
  chance: number; // %
  coins: number;
  desc: string;
  soundTier: 'common' | 'rare' | 'legendary';
  colorText: string;
  colorBg: string;
  orbGradient: string;
  ringColor: string;
}

const COSMIC_LOOT_TABLE: LootEntry[] = [
  {
    rarity: 'black_hole',
    name: 'Kara Delik',
    tierLabel: 'Efsanevi',
    chance: 4,
    coins: 50,
    desc: 'Evrenin en nadir çekimi! Büyük enerji ve yüksek Coin ödülü.',
    soundTier: 'legendary',
    colorText: 'text-slate-950',
    colorBg: 'bg-slate-900/10 border-slate-900/25',
    orbGradient: 'radial-gradient(circle at 35% 35%, #334155 0%, #020617 60%, #4338ca 100%)',
    ringColor: '#4F46E5',
  },
  {
    rarity: 'neutron',
    name: 'Nötron Yıldızı',
    tierLabel: 'Çok Nadir',
    chance: 11,
    coins: 25,
    desc: 'Yoğun manyetik çekirdek! Çok yüksek Coin kazandırır.',
    soundTier: 'legendary',
    colorText: 'text-indigo-700',
    colorBg: 'bg-indigo-50 border-indigo-200',
    orbGradient: 'radial-gradient(circle at 35% 35%, #E0E7FF 0%, #6366F1 55%, #312E81 100%)',
    ringColor: '#6366F1',
  },
  {
    rarity: 'supernova',
    name: 'Süpernova',
    tierLabel: 'Nadir',
    chance: 20,
    coins: 14,
    desc: 'Parlak kozmik patlama ile güçlü bir günlük destek.',
    soundTier: 'rare',
    colorText: 'text-rose-700',
    colorBg: 'bg-rose-50 border-rose-200',
    orbGradient: 'radial-gradient(circle at 35% 35%, #FFE4E6 0%, #F43F5E 55%, #9F1239 100%)',
    ringColor: '#F43F5E',
  },
  {
    rarity: 'blue_giant',
    name: 'Mavi Dev',
    tierLabel: 'Sıradışı',
    chance: 30,
    coins: 8,
    desc: 'Sıcak ve dengeli bir enerji dalgası.',
    soundTier: 'rare',
    colorText: 'text-sky-700',
    colorBg: 'bg-sky-50 border-sky-200',
    orbGradient: 'radial-gradient(circle at 35% 35%, #E0F2FE 0%, #0EA5E9 55%, #0369A1 100%)',
    ringColor: '#0EA5E9',
  },
  {
    rarity: 'yellow_dwarf',
    name: 'Sarı Cüce',
    tierLabel: 'Yaygın',
    chance: 35,
    coins: 4,
    desc: 'Güvenilir ve düzenli günlük Coin başlangıcı.',
    soundTier: 'common',
    colorText: 'text-amber-700',
    colorBg: 'bg-amber-50 border-amber-200',
    orbGradient: 'radial-gradient(circle at 35% 35%, #FEF3C7 0%, #F59E0B 55%, #B45309 100%)',
    ringColor: '#F59E0B',
  },
];

const COOLDOWN_MS = 24 * 60 * 60 * 1000;

function findLootEntry(rarity: StarDropRarity): LootEntry {
  return (
    COSMIC_LOOT_TABLE.find((item) => item.rarity === rarity) ||
    COSMIC_LOOT_TABLE[COSMIC_LOOT_TABLE.length - 1]
  );
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function LootGlyph({rarity, size = 44}: {rarity: StarDropRarity; size?: number}) {
  if (rarity === 'black_hole') {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <ellipse cx="32" cy="32" rx="28" ry="10" transform="rotate(-18 32 32)" stroke="#6366F1" strokeWidth="3.5" opacity="0.8" />
        <circle cx="32" cy="32" r="14" fill="#020617" stroke="#A5B4FC" strokeWidth="2.5" />
        <ellipse cx="32" cy="32" rx="28" ry="10" transform="rotate(-18 32 32)" stroke="#E0E7FF" strokeWidth="1.5" strokeDasharray="16 24" />
      </svg>
    );
  }
  if (rarity === 'neutron') {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <line x1="8" y1="8" x2="56" y2="56" stroke="#818CF8" strokeWidth="3.5" strokeLinecap="round" opacity="0.7" />
        <circle cx="32" cy="32" r="20" stroke="#6366F1" strokeWidth="1.8" strokeDasharray="4 4" />
        <circle cx="32" cy="32" r="11" fill="#4F46E5" />
        <circle cx="29" cy="29" r="4" fill="#E0E7FF" />
      </svg>
    );
  }
  if (rarity === 'supernova') {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <path d="M32 4l6 20 20-6-12 16 12 16-20-6-6 20-6-20-20 6 12-16L6 18l20 6L32 4z" fill="#F43F5E" opacity="0.9" />
        <circle cx="32" cy="32" r="9" fill="#FFE4E6" />
      </svg>
    );
  }
  if (rarity === 'blue_giant') {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <circle cx="32" cy="32" r="22" fill="#0EA5E9" opacity="0.2" />
        <circle cx="32" cy="32" r="15" fill="#0284C7" />
        <circle cx="27" cy="27" r="5" fill="#BAE6FD" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <circle cx="32" cy="32" r="22" fill="#F59E0B" opacity="0.22" />
      <circle cx="32" cy="32" r="14" fill="#F59E0B" />
      <circle cx="27" cy="27" r="4.5" fill="#FEF3C7" />
    </svg>
  );
}

export function StarPopGame({
  onBalanceChange,
  soundEnabled,
  authToken,
  onBanned,
  onUnauthorized,
  onNotify,
}: StarPopGameProps) {
  const [lastDropTs, setLastDropTs] = useState<number>(0);
  const [history, setHistory] = useState<StarDropRecord[]>([]);
  const [streak, setStreak] = useState<number>(0);
  const [loadingStatus, setLoadingStatus] = useState<boolean>(true);
  const [claiming, setClaiming] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const serverOffsetRef = useRef<number>(0);

  const [taps, setTaps] = useState(0); // 0 -> 1 -> 2 -> 3 = SHATTER!
  const [bursting, setBursting] = useState(false);
  const [revealed, setRevealed] = useState<{loot: LootEntry; streakBonus: number} | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<
    Array<{x: number; y: number; vx: number; vy: number; life: number; color: string; r: number}>
  >([]);
  const flashAlphaRef = useRef(0);

  const fetchStarStatus = useCallback(async () => {
    setErrorMsg(null);
    try {
      const res = await fetch('/api/star-pop/status', {
        credentials: 'include',
        headers: authToken ? {Authorization: `Bearer ${authToken}`} : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        coins?: number;
        lastStarAt?: number | null;
        starStreak?: number;
        serverNow?: number;
        history?: StarDropRecord[];
        error?: string;
        banned?: boolean;
        ban?: BanInfo;
      };
      if (res.status === 403 && data.banned && data.ban) {
        onBanned(data.ban);
        return;
      }
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.error || 'Yıldız durumu alınamadı.');
        return;
      }
      if (typeof data.serverNow === 'number' && Number.isFinite(data.serverNow)) {
        serverOffsetRef.current = data.serverNow - Date.now();
        setNow(data.serverNow);
      }
      if (typeof data.coins === 'number' && Number.isFinite(data.coins)) {
        onBalanceChange(data.coins);
      }
      setLastDropTs(typeof data.lastStarAt === 'number' ? data.lastStarAt : 0);
      setStreak(typeof data.starStreak === 'number' ? data.starStreak : 0);
      if (Array.isArray(data.history)) {
        setHistory(data.history);
      }
    } catch {
      setErrorMsg('Sunucuya ulaşılamadı. Bağlantını kontrol edip tekrar dene.');
    } finally {
      setLoadingStatus(false);
    }
  }, [authToken, onBalanceChange, onBanned, onUnauthorized]);

  useEffect(() => {
    fetchStarStatus();
  }, [fetchStarStatus]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now() + serverOffsetRef.current), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remainingMs = lastDropTs > 0 ? Math.max(0, lastDropTs + COOLDOWN_MS - now) : 0;
  const canOpen = !loadingStatus && remainingMs <= 0;

  // Lightweight particle explosion canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    let animId = 0;
    let last = performance.now();

    const loop = (ts: number) => {
      const dt = Math.min(0.05, (ts - last) / 1000);
      last = ts;
      const rect = canvas.getBoundingClientRect();
      ctx.clearRect(0, 0, rect.width, rect.height);

      if (flashAlphaRef.current > 0.01) {
        ctx.fillStyle = `rgba(255, 255, 255, ${flashAlphaRef.current})`;
        ctx.fillRect(0, 0, rect.width, rect.height);
        flashAlphaRef.current *= 0.88;
      }

      const next: typeof particlesRef.current = [];
      for (const p of particlesRef.current) {
        p.life -= dt;
        if (p.life <= 0) continue;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.96;
        p.vy *= 0.96;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.3));
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        next.push(p);
      }
      particlesRef.current = next;

      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  const emitBurst = (colors: string[], count = 48) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.3;
      const spd = 90 + Math.random() * 290;
      particlesRef.current.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        life: 0.75 + Math.random() * 0.6,
        color: colors[i % colors.length],
        r: 2.2 + Math.random() * 4.2,
      });
    }
  };

  const handleStarTap = async () => {
    if (!canOpen || bursting || claiming || revealed) return;

    const nextTaps = taps + 1;
    setTaps(nextTaps);

    if (nextTaps < 3) {
      if (soundEnabled) playStarCharge(nextTaps);
      emitBurst(['#38BDF8', '#2563EB', '#A5B4FC'], 16);
      return;
    }

    // 3rd tap: Request server-authoritative Star Pop reward (no client reward/timestamp sent)
    setClaiming(true);
    setBursting(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/star-pop', {
        method: 'POST',
        credentials: 'include',
        headers: authToken ? {Authorization: `Bearer ${authToken}`} : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
        coins?: number;
        lastStarAt?: number | null;
        starStreak?: number;
        serverNow?: number;
        streakBonus?: number;
        totalReward?: number;
        drop?: StarDropRecord;
        banned?: boolean;
        ban?: BanInfo;
      };

      if (typeof data.serverNow === 'number' && Number.isFinite(data.serverNow)) {
        serverOffsetRef.current = data.serverNow - Date.now();
        setNow(data.serverNow);
      }
      if (typeof data.coins === 'number' && Number.isFinite(data.coins)) {
        onBalanceChange(data.coins);
      }
      if (res.status === 403 && data.banned && data.ban) {
        setBursting(false);
        setTaps(0);
        onBanned(data.ban);
        return;
      }
      if (res.status === 401) {
        setBursting(false);
        setTaps(0);
        onUnauthorized();
        return;
      }
      if (res.status === 429) {
        if (typeof data.lastStarAt === 'number') setLastDropTs(data.lastStarAt);
        if (typeof data.starStreak === 'number') setStreak(data.starStreak);
        setBursting(false);
        setTaps(0);
        const msg = data.error || 'Günlük yıldız hakkın henüz dolmadı.';
        setErrorMsg(msg);
        onNotify?.('Bekleme süresi devam ediyor', msg, 'warning');
        return;
      }
      if (!res.ok || !data.drop) {
        throw new Error(data.error || 'Yıldız patlatılamadı. Lütfen tekrar dene.');
      }

      const loot = findLootEntry(data.drop.rarity);
      const streakBonus =
        typeof data.streakBonus === 'number' ? data.streakBonus : data.drop.streakBonus;
      const totalReward =
        typeof data.totalReward === 'number' ? data.totalReward : data.drop.coins + streakBonus;

      flashAlphaRef.current = 0.85;
      emitBurst([loot.ringColor, '#38BDF8', '#F59E0B', '#6366F1', '#FFFFFF'], 72);
      if (soundEnabled) playRarityReveal(loot.soundTier);

      window.setTimeout(() => {
        setBursting(false);
        setTaps(0);
        setRevealed({loot, streakBonus});
        setLastDropTs(typeof data.lastStarAt === 'number' ? data.lastStarAt : data.drop!.openedAt);
        if (typeof data.starStreak === 'number') setStreak(data.starStreak);
        setHistory((prev) => [data.drop!, ...prev.filter((h) => h.id !== data.drop!.id)].slice(0, 20));
        onNotify?.(`+${totalReward} Coin eklendi`, `${loot.name} ödülü sunucuda hesabına işlendi.`, 'success');
      }, 360);
    } catch (err) {
      setBursting(false);
      setTaps(0);
      setErrorMsg(err instanceof Error ? err.message : 'Bağlantı hatası oluştu.');
    } finally {
      setClaiming(false);
    }
  };

  const totalEarned = useMemo(
    () => history.reduce((acc, h) => acc + h.coins + h.streakBonus, 0),
    [history]
  );

  const chargeScale = taps === 0 ? 1 : taps === 1 ? 1.12 : taps === 2 ? 1.24 : 1.45;

  return (
    <div className="custom-scroll h-full overflow-y-auto p-4 md:p-6 animate-view-enter">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Günlük Yıldız Patlat
            </h1>
            <p className="mt-1 text-[13.5px] text-slate-500">
              Her 24 saatte bir gizemli yıldız patlat: içinden Kara Delik, Nötron Yıldızı,
              Süpernova veya diğer gök cisimleri çıkabilir.
            </p>
          </div>

          <div className="flex items-center gap-3 text-[12.5px] font-semibold tabular-nums">
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-800">
              <Flame className="h-4 w-4 text-amber-500" />
              <span>{streak} Gün Seri</span>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-sky-800">
              <Coins className="h-4 w-4 text-sky-600" />
              <span>Toplam +{totalEarned} Coin</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Interactive Daily Star Chamber */}
          <div className="glass-panel relative flex min-h-[430px] flex-col items-center justify-center overflow-hidden rounded-3xl p-6 text-center lg:col-span-7">
            <canvas
              ref={canvasRef}
              className="pointer-events-none absolute inset-0 h-full w-full z-20"
            />

            {revealed ? (
              <div className="relative z-10 flex flex-col items-center animate-view-enter">
                <div
                  className="mb-5 flex h-28 w-28 items-center justify-center rounded-full shadow-[0_20px_50px_-10px_rgba(37,99,235,0.35)]"
                  style={{background: revealed.loot.orbGradient}}
                >
                  <LootGlyph rarity={revealed.loot.rarity} size={62} />
                </div>

                <span className={`rounded-lg border px-3 py-1 text-[11.5px] font-bold ${revealed.loot.colorBg} ${revealed.loot.colorText}`}>
                  {revealed.loot.tierLabel}
                </span>

                <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-slate-900">
                  {revealed.loot.name}!
                </h2>
                <p className="mt-1.5 max-w-sm text-[13.5px] text-slate-600">
                  {revealed.loot.desc}
                </p>

                <div className="mt-5 inline-flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-2.5 font-mono text-xl font-bold text-amber-700 tabular-nums">
                  <Coins className="h-5 w-5 text-amber-500" />
                  <span>+{revealed.loot.coins + revealed.streakBonus} Coin</span>
                </div>
                {revealed.streakBonus > 0 && (
                  <p className="mt-1.5 text-[12px] font-medium text-emerald-600">
                    ({revealed.loot.coins} ödül + {revealed.streakBonus} seri bonusu)
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setRevealed(null)}
                  className="btn-liquid mt-6 rounded-xl border border-slate-900/10 bg-white px-6 py-2.5 text-[13px] font-semibold text-slate-700"
                >
                  Harika, Kapat
                </button>
              </div>
            ) : loadingStatus ? (
              <div className="relative z-10 flex flex-col items-center text-slate-500">
                <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full border border-sky-200 bg-sky-50 text-sky-600">
                  <Orbit className="h-9 w-9 animate-spin" />
                </div>
                <p className="text-[13.5px] font-medium">Günlük yıldız durumu kontrol ediliyor...</p>
              </div>
            ) : canOpen ? (
              <div className="relative z-10 flex flex-col items-center">
                <button
                  type="button"
                  onClick={handleStarTap}
                  disabled={claiming}
                  className="group relative flex h-44 w-44 items-center justify-center rounded-full focus:outline-none disabled:cursor-wait"
                  aria-label="Günlük yıldızı şarj et ve patlat"
                >
                  {/* Orbiting rings */}
                  <div
                    className="absolute inset-0 rounded-full border-2 border-sky-400/40 transition-transform duration-300 group-hover:scale-105"
                    style={{transform: `scale(${chargeScale})`}}
                  />
                  <div
                    className="absolute inset-3 rounded-full border border-indigo-400/40"
                    style={{
                      transform: `scale(${chargeScale}) rotate(${taps * 45}deg)`,
                      transition: 'transform 260ms cubic-bezier(0.16,1,0.3,1)',
                    }}
                  />
                  {/* Main Core */}
                  <div
                    className="flex h-32 w-32 items-center justify-center rounded-full bg-gradient-to-br from-sky-300 via-blue-600 to-indigo-700 text-white shadow-[0_22px_55px_-12px_rgba(37,99,235,0.65)] transition-transform duration-200 active:scale-95"
                    style={{transform: `scale(${chargeScale * (bursting ? 1.2 : 1)})`}}
                  >
                    <Star
                      className={`h-14 w-14 fill-white transition-transform duration-200 ${
                        taps === 2 ? 'animate-spin' : ''
                      }`}
                    />
                  </div>
                </button>

                <h2 className="mt-7 font-display text-xl font-bold text-slate-900">
                  {taps === 0
                    ? 'Bugünkü Yıldızın Hazır!'
                    : taps === 1
                      ? 'Enerji Yükseliyor... (2 dokunuş kaldı)'
                      : 'Patlamak Üzere! (Son dokunuş)'}
                </h2>
                <p className="mt-1.5 max-w-sm text-[13px] text-slate-500">
                  {taps === 0
                    ? 'Yıldıza 3 kez dokunarak çekirdeğini kır ve içinden çıkacak nadir gök cismini gör.'
                    : 'Devam et ve çekirdeği çatlat!'}
                </p>

                {/* 3-step charge bar */}
                <div className="mt-5 flex items-center gap-2">
                  {[1, 2, 3].map((step) => (
                    <div
                      key={step}
                      className={`h-2 w-12 rounded-full transition-all duration-200 ${
                        taps >= step
                          ? 'bg-gradient-to-r from-sky-500 to-indigo-600'
                          : 'bg-slate-200'
                      }`}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="relative z-10 flex flex-col items-center">
                <div className="mb-4 flex h-24 w-24 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-400">
                  <Orbit className="h-11 w-11" />
                </div>
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-sky-600">
                  <Clock className="h-3.5 w-3.5" />
                  Sonraki yıldız oluşuyor
                </span>
                <div className="mt-2 font-mono text-4xl font-bold tracking-tight text-slate-900 tabular-nums">
                  {formatCountdown(remainingMs)}
                </div>
                <p className="mt-2 max-w-sm text-[13px] text-slate-500">
                  Bugünkü hakkını kullandın. Yarın tekrar gelerek serini koru ve her 3 günde bir
                  ekstra seri bonusu kazan!
                </p>
              </div>
            )}
            {errorMsg && (
              <div className="relative z-10 mt-4 max-w-sm rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12px] font-medium text-rose-700">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Right Column: Odds Table & History */}
          <div className="space-y-5 lg:col-span-5">
            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-3.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-sky-600" />
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Olasılıklar ve Ödüller
                  </h3>
                </div>
                <span className="text-[11px] font-medium text-slate-400">Kota dengeli</span>
              </div>

              <div className="space-y-2">
                {COSMIC_LOOT_TABLE.map((entry) => (
                  <div
                    key={entry.rarity}
                    className="flex items-center justify-between rounded-xl border border-slate-900/[0.06] bg-white/80 px-3 py-2.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <LootGlyph rarity={entry.rarity} size={30} />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-slate-900">
                          {entry.name}
                        </div>
                        <div className="text-[11px] text-slate-500">{entry.tierLabel}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono text-[12px] tabular-nums">
                      <span className="text-slate-500">%{entry.chance}</span>
                      <span className="font-bold text-amber-600">+{entry.coins}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <History className="h-4 w-4 text-slate-600" />
                <h3 className="font-display text-base font-bold text-slate-900">Son Açılışlar</h3>
              </div>

              {history.length === 0 ? (
                <p className="py-4 text-center text-[12.5px] text-slate-400">
                  Henüz yıldız patlatmadın. İlk şansını soldan dene!
                </p>
              ) : (
                <div className="custom-scroll max-h-[190px] space-y-1.5 overflow-y-auto pr-1">
                  {history.slice(0, 8).map((rec) => (
                    <div
                      key={rec.id}
                      className="flex items-center justify-between rounded-lg bg-slate-900/[0.03] px-3 py-2 text-[12.5px]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <LootGlyph rarity={rec.rarity} size={22} />
                        <span className="truncate font-medium text-slate-800">{rec.name}</span>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11.5px] tabular-nums">
                        <span className="font-semibold text-amber-600">
                          +{rec.coins + rec.streakBonus}
                        </span>
                        <span className="text-slate-400">
                          {new Date(rec.openedAt).toLocaleDateString('tr-TR', {
                            day: '2-digit',
                            month: 'short',
                          })}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
