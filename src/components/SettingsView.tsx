import {useState} from 'react';
import {
  ArrowDown,
  ArrowUp,
  Coins,
  Download,
  Layers,
  Play,
  RefreshCw,
  Sliders,
  Star,
  Trash2,
  User,
} from 'lucide-react';
import type {
  AppSettings,
  Conversation,
  PoolModelSnapshot,
  ProviderStatuses,
  UserProfile,
} from '../types';
import {clearAllLocalData} from '../lib/storage';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  poolModels: PoolModelSnapshot[];
  onRefreshPool: () => void;
  onResetPool: () => void;
  profile: UserProfile;
  onUpdateProfile: (profile: UserProfile) => void;
  conversations: Conversation[];
  coins: number;
  onOpenStarGame: () => void;
  onResetAllData: () => void;
  onReplaySplash: () => void;
  providers?: ProviderStatuses;
  storageMode?: 'd1' | 'memory';
}

export function SettingsView({
  settings,
  onUpdateSettings,
  poolModels,
  onRefreshPool,
  onResetPool,
  profile,
  onUpdateProfile,
  conversations,
  coins,
  onOpenStarGame,
  onResetAllData,
  onReplaySplash,
  providers,
  storageMode,
}: SettingsViewProps) {
  const [tab, setTab] = useState<'pool' | 'appearance' | 'profile'>('pool');
  const [nameDraft, setNameDraft] = useState(profile.name);
  const [emailDraft, setEmailDraft] = useState(profile.email);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const orderedModels = [...poolModels].sort((a, b) => {
    const ia = settings.preferredModelOrder.indexOf(a.id);
    const ib = settings.preferredModelOrder.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const moveModel = (id: string, dir: -1 | 1) => {
    const ids = orderedModels.map((m) => m.id);
    const idx = ids.indexOf(id);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    onUpdateSettings({preferredModelOrder: ids});
  };

  const showSaved = (text: string) => {
    setSavedMsg(text);
    setTimeout(() => setSavedMsg(null), 2400);
  };

  const exportChats = () => {
    const blob = new Blob([JSON.stringify(conversations, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `burakai-rebuilded-sohbetler-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="custom-scroll h-full overflow-y-auto p-4 md:p-6 animate-view-enter">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Ayarlar
            </h1>
            <p className="mt-1 text-[13.5px] text-slate-500">
              Model havuzunu yönet, görsel efektleri ayarla ve profilini düzenle.
            </p>
          </div>
          {savedMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[12.5px] font-semibold text-emerald-700">
              {savedMsg}
            </div>
          )}
        </div>

        <div className="inline-flex items-center gap-1 rounded-xl border border-slate-900/[0.08] bg-white/85 p-1 shadow-sm">
          {[
            {id: 'pool', label: 'Model Havuzu', icon: Layers},
            {id: 'appearance', label: 'Görünüm & Ses', icon: Sliders},
            {id: 'profile', label: 'Profil & Veri', icon: User},
          ].map(({id, label, icon: Icon}) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id as 'pool' | 'appearance' | 'profile')}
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

        {tab === 'pool' && (
          <div className="space-y-5">
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Akıllı Model Havuzu Öncelik Sırası
                  </h2>
                  <p className="text-[12.5px] text-slate-500">
                    Üstteki model kota sınırına veya geçici hataya takılırsa sistem otomatik olarak
                    bir alttaki sağlıklı modele geçer.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onRefreshPool}
                    className="btn-liquid inline-flex items-center gap-1.5 rounded-lg border border-slate-900/10 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Yenile
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onResetPool();
                      showSaved('Havuz sayaçları sıfırlandı.');
                    }}
                    className="btn-liquid rounded-lg border border-slate-900/10 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700"
                  >
                    Sayaçları Sıfırla
                  </button>
                </div>
              </div>

              {providers && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-900/[0.06] bg-slate-50/80 px-4 py-2.5 text-[12px]">
                  <div className="flex flex-wrap items-center gap-4 font-semibold">
                    {(
                      [
                        {label: 'Gemini / Gemma', ok: providers.gemini},
                        {label: 'Groq', ok: providers.groq},
                        {label: 'Cloudflare AI', ok: providers.cloudflare},
                        {label: 'Cerebras', ok: providers.cerebras},
                        {label: 'OpenRouter', ok: providers.openrouter},
                        {label: 'OpenAI', ok: providers.openai},
                      ] as const
                    ).map((p) => (
                      <span
                        key={p.label}
                        className={`inline-flex items-center gap-1.5 ${
                          p.ok ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            p.ok ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        {p.label}: {p.ok ? 'Aktif' : 'Anahtar Yok'}
                      </span>
                    ))}
                  </div>
                  {storageMode && (
                    <span className="font-mono text-[11px] font-medium text-slate-500">
                      Depolama: {storageMode === 'd1' ? 'Cloudflare D1' : 'Sunucu Belleği'}
                    </span>
                  )}
                </div>
              )}

              <div className="space-y-2.5">
                {orderedModels.map((m, idx) => (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-900/[0.075] bg-white/85 px-4 py-3.5 shadow-sm"
                  >
                    <div className="flex min-w-0 items-center gap-3.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 font-mono text-[13px] font-bold text-sky-700 tabular-nums border border-sky-200/70">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-bold text-slate-900">{m.label}</span>
                          {m.provider && (
                            <span className="font-mono text-[10.5px] font-semibold uppercase text-sky-600">
                              {m.provider}
                            </span>
                          )}
                          <span className="text-[11.5px] text-slate-500">
                            {m.tier} · {m.limitLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[12px] text-slate-600">{m.description}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-500 tabular-nums">
                          <span>İstek: {m.stats.requests}</span>
                          <span>Başarı: {m.stats.successes}</span>
                          <span>429 Geçiş: {m.stats.rateLimits}</span>
                          {typeof m.dailyLimit === 'number' && (
                            <span
                              className={
                                (m.dailyUsed ?? 0) >= m.dailyLimit
                                  ? 'font-bold text-rose-600'
                                  : 'text-slate-600'
                              }
                            >
                              Günlük: {m.dailyUsed ?? 0}/{m.dailyLimit}
                            </span>
                          )}
                          {m.stats.lastLatencyMs !== null && (
                            <span>Hız: {(m.stats.lastLatencyMs / 1000).toFixed(1)}s</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span
                        className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${
                          m.stats.status === 'unconfigured'
                            ? 'text-slate-400'
                            : m.stats.status === 'daily_cap'
                              ? 'text-rose-600'
                              : m.stats.status === 'cooldown'
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                        }`}
                      >
                        <span
                          className={`status-dot ${
                            m.stats.status === 'unconfigured'
                              ? 'bg-slate-300'
                              : m.stats.status === 'daily_cap'
                                ? 'bg-rose-500'
                                : m.stats.status === 'cooldown'
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-500'
                          }`}
                        />
                        {m.stats.status === 'unconfigured'
                          ? 'Anahtar Yok'
                          : m.stats.status === 'daily_cap'
                            ? 'Günlük Limit Doldu'
                            : m.stats.status === 'cooldown'
                              ? `Beklemede (${m.stats.remainingCooldownSec}s)`
                              : 'Hazır'}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveModel(m.id, -1)}
                          className="rounded-lg border border-slate-900/10 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 disabled:opacity-30"
                          title="Yukarı taşı"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === orderedModels.length - 1}
                          onClick={() => moveModel(m.id, 1)}
                          className="rounded-lg border border-slate-900/10 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 disabled:opacity-30"
                          title="Aşağı taşı"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-900/[0.07] bg-slate-50/80 px-4 py-3">
                <div>
                  <div className="text-[13.5px] font-semibold text-slate-900">
                    Otomatik Kota Geçişi (Failover)
                  </div>
                  <div className="text-[12px] text-slate-500">
                    Yoğunluk veya hata durumunda sıradaki modele kesintisiz geç
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoFailover}
                  onChange={(e) => onUpdateSettings({autoFailover: e.target.checked})}
                  className="h-4.5 w-4.5 accent-sky-600"
                />
              </label>
            </div>

            <div className="glass-panel rounded-2xl p-5 space-y-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Özel Sistem Talimatı (Kişilik)
              </h3>
              <p className="text-[12.5px] text-slate-500">
                burakai-rebuilded yanıt tarzını özelleştirebilirsin.
              </p>
              <textarea
                value={settings.systemInstruction}
                onChange={(e) => onUpdateSettings({systemInstruction: e.target.value})}
                rows={3}
                placeholder="İsteğe bağlı özel talimat..."
                className="w-full resize-none rounded-xl border border-slate-900/10 bg-white/80 p-3 text-[13.5px] text-slate-900 placeholder-slate-400 outline-none focus:border-sky-500/60"
              />
            </div>
          </div>
        )}

        {tab === 'appearance' && (
          <div className="glass-panel rounded-2xl p-5 space-y-5">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Görsel Efekt Yoğunluğu
              </h2>
              <p className="mt-1 text-[12.5px] text-slate-500">
                Arka plan ipek aurora ışığı, cam halkalar ve dokunuş dalgalarının seviyesini seç.
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {(
                  [
                    {id: 'high', label: 'Yüksek'},
                    {id: 'balanced', label: 'Dengeli'},
                    {id: 'off', label: 'Kapalı'},
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateSettings({ambientEffects: opt.id})}
                    className={`rounded-xl py-2.5 text-[13px] font-semibold transition ${
                      settings.ambientEffects === opt.id
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'btn-liquid border border-slate-900/[0.08] bg-white text-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-900/[0.07] pt-4">
              <div>
                <div className="text-[13.5px] font-semibold text-slate-900">
                  Açılış Animasyonu
                </div>
                <div className="text-[12px] text-slate-500">
                  burakai-rebuilded açılış animasyonunu tekrar izle
                </div>
              </div>
              <button
                type="button"
                onClick={onReplaySplash}
                className="btn-liquid inline-flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-[12.5px] font-semibold text-sky-700"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Tekrar Oynat
              </button>
            </div>

            <label className="flex cursor-pointer items-center justify-between border-t border-slate-900/[0.07] pt-4">
              <div>
                <div className="text-[13.5px] font-semibold text-slate-900">Ses Efektleri</div>
                <div className="text-[12px] text-slate-500">
                  Yıldız Patlat ve gönderim tıklama seslerini etkinleştir
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.soundEnabled}
                onChange={(e) => onUpdateSettings({soundEnabled: e.target.checked})}
                className="h-4.5 w-4.5 accent-sky-600"
              />
            </label>
          </div>
        )}

        {tab === 'profile' && (
          <div className="space-y-5">
            <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-600">
                  <Coins className="h-5 w-5" />
                </div>
                <div>
                  <div className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                    {coins.toFixed(1)} Coin
                  </div>
                  <div className="text-[12px] text-slate-500">
                    Her 24 saatte 1 yıldız patlatarak Kara Delik (+50) ve kozmik ödüller kazanabilirsin.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenStarGame}
                className="btn-liquid-amber inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] font-semibold text-amber-800"
              >
                <Star className="h-4 w-4" />
                Yıldız Patlat’a Git
              </button>
            </div>

            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-lg font-bold text-slate-900">Profil Bilgileri</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-slate-600">
                    Ad Soyad
                  </label>
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    className="w-full rounded-xl border border-slate-900/10 bg-white px-3.5 py-2.5 text-[13.5px] text-slate-900 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-slate-600">
                    E-posta
                  </label>
                  <input
                    type="email"
                    value={emailDraft}
                    onChange={(e) => setEmailDraft(e.target.value)}
                    className="w-full rounded-xl border border-slate-900/10 bg-white px-3.5 py-2.5 text-[13.5px] text-slate-900 outline-none focus:border-sky-500"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onUpdateProfile({
                    name: nameDraft.trim() || profile.name,
                    email: emailDraft.trim() || profile.email,
                  });
                  showSaved('Profil güncellendi.');
                }}
                className="btn-liquid-primary rounded-xl px-5 py-2 text-[13px] font-semibold"
              >
                Kaydet
              </button>
            </div>

            <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-5">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">Veri Yönetimi</h3>
                <p className="text-[12px] text-slate-500">
                  Sohbetlerini JSON olarak dışa aktar veya yerel tercihleri temizle. Coin bakiyen
                  sunucuda güvenle korunur.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={exportChats}
                  disabled={conversations.length === 0}
                  className="btn-liquid inline-flex items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white px-3.5 py-2 text-[12.5px] font-medium text-slate-700 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  Dışa Aktar
                </button>
                {!confirmClear ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12.5px] font-semibold text-rose-700 transition hover:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Tümünü Temizle
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        clearAllLocalData();
                        onResetAllData();
                        setConfirmClear(false);
                        showSaved('Yerel veriler sıfırlandı.');
                      }}
                      className="rounded-xl bg-rose-600 px-3.5 py-2 text-[12.5px] font-semibold text-white hover:bg-rose-500"
                    >
                      Evet, Sil
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-600 hover:bg-slate-50"
                    >
                      Vazgeç
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
