import {useEffect, useMemo, useState} from 'react';
import {Clock, Loader2, RefreshCw, ShieldBan} from 'lucide-react';
import type {BanInfo} from '../types';

interface BannedScreenProps {
  ban: BanInfo;
  onRetryCheck: () => Promise<void>;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) {
    return `${days}g ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function BannedScreen({ban, onRetryCheck}: BannedScreenProps) {
  const [now, setNow] = useState(() => Date.now());
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (ban.banUntil === null) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ban.banUntil]);

  const remainingMs = useMemo(() => {
    if (ban.banUntil === null) return null;
    return Math.max(0, ban.banUntil - now);
  }, [ban.banUntil, now]);

  const expired = remainingMs !== null && remainingMs <= 0;

  const handleRetry = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await onRetryCheck();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="relative z-30 flex h-[100dvh] w-full items-center justify-center bg-gradient-to-br from-[#FFF5F6] via-white to-[#FCECEE] px-4 py-8">
      <div className="animate-view-enter w-full max-w-lg rounded-[30px] border border-rose-200/90 bg-white/92 p-7 text-center shadow-[0_30px_80px_-28px_rgba(225,29,72,0.28)] backdrop-blur-2xl sm:p-9">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 shadow-sm">
          <ShieldBan className="h-8 w-8" />
        </div>

        <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-900 sm:text-[28px]">
          Erişiminiz Engellendi
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-slate-600">
          {ban.scope === 'ip'
            ? 'IP adresiniz bu platformdan yasaklandığı için süre dolana kadar yeni hesap veya farklı bir yoldan giriş yapamazsınız.'
            : 'Hesabınız yönetici tarafından geçici veya kalıcı olarak engellendi.'}
        </p>

        {/* Ban Details Card */}
        <div className="mt-6 space-y-3 rounded-2xl border border-rose-200/75 bg-rose-50/55 p-4 text-left">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-rose-700/80">Kapsam</span>
            <span className="font-semibold text-rose-900">
              {ban.scope === 'ip' ? 'IP Yasaklaması' : 'Hesap Yasaklaması'}
            </span>
          </div>
          {ban.username && (
            <div className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="font-medium text-rose-700/80">Kullanıcı</span>
              <span className="font-mono font-semibold text-slate-900">@{ban.username}</span>
            </div>
          )}
          <div className="border-t border-rose-200/60 pt-3">
            <div className="text-[11.5px] font-semibold uppercase tracking-wide text-rose-700/75">
              Yasaklama Nedeni
            </div>
            <p className="mt-1 text-[13.5px] font-medium leading-relaxed text-slate-800">
              {ban.reason || 'Platform kurallarına aykırı kullanım.'}
            </p>
          </div>
        </div>

        {/* Countdown */}
        <div className="mt-5 flex flex-col items-center justify-center rounded-2xl border border-slate-900/[0.07] bg-white px-4 py-4">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-slate-500">
            <Clock className="h-3.5 w-3.5 text-rose-500" />
            <span>Kalan Süre</span>
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-slate-900 tabular-nums sm:text-3xl">
            {ban.banUntil === null
              ? 'Kalıcı Yasak'
              : expired
                ? 'Süre Doldu'
                : formatCountdown(remainingMs ?? 0)}
          </div>
          {ban.banUntil !== null && !expired && (
            <div className="mt-1 text-[11.5px] text-slate-400">
              Bitiş: {new Date(ban.banUntil).toLocaleString('tr-TR')}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleRetry}
          disabled={checking}
          className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-[13.5px] font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
        >
          {checking ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          {expired ? 'Yeniden Giriş Dene' : 'Durumu Tekrar Kontrol Et'}
        </button>
      </div>
    </div>
  );
}
