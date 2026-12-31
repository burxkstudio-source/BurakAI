import {useEffect, useRef, useState} from 'react';
import {
  Download,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {BanInfo, GeneratedImageItem} from '../types';
import {COIN_COSTS} from '../types';
import {loadGallery, saveGallery} from '../lib/storage';
import {deleteImageBlob, getImageBlob, saveImageBlob} from '../lib/imageBlobStore';

async function resizeReferenceImage(file: File): Promise<{data: string; mimeType: string; previewUrl: string}> {
  const rawUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Görsel okunamadı'));
      el.src = rawUrl;
    });
    const maxEdge = 768;
    const w = img.naturalWidth || img.width || maxEdge;
    const h = img.naturalHeight || img.height || maxEdge;
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas bağlamı yok');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(img, 0, 0, tw, th);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
    const previewUrl = blob ? URL.createObjectURL(blob) : rawUrl;
    if (blob && previewUrl !== rawUrl) URL.revokeObjectURL(rawUrl);
    return {
      data: dataUrl.split(',')[1] || '',
      mimeType: 'image/jpeg',
      previewUrl,
    };
  } catch {
    URL.revokeObjectURL(rawUrl);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return {
      data: dataUrl.split(',')[1] || '',
      mimeType: file.type || 'image/jpeg',
      previewUrl: dataUrl,
    };
  }
}

