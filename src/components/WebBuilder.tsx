import {useEffect, useState} from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  Globe,
  Loader2,
  Maximize2,
  Monitor,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  X,
} from 'lucide-react';
import type {AppSettings, BanInfo, PoolModelSnapshot, SavedWebProject} from '../types';
import {COIN_COSTS} from '../types';
import {loadWebProjects, saveWebProjects} from '../lib/storage';
import {DEEP_MODEL_ORDER} from '../lib/modelModes';

interface WebBuilderProps {
  seedPrompt?: string;
  onConsumeSeedPrompt: () => void;
  incomingHtml?: string | null;
  onConsumeIncomingHtml: () => void;
  coins: number;
  onBalanceChange: (coins: number) => void;
  settings: AppSettings;
  onPoolUpdate: (models: PoolModelSnapshot[]) => void;
  authToken: string;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
}

const TEMPLATES = [
  'Modern beyaz temalı bir yapay zeka SaaS açılış sayfası tasarla',
  'İstanbul’da butik kahve markası için sıcak ve şık tek sayfalık web sitesi',
  'Minimalist bir yazılım geliştirici portföy ve proje vitrini oluştur',
  'Yeni nesil kablosuz kulaklık için ürün lansman sayfası kodla',
];

export function WebBuilder({
  seedPrompt,
  onConsumeSeedPrompt,
  incomingHtml,
  onConsumeIncomingHtml,
  coins,
  onBalanceChange,
  settings,
  onPoolUpdate,
  authToken,
  onBanned,
  onUnauthorized,
}: WebBuilderProps) {
  const [prompt, setPrompt] = useState('');
  const [currentHtml, setCurrentHtml] = useState('');
  const [activeTitle, setActiveTitle] = useState('Yeni Proje');
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [lastModelLabel, setLastModelLabel] = useState<string | null>(null);
  const [projects, setProjects] = useState<SavedWebProject[]>(() => loadWebProjects());

  useEffect(() => {
    saveWebProjects(projects);
  }, [projects]);

  useEffect(() => {
    if (seedPrompt) {
      setPrompt(seedPrompt);
      onConsumeSeedPrompt();
    }
  }, [seedPrompt, onConsumeSeedPrompt]);

  useEffect(() => {
    if (incomingHtml) {
      setCurrentHtml(incomingHtml);
      setActiveTitle('Sohbetten Önizleme');
      setViewMode('preview');
      onConsumeIncomingHtml();
    }
  }, [incomingHtml, onConsumeIncomingHtml]);

  const generateSite = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text || loading) return;
    if (coins < COIN_COSTS.builder) {
      setError('Yetersiz Coin! Web Oluşturucu için 3 Coin gerekiyor.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/builder/generate', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          prompt: text,
          currentHtml: currentHtml || undefined,
          preferredOrder: settings.pinnedModelId
            ? [settings.pinnedModelId, ...DEEP_MODEL_ORDER]
            : DEEP_MODEL_ORDER,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        html?: string;
        label?: string;
        coins?: number;
        code?: string;
        error?: string;
        pool?: PoolModelSnapshot[];
        banned?: boolean;
        ban?: BanInfo;
      };
      if (typeof data.coins === 'number' && Number.isFinite(data.coins)) {
        onBalanceChange(data.coins);
      }
      if (res.status === 403 && data.banned && data.ban) {
        onBanned(data.ban);
        return;
      }
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (data.pool) onPoolUpdate(data.pool);
      if (!res.ok || !data.html) {
        throw new Error(data.error || 'Sayfa oluşturulamadı.');
      }

      setCurrentHtml(data.html);
      setLastModelLabel(data.label || null);
      setViewMode('preview');

      const title = text.slice(0, 38);
      setActiveTitle(title);
      const saved: SavedWebProject = {
        id: crypto.randomUUID(),
        title,
        prompt: text,
        html: data.html,
        modelLabel: data.label,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setProjects((prev) => [saved, ...prev].slice(0, 12));
      setPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Üretim sırasında hata oluştu.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!currentHtml) return;
    try {
      await navigator.clipboard.writeText(currentHtml);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleDownload = () => {
    if (!currentHtml) return;
    const blob = new Blob([currentHtml], {type: 'text/html;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeTitle.toLowerCase().replace(/[^a-z0-9]+/gi, '-') || 'burakai-site'}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const iframeWidth =
    viewport === 'desktop' ? '100%' : viewport === 'tablet' ? '768px' : '390px';

  return (
    <div className="flex h-full flex-col gap-4 p-4 md:p-6 animate-view-enter">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Web Oluşturucu
          </h1>
          <p className="text-[13px] text-slate-500">
            Tek bir cümleyle canlı, responsive HTML/Tailwind web siteleri üret ve anında geliştir.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-slate-900/[0.08] bg-white/85 p-1 shadow-sm">
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                viewMode === 'preview'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              Önizleme
            </button>
            <button
              type="button"
              onClick={() => setViewMode('code')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                viewMode === 'code'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" />
              Kod
            </button>
          </div>

          {viewMode === 'preview' && currentHtml && (
            <div className="hidden items-center gap-1 rounded-xl border border-slate-900/[0.08] bg-white/85 p-1 shadow-sm sm:flex">
              {(
                [
                  {id: 'desktop', icon: Monitor, title: 'Masaüstü'},
                  {id: 'tablet', icon: Tablet, title: 'Tablet'},
                  {id: 'mobile', icon: Smartphone, title: 'Mobil'},
                ] as const
              ).map(({id, icon: Icon, title}) => (
                <button
                  key={id}
                  type="button"
                  title={title}
                  onClick={() => setViewport(id)}
                  className={`rounded-lg p-1.5 transition ${
                    viewport === id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
          )}

          {currentHtml && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                className="btn-liquid inline-flex items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white px-3 py-2 text-[12px] font-medium text-slate-700"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Kopyalandı' : 'Kopyala'}
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="btn-liquid-emerald inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] font-semibold text-emerald-800"
              >
                <Download className="h-3.5 w-3.5" />
                HTML İndir
              </button>
              <button
                type="button"
                onClick={() => setFullscreen(true)}
                className="btn-liquid flex h-9 w-9 items-center justify-center rounded-xl border border-slate-900/10 bg-white text-slate-700"
                title="Tam ekran önizle"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="glass-panel flex flex-col gap-4 rounded-2xl p-4 lg:col-span-4">
          <div className="space-y-2">
            <label className="block text-[12.5px] font-semibold text-slate-700">
              {currentHtml ? 'Düzenleme veya Yeni Özellik İste' : 'Nasıl bir web sitesi oluşturalım?'}
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              placeholder={
                currentHtml
                  ? 'Örn: Fiyatlandırma bölümü ekle, butonlara su dolma efekti ver...'
                  : 'Örn: Modern bir spor salonu için şık açılış sayfası...'
              }
              className="custom-scroll w-full resize-none rounded-xl border border-slate-900/10 bg-white/80 p-3 text-[13.5px] leading-relaxed text-slate-900 placeholder-slate-400 outline-none focus:border-emerald-500/60 focus:bg-white"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12px] text-rose-700">
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => generateSite()}
              disabled={loading || !prompt.trim()}
              className="btn-liquid-emerald flex flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 py-2.5 text-[13.5px] font-semibold text-emerald-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Kodlanıyor...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  {currentHtml ? 'Güncelle' : 'Oluştur'} (-{COIN_COSTS.builder} Coin)
                </>
              )}
            </button>
            {currentHtml && (
              <button
                type="button"
                onClick={() => {
                  setCurrentHtml('');
                  setActiveTitle('Yeni Proje');
                  setLastModelLabel(null);
                }}
                className="btn-liquid rounded-xl border border-slate-900/10 bg-white px-3.5 py-2.5 text-[12.5px] font-medium text-slate-600"
              >
                Sıfırla
              </button>
            )}
          </div>

          {lastModelLabel && (
            <div className="text-[11.5px] text-slate-500">
              Son üretim: <span className="font-semibold text-emerald-600">{lastModelLabel}</span>
            </div>
          )}

          <div className="space-y-1.5 border-t border-slate-900/[0.065] pt-3">
            <div className="text-[11.5px] font-semibold text-slate-500">Hazır Fikirler</div>
            <div className="space-y-1.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setPrompt(t)}
                  className="btn-liquid block w-full rounded-lg border border-slate-900/[0.07] bg-white px-3 py-2 text-left text-[12px] font-medium text-slate-700"
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {projects.length > 0 && (
            <div className="custom-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto border-t border-slate-900/[0.065] pt-3">
              <div className="text-[11.5px] font-semibold text-slate-500">Kayıtlı Projeler</div>
              {projects.map((p) => (
                <div
                  key={p.id}
                  className="group flex items-center justify-between rounded-lg bg-slate-900/[0.03] px-2.5 py-2 text-[12px] transition hover:bg-slate-900/[0.065]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCurrentHtml(p.html);
                      setActiveTitle(p.title);
                      setLastModelLabel(p.modelLabel || null);
                      setViewMode('preview');
                    }}
                    className="min-w-0 flex-1 truncate text-left font-medium text-slate-800"
                  >
                    {p.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => setProjects((prev) => prev.filter((item) => item.id !== p.id))}
                    className="rounded p-1 text-slate-400 opacity-0 transition hover:text-rose-600 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="glass-panel flex min-h-[420px] flex-col overflow-hidden rounded-2xl lg:col-span-8">
          {!currentHtml ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-200/70 bg-emerald-50 text-emerald-600">
                <Globe className="h-7 w-7" />
              </div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                Canlı Önizleme Alanı
              </h3>
              <p className="mt-1.5 max-w-sm text-[13px] text-slate-500">
                Soldaki alana istediğin web sitesini tarif ettiğinde kod burada canlı olarak
                çalışır.
              </p>
            </div>
          ) : viewMode === 'preview' ? (
            <div className="flex flex-1 justify-center bg-slate-100/80 p-2">
              <iframe
                title="burakai-rebuilded Web Önizleme"
                srcDoc={currentHtml}
                sandbox="allow-scripts allow-forms"
                style={{width: iframeWidth, transition: 'width 260ms cubic-bezier(0.16,1,0.3,1)'}}
                className="h-full min-h-[380px] rounded-xl border border-slate-900/10 bg-white shadow-lg"
              />
            </div>
          ) : (
            <pre className="custom-scroll flex-1 overflow-auto bg-[#0F172A] p-4 font-mono text-[12.5px] leading-relaxed text-slate-100">
              <code>{currentHtml}</code>
            </pre>
          )}
        </div>
      </div>

      {fullscreen && currentHtml && (
        <div className="fixed inset-0 z-[95] flex flex-col bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <span className="font-display text-sm font-bold text-slate-900">{activeTitle}</span>
            <button
              type="button"
              onClick={() => setFullscreen(false)}
              className="btn-liquid inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              <X className="h-4 w-4" />
              Kapat
            </button>
          </div>
          <iframe
            title="Tam Ekran Önizleme"
            srcDoc={currentHtml}
            sandbox="allow-scripts allow-forms"
            className="flex-1 w-full bg-white"
          />
        </div>
      )}
    </div>
  );
}
