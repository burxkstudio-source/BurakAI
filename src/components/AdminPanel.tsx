import {useCallback, useEffect, useState} from 'react';
import {
  Ban,
  CheckCircle2,
  Database,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';
import type {AuthUser, BanInfo} from '../types';
import type {NoticeTone} from './NotificationCenter';

interface IpBanRow {
  ip: string;
  username: string | null;
  banUntil: number | null;
  reason: string;
  createdAt: number;
  createdBy: string | null;
}

interface LoggedMessageRow {
  id: string;
  userId: string | null;
  username: string;
  role: string;
  content: string;
  modelId: string | null;
  provider: string | null;
  ip: string | null;
  createdAt: number;
}

interface ProviderStatuses {
  gemini: boolean;
  groq: boolean;
  openai: boolean;
}

interface AdminPanelProps {
  authToken: string;
  currentUser: AuthUser;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
  onNotify?: (title: string, message?: string, tone?: NoticeTone) => void;
}

const DURATION_OPTIONS = [
  {label: '1 Saat', hours: 1, permanent: false},
  {label: '24 Saat', hours: 24, permanent: false},
  {label: '7 Gün', hours: 24 * 7, permanent: false},
  {label: '30 Gün', hours: 24 * 30, permanent: false},
  {label: 'Kalıcı', hours: 0, permanent: true},
];

function formatExpiry(banUntil: number | null): string {
  if (banUntil === null) return 'Kalıcı';
  if (banUntil <= Date.now()) return 'Süresi Doldu';
  return new Date(banUntil).toLocaleString('tr-TR');
}

export function AdminPanel({
  authToken,
  currentUser,
  onBanned,
  onUnauthorized,
  onNotify,
}: AdminPanelProps) {
  const [tab, setTab] = useState<'users' | 'ips' | 'messages'>('users');
  const [loading, setLoading] = useState(true);
  const [storageMode, setStorageMode] = useState<'d1' | 'memory'>('memory');
  const [providers, setProviders] = useState<ProviderStatuses>({
    gemini: false,
    groq: false,
    openai: false,
  });
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [ipBans, setIpBans] = useState<IpBanRow[]>([]);
  const [messages, setMessages] = useState<LoggedMessageRow[]>([]);
  const [messageSearch, setMessageSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // User ban modal/inline state
  const [banTarget, setBanTarget] = useState<AuthUser | null>(null);
  const [durationIdx, setDurationIdx] = useState(1); // 24 saat default
  const [banReason, setBanReason] = useState('Platform kurallarına aykırı kullanım.');
  const [alsoBanIp, setAlsoBanIp] = useState(true);

  // Manual IP ban state
  const [manualIp, setManualIp] = useState('');
  const [manualDurationIdx, setManualDurationIdx] = useState(1);
  const [manualReason, setManualReason] = useState('Yetkisiz veya kötüye kullanım.');

  const notify = (title: string, msg?: string, tone: NoticeTone = 'info') => {
    onNotify?.(title, msg, tone);
  };

  const loadOverview = useCallback(
    async (q?: string) => {
      setLoading(true);
      setError(null);
      try {
        const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
        const res = await fetch(`/api/admin/overview${qs}`, {
          headers: {Authorization: `Bearer ${authToken}`},
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          storageMode?: 'd1' | 'memory';
          providers?: ProviderStatuses;
          users?: AuthUser[];
          ipBans?: IpBanRow[];
          messages?: LoggedMessageRow[];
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
          throw new Error(data.error || 'Yönetim verileri yüklenemedi.');
        }
        setStorageMode(data.storageMode ?? 'memory');
        if (data.providers) setProviders(data.providers);
        setUsers(data.users ?? []);
        setIpBans(data.ipBans ?? []);
        setMessages(data.messages ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Veri yüklenemedi.');
      } finally {
        setLoading(false);
      }
    },
    [authToken, onBanned, onUnauthorized]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const applyUserBan = async () => {
    if (!banTarget) return;
    const opt = DURATION_OPTIONS[durationIdx] ?? DURATION_OPTIONS[1];
    setBusyId(banTarget.id);
    setError(null);
    try {
      const res = await fetch('/api/admin/ban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          userId: banTarget.id,
          durationHours: opt.hours,
          permanent: opt.permanent,
          reason: banReason.trim() || 'Platform kurallarına aykırı kullanım.',
          alsoBanIp,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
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
        throw new Error(data.error || 'Ban işlemi başarısız.');
      }
      notify(`@${banTarget.username} yasaklandı`, opt.label, 'warning');
      setBanTarget(null);
      await loadOverview(messageSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ban uygulanamadı.');
    } finally {
      setBusyId(null);
    }
  };

  const applyManualIpBan = async (e: React.FormEvent) => {
    e.preventDefault();
    const ip = manualIp.trim();
    if (!ip) return;
    const opt = DURATION_OPTIONS[manualDurationIdx] ?? DURATION_OPTIONS[1];
    setBusyId(`ip:${ip}`);
    setError(null);
    try {
      const res = await fetch('/api/admin/ban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          ip,
          durationHours: opt.hours,
          permanent: opt.permanent,
          reason: manualReason.trim() || 'Yetkisiz veya kötüye kullanım.',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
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
        throw new Error(data.error || 'IP yasaklanamadı.');
      }
      notify(`${ip} yasaklandı`, opt.label, 'warning');
      setManualIp('');
      await loadOverview(messageSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'IP yasaklanamadı.');
    } finally {
      setBusyId(null);
    }
  };

  const unbanUser = async (user: AuthUser) => {
    setBusyId(user.id);
    setError(null);
    try {
      const res = await fetch('/api/admin/unban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({userId: user.id}),
      });
      if (!res.ok) throw new Error('Ban kaldırılamadı.');
      notify(`@${user.username} yasağı kaldırıldı`, undefined, 'success');
      await loadOverview(messageSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İşlem başarısız.');
    } finally {
      setBusyId(null);
    }
  };

  const unbanIp = async (ip: string) => {
    setBusyId(`unban-ip:${ip}`);
    setError(null);
    try {
      const res = await fetch('/api/admin/unban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ip}),
      });
      if (!res.ok) throw new Error('IP yasağı kaldırılamadı.');
      notify(`${ip} yasağı kaldırıldı`, undefined, 'success');
      await loadOverview(messageSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İşlem başarısız.');
    } finally {
      setBusyId(null);
    }
  };

  const deleteLoggedMessage = async (id: string) => {
    setBusyId(`msg:${id}`);
    setError(null);
    try {
      const res = await fetch(`/api/admin/messages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {Authorization: `Bearer ${authToken}`},
      });
      if (!res.ok) throw new Error('Mesaj silinemedi.');
      setMessages((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mesaj silinemedi.');
    } finally {
      setBusyId(null);
    }
  };

  const activeBansCount = users.filter((u) => u.isBanned).length;

  return (
    <div className="custom-scroll h-full overflow-y-auto p-4 md:p-6 animate-view-enter">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 shadow-sm">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                Ban & Yönetim
              </h1>
              <p className="text-[13px] text-slate-500">
                Kullanıcı hesaplarını, IP yasaklarını ve mesaj kayıtlarını yönet.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12px] font-semibold ${
                storageMode === 'd1'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              <Database className="h-3.5 w-3.5" />
              {storageMode === 'd1'
                ? 'Cloudflare D1 Aktif'
                : 'Sunucu Belleği (D1 anahtarları bekleniyor)'}
            </span>

            <button
              type="button"
              onClick={() => loadOverview(messageSearch)}
              disabled={loading}
              className="btn-liquid inline-flex items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white px-3.5 py-2 text-[12px] font-semibold text-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Yenile
            </button>
          </div>
        </div>

        {/* Provider & Summary Strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="glass-panel rounded-2xl px-4 py-3.5">
            <div className="text-[11.5px] font-medium text-slate-500">Kayıtlı Kullanıcı</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {users.length}
            </div>
          </div>
          <div className="glass-panel rounded-2xl px-4 py-3.5">
            <div className="text-[11.5px] font-medium text-slate-500">Aktif Hesap / IP Banı</div>
            <div className="mt-1 font-mono text-xl font-bold text-rose-600 tabular-nums">
              {activeBansCount} / {ipBans.length}
            </div>
          </div>
          <div className="glass-panel rounded-2xl px-4 py-3.5">
            <div className="text-[11.5px] font-medium text-slate-500">Kayıtlı Mesaj</div>
            <div className="mt-1 font-mono text-xl font-bold text-sky-700 tabular-nums">
              {messages.length}
            </div>
          </div>
          <div className="glass-panel rounded-2xl px-4 py-3.5">
            <div className="text-[11.5px] font-medium text-slate-500">Model Sağlayıcılar</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] font-semibold">
              {(
                [
                  {name: 'Gemini', ok: providers.gemini},
                  {name: 'Groq', ok: providers.groq},
                  {name: 'OpenAI', ok: providers.openai},
                ] as const
              ).map((p) => (
                <span
                  key={p.name}
                  className={`inline-flex items-center gap-1 ${
                    p.ok ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      p.ok ? 'bg-emerald-500' : 'bg-slate-300'
                    }`}
                  />
                  {p.name}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-900/[0.08] bg-white/85 p-1 shadow-sm">
          {[
            {id: 'users', label: `Kullanıcılar & Ban (${users.length})`, icon: Users},
            {id: 'ips', label: `IP Yasakları (${ipBans.length})`, icon: Ban},
            {id: 'messages', label: `Mesaj Kayıtları (${messages.length})`, icon: MessageSquare},
          ].map(({id, label, icon: Icon}) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id as 'users' | 'ips' | 'messages')}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-[12.5px] font-semibold transition whitespace-nowrap ${
                tab === id
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] font-medium text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="glass-panel flex min-h-[260px] items-center justify-center rounded-2xl">
            <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
          </div>
        ) : (
          <>
            {tab === 'users' && (
              <div className="space-y-3">
                {users.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-[13px] text-slate-500">
                    Henüz kayıtlı kullanıcı bulunmuyor.
                  </div>
                ) : (
                  users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    return (
                      <div
                        key={u.id}
                        className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl px-4 py-3.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[14px] font-bold text-slate-900">
                              @{u.username}
                            </span>
                            <span
                              className={`text-[11px] font-semibold ${
                                u.role === 'admin' ? 'text-violet-700' : 'text-slate-500'
                              }`}
                            >
                              {u.role === 'admin' ? 'Yönetici' : 'Kullanıcı'}
                            </span>
                            {u.isBanned ? (
                              <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-rose-600">
                                <Ban className="h-3 w-3" />
                                Yasaklı ({formatExpiry(u.banUntil)})
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-emerald-600">
                                <CheckCircle2 className="h-3 w-3" />
                                Aktif
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-slate-500">
                            <span className="font-mono">IP: {u.lastIp || 'bilinmiyor'}</span>
                            <span>Kayıt: {new Date(u.createdAt).toLocaleDateString('tr-TR')}</span>
                            {u.banReason && (
                              <span className="text-rose-600">Neden: {u.banReason}</span>
                            )}
                          </div>
                        </div>

                        {!isSelf && (
                          <div className="flex items-center gap-2">
                            {u.isBanned ? (
                              <button
                                type="button"
                                disabled={busyId === u.id}
                                onClick={() => unbanUser(u)}
                                className="btn-liquid-emerald inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-[12px] font-semibold text-emerald-800 disabled:opacity-50"
                              >
                                <Unlock className="h-3.5 w-3.5" />
                                Yasağı Kaldır
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setBanTarget(u);
                                  setBanReason('Platform kurallarına aykırı kullanım.');
                                  setAlsoBanIp(true);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12px] font-semibold text-rose-700 transition hover:bg-rose-100"
                              >
                                <Ban className="h-3.5 w-3.5" />
                                Yasakla
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {tab === 'ips' && (
              <div className="space-y-4">
                <form
                  onSubmit={applyManualIpBan}
                  className="glass-panel grid grid-cols-1 gap-3 rounded-2xl p-4 md:grid-cols-12"
                >
                  <div className="md:col-span-3">
                    <label className="mb-1 block text-[11.5px] font-semibold text-slate-600">
                      IP Adresi
                    </label>
                    <input
                      type="text"
                      value={manualIp}
                      onChange={(e) => setManualIp(e.target.value)}
                      placeholder="örn: 203.0.113.10"
                      className="w-full rounded-xl border border-slate-900/10 bg-white px-3 py-2 font-mono text-[13px] text-slate-900 outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-[11.5px] font-semibold text-slate-600">
                      Süre
                    </label>
                    <select
                      value={manualDurationIdx}
                      onChange={(e) => setManualDurationIdx(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-900/10 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-rose-500"
                    >
                      {DURATION_OPTIONS.map((o, idx) => (
                        <option key={o.label} value={idx}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-5">
                    <label className="mb-1 block text-[11.5px] font-semibold text-slate-600">
                      Yasaklama Nedeni
                    </label>
                    <input
                      type="text"
                      value={manualReason}
                      onChange={(e) => setManualReason(e.target.value)}
                      placeholder="Neden belirtin..."
                      className="w-full rounded-xl border border-slate-900/10 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="flex items-end md:col-span-2">
                    <button
                      type="submit"
                      disabled={!manualIp.trim() || busyId === `ip:${manualIp.trim()}`}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-[13px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-45"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      IP Banla
                    </button>
                  </div>
                </form>

                {ipBans.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-[13px] text-slate-500">
                    Şu an aktif IP yasaklaması yok.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {ipBans.map((b) => (
                      <div
                        key={b.ip}
                        className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl px-4 py-3.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[14px] font-bold text-rose-700">
                              {b.ip}
                            </span>
                            {b.username && (
                              <span className="text-[12px] font-medium text-slate-600">
                                (@{b.username})
                              </span>
                            )}
                            <span className="text-[11.5px] font-semibold text-slate-500">
                              Bitiş: {formatExpiry(b.banUntil)}
                            </span>
                          </div>
                          <div className="text-[12.5px] text-slate-700">{b.reason}</div>
                        </div>
                        <button
                          type="button"
                          disabled={busyId === `unban-ip:${b.ip}`}
                          onClick={() => unbanIp(b.ip)}
                          className="btn-liquid-emerald inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-[12px] font-semibold text-emerald-800 disabled:opacity-50"
                        >
                          <Unlock className="h-3.5 w-3.5" />
                          Kaldır
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'messages' && (
              <div className="space-y-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadOverview(messageSearch);
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <div className="relative min-w-[220px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={messageSearch}
                      onChange={(e) => setMessageSearch(e.target.value)}
                      placeholder="Kullanıcı adına göre filtrele..."
                      className="w-full rounded-xl border border-slate-900/10 bg-white py-2.5 pl-9 pr-3 text-[13px] text-slate-900 outline-none focus:border-sky-500"
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn-liquid rounded-xl border border-slate-900/10 bg-white px-4 py-2.5 text-[12.5px] font-semibold text-slate-700"
                  >
                    Filtrele
                  </button>
                </form>

                {messages.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-[13px] text-slate-500">
                    Kayıtlı mesaj bulunamadı.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {messages.map((m) => (
                      <div
                        key={m.id}
                        className="glass-panel flex items-start justify-between gap-4 rounded-2xl px-4 py-3"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                            <span className="font-mono font-bold text-slate-900">
                              @{m.username}
                            </span>
                            <span
                              className={`font-semibold ${
                                m.role === 'user' ? 'text-sky-700' : 'text-violet-700'
                              }`}
                            >
                              {m.role === 'user' ? 'Kullanıcı' : 'AI Yanıtı'}
                            </span>
                            {m.modelId && (
                              <span className="font-mono text-slate-500">
                                {m.provider ? `${m.provider}/` : ''}
                                {m.modelId}
                              </span>
                            )}
                            {m.ip && (
                              <span className="font-mono text-slate-400">IP: {m.ip}</span>
                            )}
                            <span className="text-slate-400">
                              {new Date(m.createdAt).toLocaleString('tr-TR')}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-700">
                            {m.content}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={busyId === `msg:${m.id}`}
                          onClick={() => deleteLoggedMessage(m.id)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                          title="Mesaj kaydını sil"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Ban Confirmation Modal */}
      {banTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/35 px-4 backdrop-blur-sm"
          onClick={() => setBanTarget(null)}
        >
          <div
            className="glass-panel w-full max-w-md space-y-4 rounded-2xl p-6 animate-view-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600 border border-rose-200">
                <Ban className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  @{banTarget.username} Yasakla
                </h3>
                <p className="text-[12px] text-slate-500">
                  Son IP: {banTarget.lastIp || 'bilinmiyor'}
                </p>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-semibold text-slate-700">
                Ban Süresi
              </label>
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                {DURATION_OPTIONS.map((o, idx) => (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() => setDurationIdx(idx)}
                    className={`rounded-lg py-2 text-[11.5px] font-semibold transition ${
                      durationIdx === idx
                        ? 'bg-rose-600 text-white'
                        : 'border border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-semibold text-slate-700">
                Yasaklama Nedeni
              </label>
              <textarea
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                rows={3}
                className="w-full resize-none rounded-xl border border-slate-900/10 bg-white p-3 text-[13px] text-slate-900 outline-none focus:border-rose-500"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-rose-200/70 bg-rose-50/50 px-3.5 py-2.5 text-[12.5px]">
              <span className="font-medium text-rose-900">
                Aynı zamanda son IP adresini de engelle
              </span>
              <input
                type="checkbox"
                checked={alsoBanIp}
                onChange={(e) => setAlsoBanIp(e.target.checked)}
                className="h-4 w-4 accent-rose-600"
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setBanTarget(null)}
                className="btn-liquid rounded-xl border border-slate-900/10 bg-white px-4 py-2 text-[12.5px] font-semibold text-slate-700"
              >
                Vazgeç
              </button>
              <button
                type="button"
                disabled={busyId === banTarget.id}
                onClick={applyUserBan}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-rose-500 disabled:opacity-55"
              >
                {busyId === banTarget.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Yasaklamayı Uygula
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