function decodeHeaderValue(raw: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

interface ImageStudioProps {
  seedPrompt?: string;
  onConsumeSeedPrompt: () => void;
  coins: number;
  onBalanceChange: (coins: number) => void;
  authToken: string;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
}

const STYLES = [
  {id: '', label: 'Doğal'},
  {id: 'cinematic photography, crisp daylight, shallow depth of field, 35mm lens', label: 'Sinematik'},
  {id: 'cyberpunk neon city, wet reflections, futuristic atmosphere, electric blue and indigo', label: 'Siberpunk'},
  {id: 'minimalist white glass architecture, serene daylight, luxury editorial composition', label: 'Mimari'},
  {id: '3D octane render, tactile porcelain studio lighting, clean materials, modern product art', label: '3D Render'},
  {id: 'editorial digital illustration, bold cohesive palette, clean shapes', label: 'İllüstrasyon'},
];

const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'];

export function ImageStudio({
  seedPrompt,
  onConsumeSeedPrompt,
  coins,
  onBalanceChange,
  authToken,
  onBanned,
  onUnauthorized,
}: ImageStudioProps) {
  const [prompt, setPrompt] = useState('');
  const [stylePreset, setStylePreset] = useState(STYLES[1].id);
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [model, setModel] = useState<
    'auto' | 'flux-1-schnell' | 'pollinations' | 'gemini-3.1-flash-lite-image' | 'gemini-nano-banana-3'
  >('auto');
  const [sourceImage, setSourceImage] = useState<{data: string; mimeType: string; previewUrl: string} | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gallery, setGallery] = useState<GeneratedImageItem[]>(() =>
    loadGallery().map((item) => ({
      ...item,
      imageUrl: item.imageUrl?.startsWith('blob:') ? '' : item.imageUrl,
    }))
  );
  const [lightbox, setLightbox] = useState<GeneratedImageItem | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const sourcePreviewRef = useRef<string | null>(null);

  useEffect(() => {
    if (seedPrompt) {
      setPrompt(seedPrompt);
      onConsumeSeedPrompt();
    }
  }, [seedPrompt, onConsumeSeedPrompt]);

  // Hydrate Blob Object URLs from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    const urlsMap = objectUrlsRef.current;

    const hydrate = async () => {
      const current = loadGallery();
      const hydrated = await Promise.all(
        current.map(async (item) => {
          const blob = await getImageBlob(item.id);
          if (blob) {
            const url = URL.createObjectURL(blob);
            urlsMap.set(item.id, url);
            return {...item, imageUrl: url};
          }
          return item;
        })
      );
      if (cancelled) {
        for (const url of urlsMap.values()) URL.revokeObjectURL(url);
        urlsMap.clear();
        return;
      }
      setGallery(hydrated.filter((item) => Boolean(item.imageUrl)));
    };
    hydrate();

    return () => {
      cancelled = true;
      for (const url of urlsMap.values()) {
        URL.revokeObjectURL(url);
      }
      urlsMap.clear();
      if (sourcePreviewRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(sourcePreviewRef.current);
      }
    };
  }, []);

  useEffect(() => {
    // Store lightweight metadata in localStorage without bloated Base64 or stale blob URLs
    const compact = gallery.slice(0, 10).map((item) => ({
      ...item,
      imageUrl: item.imageUrl.startsWith('blob:') ? '' : item.imageUrl,
    }));
    saveGallery(compact);
  }, [gallery]);

  const handleUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) return;
    if (sourcePreviewRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(sourcePreviewRef.current);
    }
    const resized = await resizeReferenceImage(file);
    sourcePreviewRef.current = resized.previewUrl;
    setSourceImage(resized);
  };

  const generate = async () => {
    if (!prompt.trim() || loading) return;
    if (coins < COIN_COSTS.image) {
      setError('Yetersiz Coin! Görsel üretimi için 5 Coin gerekiyor.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/image/generate', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          prompt: prompt.trim(),
          aspectRatio,
          model,
          stylePreset,
          sourceImage: sourceImage
            ? {data: sourceImage.data, mimeType: sourceImage.mimeType}
            : undefined,
        }),
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.startsWith('image/')) {
        const blob = await res.blob();
        if (!blob.size) {
          throw new Error('Sunucu boş görsel döndürdü.');
        }
        const id = crypto.randomUUID();
        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.set(id, objectUrl);
        saveImageBlob(id, blob).catch(() => {});

        const headerModel = decodeHeaderValue(res.headers.get('X-Burak-Image-Model'));
        const headerLabel = decodeHeaderValue(res.headers.get('X-Burak-Image-Model-Label'));
        const headerRatio = decodeHeaderValue(res.headers.get('X-Burak-Aspect-Ratio'));
        const headerSwitched = decodeHeaderValue(res.headers.get('X-Burak-Switched-From'));
        const headerCoinsRaw = res.headers.get('X-Burak-Remaining-Coins');
        const headerCoins = headerCoinsRaw !== null ? Number(headerCoinsRaw) : NaN;
        if (Number.isFinite(headerCoins) && headerCoins >= 0) {
          onBalanceChange(headerCoins);
        }

        const item: GeneratedImageItem = {
          id,
          prompt: prompt.trim(),
          stylePreset: STYLES.find((s) => s.id === stylePreset)?.label || 'Doğal',
          aspectRatio: headerRatio || aspectRatio,
          model: headerLabel || headerModel || model,
          switchedFrom: headerSwitched,
          imageUrl: objectUrl,
          createdAt: Date.now(),
        };
        setGallery((prev) => {
          const next = [item, ...prev];
          const trimmed = next.slice(0, 10);
          for (const removed of next.slice(10)) {
            const staleUrl = objectUrlsRef.current.get(removed.id);
            if (staleUrl) {
              URL.revokeObjectURL(staleUrl);
              objectUrlsRef.current.delete(removed.id);
            }
            deleteImageBlob(removed.id).catch(() => {});
          }
          return trimmed;
        });
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        imageUrl?: string;
        error?: string;
        coins?: number;
        code?: string;
        model?: string;
        modelLabel?: string;
        switchedFrom?: string;
        aspectRatio?: string;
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
      if (!res.ok || !data.imageUrl) {
        throw new Error(data.error || 'Görsel oluşturulamadı.');
      }

      const item: GeneratedImageItem = {
        id: crypto.randomUUID(),
        prompt: prompt.trim(),
        stylePreset: STYLES.find((s) => s.id === stylePreset)?.label || 'Doğal',
        aspectRatio: data.aspectRatio || aspectRatio,
        model: data.modelLabel || data.model || model,
        switchedFrom: data.switchedFrom,
        imageUrl: data.imageUrl,
        createdAt: Date.now(),
      };
      setGallery((prev) => [item, ...prev].slice(0, 10));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Görsel üretilirken hata oluştu.');
    } finally {
      setLoading(false);
    }
  };

  const removeGalleryItem = (id: string) => {
    const url = objectUrlsRef.current.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrlsRef.current.delete(id);
    }
    deleteImageBlob(id).catch(() => {});
    setGallery((prev) => prev.filter((g) => g.id !== id));
    if (lightbox?.id === id) setLightbox(null);
  };

  const downloadImg = (item: GeneratedImageItem) => {
    const a = document.createElement('a');
    a.href = item.imageUrl;
    a.download = `burakai-${item.id.slice(0, 8)}.png`;
    a.click();
  };

  return (
    <div className="custom-scroll h-full overflow-y-auto p-4 md:p-6 animate-view-enter">
      <div className="mx-auto max-w-6xl space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Resim Stüdyosu
          </h1>
          <p className="mt-1 text-[13.5px] text-slate-500">
            Fikirlerini yüksek çözünürlüklü görsellere dönüştür veya mevcut bir görseli düzenle.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="glass-panel rounded-2xl p-5 space-y-5 lg:col-span-5">
            <div>
              <label className="mb-2 block text-[12.5px] font-semibold text-slate-700">
                Görsel Tarifi
              </label>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={4}
                placeholder="Örn: Gün doğumu ışığında bembeyaz cam mimarili fütüristik İstanbul..."
                className="custom-scroll w-full resize-none rounded-xl border border-slate-900/10 bg-white/80 p-3.5 text-[14px] leading-relaxed text-slate-900 placeholder-slate-400 outline-none transition focus:border-sky-500/60 focus:bg-white"
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-slate-700">
                  Kaynak Görsel (İsteğe Bağlı)
                </span>
                {sourceImage && (
                  <button
                    type="button"
                    onClick={() => {
                      if (sourcePreviewRef.current?.startsWith('blob:')) {
                        URL.revokeObjectURL(sourcePreviewRef.current);
                      }
                      sourcePreviewRef.current = null;
                      setSourceImage(null);
                    }}
                    className="text-[11.5px] font-medium text-rose-600 hover:text-rose-500"
                  >
                    Kaldır
                  </button>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUpload(f);
                  e.target.value = '';
                }}
              />
              {sourceImage ? (
                <div className="overflow-hidden rounded-xl border border-slate-900/10">
                  <img
                    src={sourceImage.previewUrl}
                    alt="Kaynak görsel"
                    className="h-32 w-full object-cover"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="btn-liquid flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 py-3.5 text-[12.5px] font-medium text-slate-600"
                >
                  <Upload className="h-4 w-4" />
                  Düzenlemek için görsel yükle
                </button>
              )}
            </div>

            <div>
              <span className="mb-2 block text-[12.5px] font-semibold text-slate-700">Stil</span>
              <div className="flex flex-wrap gap-1.5">
                {STYLES.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => setStylePreset(s.id)}
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
                      stylePreset === s.id
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'btn-liquid border border-slate-900/[0.07] bg-white text-slate-600'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <span className="mb-2 block text-[12.5px] font-semibold text-slate-700">
                  En-Boy Oranı
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {RATIOS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setAspectRatio(r)}
                      className={`rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] font-medium transition ${
                        aspectRatio === r
                          ? 'bg-sky-600 text-white'
                          : 'border border-slate-900/[0.08] bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="mb-2 block text-[12.5px] font-semibold text-slate-700">Motor</span>
                <select
                  value={model}
                  onChange={(e) =>
                    setModel(
                      e.target.value as
                        | 'auto'
                        | 'flux-1-schnell'
                        | 'pollinations'
                        | 'gemini-3.1-flash-lite-image'
                        | 'gemini-nano-banana-3'
                    )
                  }
                  className="w-full rounded-xl border border-slate-900/10 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-800 outline-none focus:border-sky-500"
                >
                  <option value="auto">Otomatik (FLUX.1 Schnell → Pollinations)</option>
                  <option value="flux-1-schnell">FLUX.1 Schnell · Cloudflare</option>
                  <option value="pollinations">Pollinations.ai (Ücretsiz Yedek)</option>
                  <option value="gemini-3.1-flash-lite-image">Gemini Flash Lite (Düzenleme)</option>
                  <option value="gemini-nano-banana-3">Gemini Nano Banana 3 (HD)</option>
                </select>
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] leading-relaxed text-rose-700">
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={generate}
              disabled={loading || !prompt.trim()}
              className="btn-liquid-primary flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Görsel Oluşturuluyor...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Oluştur (-{COIN_COSTS.image} Coin)
                </>
              )}
            </button>
          </div>

          <div className="lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[13px] font-semibold text-slate-700">Galeri</span>
              <span className="text-[12px] text-slate-500 tabular-nums">
                {gallery.length} görsel
              </span>
            </div>

            {gallery.length === 0 ? (
              <div className="glass-panel flex min-h-[380px] flex-col items-center justify-center rounded-2xl p-8 text-center">
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-200/70 bg-indigo-50 text-indigo-600">
                  <ImageIcon className="h-7 w-7" />
                </div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  İlk görselini oluştur
                </h3>
                <p className="mt-1.5 max-w-sm text-[13px] text-slate-500">
                  Sol taraftaki tarif alanına hayalindeki sahneyi yaz, stil ve en-boy oranını seç.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {gallery.map((item) => (
                  <div key={item.id} className="group glass-panel overflow-hidden rounded-2xl">
                    <button
                      type="button"
                      onClick={() => setLightbox(item)}
                      className="relative block aspect-video w-full overflow-hidden bg-slate-100"
                    >
                      <img
                        src={item.imageUrl}
                        alt={item.prompt}
                        className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                      />
                    </button>
                    <div className="p-3.5">
                      <p className="line-clamp-2 text-[12.5px] leading-relaxed text-slate-800">
                        {item.prompt}
                      </p>
                      <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="truncate">
                          {item.model} · {item.stylePreset} · {item.aspectRatio}
                          {item.switchedFrom ? ` (yedek)` : ''}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => downloadImg(item)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                            title="İndir"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeGalleryItem(item.id)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                            title="Sil"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {lightbox && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-md"
          onClick={() => setLightbox(null)}
        >
          <div
            className="glass-panel max-h-[92vh] max-w-4xl overflow-hidden rounded-2xl p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-4">
              <p className="truncate text-sm font-medium text-slate-900">{lightbox.prompt}</p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadImg(lightbox)}
                  className="btn-liquid-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold"
                >
                  <Download className="h-3.5 w-3.5" />
                  İndir
                </button>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <img
              src={lightbox.imageUrl}
              alt={lightbox.prompt}
              className="max-h-[76vh] w-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
