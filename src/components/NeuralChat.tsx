import {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Cpu,
  Globe,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  Mic,
  MicOff,
  Paperclip,
  Play,
  Radio,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  Attachment,
  BanInfo,
  ChatMessage,
  Conversation,
  GroundingSource,
  NavSection,
  PoolModelSnapshot,
} from '../types';
import {COIN_COSTS} from '../types';
import {MarkdownMessage} from './MarkdownMessage';
import {BrandMark} from './BrandMark';
import {ModelPowerSlider} from './ModelPowerSlider';
import {DEEP_MODEL_IDS, resolveModelMode} from '../lib/modelModes';
import {playSoftClick} from '../lib/sounds';
import type {NoticeTone} from './NotificationCenter';

interface NeuralChatProps {
  conversation: Conversation | null;
  onUpdateMessages: (convId: string | null, messages: ChatMessage[], firstTitle?: string) => string;
  coins: number;
  onBalanceChange: (coins: number) => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  poolModels: PoolModelSnapshot[];
  onPoolUpdate: (models: PoolModelSnapshot[]) => void;
  onOpenLiveSphere: () => void;
  onNavigate: (section: NavSection, seedPrompt?: string) => void;
  onOpenHtmlPreview: (html: string) => void;
  onNotify?: (title: string, message?: string, tone?: NoticeTone) => void;
  authToken: string;
  onBanned: (ban: BanInfo) => void;
  onUnauthorized: () => void;
}

const SLASH_COMMANDS = [
  {cmd: '/ara ', label: 'Web Arama', desc: 'Güncel bilgileri Google ile araştır', action: 'search' as const},
  {cmd: '/resim ', label: 'Resim Stüdyosu', desc: 'Görsel oluşturmak için stüdyoya geç', action: 'studio' as const},
  {cmd: '/web ', label: 'Web Oluşturucu', desc: 'Tek dosyada web sayfası tasarla', action: 'builder' as const},
  {cmd: '/ozet ', label: 'Özetle', desc: 'Uzun metin veya YouTube linkini özetle', action: 'prompt' as const},
  {cmd: '/kod ', label: 'Kod Yaz', desc: 'Modern TypeScript / React çözümü iste', action: 'prompt' as const},
  {cmd: '/temizle', label: 'Yeni Sohbet', desc: 'Bu konuşmayı kapatıp yenisini aç', action: 'clear' as const},
];

const QUICK_PROMPTS = [
  {
    icon: Search,
    color: 'text-sky-600 bg-sky-50 border-sky-200/70',
    title: 'Bu haftanın yapay zeka haberleri',
    prompt: 'Bu haftanın en önemli yapay zeka haberlerini ve gelişmelerini Türkçe olarak özetle.',
    search: true,
    mode: 'chat' as const,
  },
  {
    icon: ImageIcon,
    color: 'text-indigo-600 bg-indigo-50 border-indigo-200/70',
    title: 'Fütüristik şehir görseli oluştur',
    prompt: 'Gün doğumu ışığında bembeyaz cam mimarili fütüristik İstanbul silueti',
    search: false,
    mode: 'studio' as const,
  },
  {
    icon: LayoutTemplate,
    color: 'text-emerald-600 bg-emerald-50 border-emerald-200/70',
    title: 'SaaS açılış sayfası tasarla',
    prompt: 'Modern beyaz temalı bir yapay zeka SaaS girişimi için şık, animasyonlu açılış sayfası tasarla',
    search: false,
    mode: 'builder' as const,
  },
  {
    icon: Play,
    color: 'text-rose-600 bg-rose-50 border-rose-200/70',
    title: 'YouTube videosu veya link özetle',
    prompt: 'Bir YouTube videosunu veya web bağlantısını nasıl en hızlı şekilde özetleyebilirim? Örnek bir özet formatı göster.',
    search: false,
    mode: 'chat' as const,
  },
];

function updateCardSpotlight(e: React.MouseEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - rect.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - rect.top}px`);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function compressImageToJpeg(
  file: File,
  maxEdge = 1280,
  quality = 0.85
): Promise<{dataUrl: string; base64: string; mimeType: string}> {
  const rawDataUrl = await readFileAsDataUrl(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = rawDataUrl;
    });

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) {
      return {
        dataUrl: rawDataUrl,
        base64: rawDataUrl.split(',')[1] || '',
        mimeType: file.type === 'image/jpg' ? 'image/jpeg' : file.type || 'image/jpeg',
      };
    }

    const scale = Math.min(1, maxEdge / Math.max(w, h));
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2d context');

    // White backing prevents black artifacts for transparent PNGs
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1] || '';
    if (!base64) throw new Error('Empty compressed base64');
    return {dataUrl, base64, mimeType: 'image/jpeg'};
  } catch {
    const mimeType = file.type === 'image/jpg' ? 'image/jpeg' : file.type || 'image/jpeg';
    return {
      dataUrl: rawDataUrl,
      base64: rawDataUrl.split(',')[1] || '',
      mimeType,
    };
  }
}

export function NeuralChat({
  conversation,
  onUpdateMessages,
  coins,
  onBalanceChange,
  settings,
  onUpdateSettings,
  poolModels,
  onPoolUpdate,
  onOpenLiveSphere,
  onNavigate,
  onOpenHtmlPreview,
  onNotify,
  authToken,
  onBanned,
  onUnauthorized,
}: NeuralChatProps) {
  const [input, setInput] = useState('');
  const [useWebSearch, setUseWebSearch] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeStreamStatus, setActiveStreamStatus] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<{stop: () => void} | null>(null);

  const messages = conversation?.messages ?? [];

  const activeMode = useMemo(
    () => resolveModelMode(settings.modelSliderValue),
    [settings.modelSliderValue]
  );

  const geminiReady = useMemo(
    () =>
      poolModels.length === 0 ||
      poolModels.some(
        (m) =>
          (DEEP_MODEL_IDS as readonly string[]).includes(m.id) &&
          m.stats.status !== 'unconfigured'
      ),
    [poolModels]
  );

  const isPinnedDeep = Boolean(
    settings.pinnedModelId && (DEEP_MODEL_IDS as readonly string[]).includes(settings.pinnedModelId)
  );
  const effectiveCost = settings.pinnedModelId
    ? isPinnedDeep
      ? COIN_COSTS.chatDeep
      : COIN_COSTS.chat
    : activeMode.coinCost;
  const isDeepMaxDock = !settings.pinnedModelId && activeMode.zone === 'deep' && activeMode.isMax;
  const isFastMaxDock = !settings.pinnedModelId && activeMode.zone === 'fast' && activeMode.isMax;

  const showSlashMenu = input.startsWith('/') && !input.includes(' ');
  const filteredSlash = useMemo(() => {
    if (!showSlashMenu) return [];
    const q = input.toLowerCase();
    return SLASH_COMMANDS.filter(
      (c) => c.cmd.toLowerCase().startsWith(q) || c.label.toLowerCase().includes(q.slice(1))
    );
  }, [input, showSlashMenu]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({behavior: isStreaming ? 'auto' : 'smooth'});
  }, [messages.length, isStreaming]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const flashNotice = (msg: string, tone: NoticeTone = 'warning') => {
    if (onNotify) {
      onNotify(msg, undefined, tone);
      return;
    }
    setNotice(msg);
    setTimeout(() => setNotice((curr) => (curr === msg ? null : curr)), 3200);
  };

  const handleFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files).slice(0, 4);
    const added: Attachment[] = [];

    for (const file of arr) {
      const isImage = file.type.startsWith('image/');
      const maxSize = isImage ? 14 * 1024 * 1024 : 6 * 1024 * 1024;
      if (file.size > maxSize) {
        flashNotice(
          isImage
            ? `${file.name} 14 MB sınırını aşıyor.`
            : `${file.name} 6 MB sınırını aşıyor.`
        );
        continue;
      }

      try {
        if (isImage) {
          const compressed = await compressImageToJpeg(file);
          if (!compressed.base64) {
            flashNotice(`${file.name} görseli işlenemedi.`);
            continue;
          }
          added.push({
            id: crypto.randomUUID(),
            name: file.name,
            mimeType: compressed.mimeType,
            data: compressed.base64,
            previewUrl: compressed.dataUrl,
          });
        } else {
          const dataUrl = await readFileAsDataUrl(file);
          const base64 = dataUrl.split(',')[1] || '';
          added.push({
            id: crypto.randomUUID(),
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            data: base64,
          });
        }
      } catch {
        flashNotice(`${file.name} okunurken hata oluştu.`);
      }
    }

    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added].slice(0, 4));
      if (added.some((a) => a.mimeType.startsWith('image/'))) {
        flashNotice('Görsel optimize edildi — analiz için hazır.', 'success');
      }
    }
  };

  const toggleVoiceInput = () => {
    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
      return;
    }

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
      flashNotice('Tarayıcın sesli yazmayı desteklemiyor. Chrome veya Edge deneyebilirsin.');
      return;
    }

    const rec = new SR();
    rec.lang = 'tr-TR';
    rec.continuous = false;
    rec.interimResults = true;
    const baseText = input;

    rec.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setInput(baseText ? `${baseText} ${transcript}` : transcript);
    };
    rec.onend = () => setIsRecording(false);
    rec.onerror = () => {
      setIsRecording(false);
      flashNotice('Mikrofon izni alınamadı.');
    };

    recognitionRef.current = rec;
    setIsRecording(true);
    rec.start();
  };

  const stopStreaming = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setActiveStreamStatus(null);
  };

  const sendMessage = async (overrideText?: string, forceSearch?: boolean) => {
    const raw = (overrideText ?? input).trim();
    if ((!raw && attachments.length === 0) || isStreaming) return;

    if (raw.startsWith('/resim ')) {
      onNavigate('studio', raw.slice(7).trim());
      setInput('');
      return;
    }
    if (raw.startsWith('/web ')) {
      onNavigate('builder', raw.slice(5).trim());
      setInput('');
      return;
    }
    if (raw === '/temizle') {
      onUpdateMessages(null, []);
      setInput('');
      return;
    }

    const searchActive = forceSearch ?? (useWebSearch || raw.startsWith('/ara '));
    const cleanedText = raw.startsWith('/ara ')
      ? raw.slice(5).trim()
      : raw.startsWith('/ozet ')
        ? `Şu içeriği anlaşılır başlıklar ve maddelerle Türkçe özetle:\n${raw.slice(6).trim()}`
        : raw.startsWith('/kod ')
          ? `Modern, temiz ve hatasız bir kod çözümü yaz:\n${raw.slice(5).trim()}`
          : raw;

    const usingDeepMode = !settings.pinnedModelId && activeMode.zone === 'deep';
    const currentCost = effectiveCost;

    if (usingDeepMode && coins < currentCost) {
      onUpdateSettings({modelSliderValue: 50});
      flashNotice(
        'Derin Düşünme için en az 2 Coin gerekiyor — Standart moda dönüldü.',
        'warning'
      );
      return;
    }

    if (coins < currentCost) {
      flashNotice('Yetersiz Coin! Günlük Yıldız Patlat ile yeni Coin kazanabilirsin.');
      return;
    }

    if (settings.soundEnabled) playSoftClick();

    const hasImageAttachment = attachments.some((a) => a.mimeType.startsWith('image/'));
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content:
        cleanedText ||
        (hasImageAttachment ? 'Bu görseli detaylı ve anlaşılır şekilde Türkçe analiz et.' : 'Bu eki incele.'),
      createdAt: Date.now(),
      attachments: attachments.length > 0 ? [...attachments] : undefined,
      searchEnabled: searchActive,
    };

    const assistantMsgId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      searchEnabled: searchActive,
    };

    const rawHistory = [...messages, userMsg];
    const cappedHistory = usingDeepMode ? rawHistory.slice(-6) : rawHistory.slice(-12);
    const historyForApi = cappedHistory.map((m) => ({
      role: m.role,
      content: m.content,
      attachments: m.attachments
        ?.filter((a) => a.data)
        .map((a) => ({mimeType: a.mimeType, data: a.data, name: a.name})),
    }));

    const titleCandidate = (cleanedText || attachments[0]?.name || 'Yeni sohbet').slice(0, 42);
    const updatedBase = [...messages, userMsg, assistantMsg];
    const convId = onUpdateMessages(conversation?.id ?? null, updatedBase, titleCandidate);

    setInput('');
    setAttachments([]);
    setIsStreaming(true);
    setActiveStreamStatus('Model havuzu bağlanıyor...');

    const controller = new AbortController();
    abortRef.current = controller;

    let accText = '';
    let accSources: GroundingSource[] = [];
    let metaModelId = '';
    let metaLabel = '';
    let metaTier = '';
    let switchedFrom: string[] = [];
    let deepFallbackTriggered = false;
    let skipDeepFallback = false;

    const triggerDeepFallback = (reason: string) => {
      if (!usingDeepMode || deepFallbackTriggered || skipDeepFallback) return;
      deepFallbackTriggered = true;
      onUpdateSettings({modelSliderValue: 50});
      flashNotice(reason, 'warning');
    };

    const patchAssistant = (patch: Partial<ChatMessage>) => {
      const next = updatedBase.map((m) => (m.id === assistantMsgId ? {...m, ...patch} : m));
      onUpdateMessages(convId, next);
    };

    const effectivePreferredOrder = settings.pinnedModelId
      ? settings.preferredModelOrder
      : hasImageAttachment
        ? ['gemma-4-31b-it', 'gemini-3.5-flash-lite', ...activeMode.preferredOrder, 'gpt-4o-mini']
        : searchActive
          ? ['gemini-3.5-flash-lite', ...activeMode.preferredOrder]
          : activeMode.preferredOrder;
    const strictOrder =
      !settings.pinnedModelId &&
      activeMode.strictOrder &&
      !hasImageAttachment &&
      !searchActive;

    try {
      const response = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          messages: historyForApi,
          useWebSearch: searchActive,
          systemInstruction: settings.systemInstruction,
          preferredOrder: effectivePreferredOrder,
          pinnedModelId: settings.pinnedModelId,
          autoFailover: settings.autoFailover,
          strictOrder,
        }),
      });

      if (!response.ok || !response.body) {
        if (response.status === 405) {
          const isStaticShared = window.location.host.startsWith('ais-pre-');
          const serverHdr = response.headers.get('server') || response.headers.get('x-burakai-backend') || 'statik';
          const allowHdr = response.headers.get('allow');
          throw new Error(
            isStaticShared
              ? `Paylaşılan statik önizleme (${window.location.host}) POST isteklerini kabul etmiyor (HTTP 405). Sohbet için canlı Dev bağlantısını açın veya Node.js sunucusunu çalıştırın.`
              : `Sohbet sunucusuna ulaşılamadı (HTTP 405 · ${window.location.host} · ${serverHdr}${allowHdr ? ` · Allow: ${allowHdr}` : ''}). Bu ortamda /api/chat/stream POST isteği engelleniyor; canlı Node.js sunucusunun (server.ts) çalıştığından emin olun.`
          );
        }
        const errData = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
          coins?: number;
          banned?: boolean;
          ban?: BanInfo;
        };
        if (typeof errData.coins === 'number' && Number.isFinite(errData.coins)) {
          onBalanceChange(errData.coins);
        }
        if (response.status === 403 && errData.banned && errData.ban) {
          skipDeepFallback = true;
          onBanned(errData.ban);
          throw new Error(errData.error || 'Erişiminiz engellendi.');
        }
        if (response.status === 403 && errData.code === 'INSUFFICIENT_COINS') {
          skipDeepFallback = true;
          if (usingDeepMode) onUpdateSettings({modelSliderValue: 50});
          onUpdateMessages(conversation?.id ?? null, messages);
          setInput(raw);
          flashNotice(errData.error || 'Yetersiz kredi! Günlük Yıldız Patlat ile Coin kazanabilirsin.', 'warning');
          return;
        }
        if (response.status === 401) {
          skipDeepFallback = true;
          onUnauthorized();
          throw new Error('Oturum süresi doldu, lütfen yeniden giriş yapın.');
        }
        throw new Error(errData.error || `Sunucu hatası (${response.status})`);
      }

      const headerCoinsRaw = response.headers.get('X-Burak-Remaining-Coins');
      const headerCoins = headerCoinsRaw !== null ? Number(headerCoinsRaw) : NaN;
      if (Number.isFinite(headerCoins) && headerCoins >= 0) {
        onBalanceChange(headerCoins);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';

      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trimEnd();
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payloadRaw = line.slice(5).trim();
            if (!payloadRaw) continue;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(payloadRaw) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (typeof payload.coins === 'number' && Number.isFinite(payload.coins)) {
              onBalanceChange(payload.coins);
            }
            if (currentEvent === 'meta') {
              metaModelId = String(payload.model || '');
              metaLabel = String(payload.label || '');
              metaTier = String(payload.tier || '');
              if (Array.isArray(payload.switchedFrom)) {
                switchedFrom = payload.switchedFrom.map(String);
              }
              if (
                metaModelId &&
                !(DEEP_MODEL_IDS as readonly string[]).includes(metaModelId)
              ) {
                triggerDeepFallback(
                  `Gemini modelleri yanıt vermedi — ${metaLabel || 'yedek model'} ile devam ediliyor ve Standart moda dönüldü.`
                );
              }
              setActiveStreamStatus(`${metaLabel} yanıtlıyor`);
              patchAssistant({
                modelId: metaModelId,
                modelLabel: metaLabel,
                modelTier: metaTier,
                switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
              });
            } else if (currentEvent === 'model_switch') {
              const fromLabel = String(payload.fromLabel || '');
              const nextLabel = String(payload.nextLabel || '');
              setActiveStreamStatus(`${fromLabel} yoğun — ${nextLabel} modeline geçiliyor`);
            } else if (currentEvent === 'delta') {
              const chunk = String(payload.text || '');
              accText += chunk;
              patchAssistant({
                content: accText,
                modelId: metaModelId,
                modelLabel: metaLabel,
                modelTier: metaTier,
                switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
              });
            } else if (currentEvent === 'sources') {
              if (Array.isArray(payload.sources)) {
                accSources = payload.sources as GroundingSource[];
                patchAssistant({content: accText, sources: accSources});
              }
            } else if (currentEvent === 'done') {
              if (Array.isArray(payload.pool)) {
                onPoolUpdate(payload.pool as PoolModelSnapshot[]);
              }
              const doneModelId = String(payload.model || metaModelId);
              const doneLabel = String(payload.label || metaLabel);
              if (
                doneModelId &&
                !(DEEP_MODEL_IDS as readonly string[]).includes(doneModelId)
              ) {
                triggerDeepFallback(
                  `Gemini modelleri yanıt vermedi — ${doneLabel || 'yedek model'} kullanıldı ve Standart moda dönüldü.`
                );
              }
              patchAssistant({
                content: accText || 'Yanıt oluşturulamadı.',
                modelId: doneModelId,
                modelLabel: doneLabel,
                modelTier: String(payload.tier || metaTier),
                latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : undefined,
                switchedFrom: Array.isArray(payload.switchedFrom)
                  ? payload.switchedFrom.map(String)
                  : switchedFrom.length > 0
                    ? switchedFrom
                    : undefined,
                sources: accSources.length > 0 ? accSources : undefined,
              });
            } else if (currentEvent === 'error') {
              if (Array.isArray(payload.pool)) {
                onPoolUpdate(payload.pool as PoolModelSnapshot[]);
              }
              if (!accText) {
                triggerDeepFallback(
                  'Derin Düşünme modellerinden yanıt alınamadı — Standart moda dönüldü.'
                );
              }
              patchAssistant({
                content: accText
                  ? `${accText}\n\n${String(payload.message || 'Bağlantı kesildi.')}`
                  : String(payload.message || 'Bir hata oluştu.'),
                error: true,
                modelLabel: metaLabel || undefined,
              });
            }
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        if (!accText) {
          triggerDeepFallback(
            'Derin Düşünme modellerinden yanıt alınamadı — Standart moda dönüldü.'
          );
        }
        const message = err instanceof Error ? err.message : 'Bağlantı hatası oluştu.';
        patchAssistant({
          content: accText ? `${accText}\n\n${message}` : message,
          error: true,
        });
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setActiveStreamStatus(null);
    }
  };

  const applySlashCommand = (item: (typeof SLASH_COMMANDS)[number]) => {
    if (item.action === 'search') {
      setUseWebSearch(true);
      setInput('/ara ');
    } else if (item.action === 'clear') {
      onUpdateMessages(null, []);
      setInput('');
    } else {
      setInput(item.cmd);
    }
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (filteredSlash.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredSlash.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + filteredSlash.length) % filteredSlash.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applySlashCommand(filteredSlash[slashIndex] ?? filteredSlash[0]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const copyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedMsgId(msg.id);
      setTimeout(() => setCopiedMsgId(null), 1600);
    } catch {
      // ignore
    }
  };

  const activePinnedLabel = settings.pinnedModelId
    ? poolModels.find((m) => m.id === settings.pinnedModelId)?.label ?? settings.pinnedModelId
    : 'Otomatik Havuz';

  return (
    <div
      className="relative flex h-full flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) {
          handleFiles(e.dataTransfer.files);
        }
      }}
    >
      {dragActive && (
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-sky-500/60 bg-sky-50/85 backdrop-blur-sm">
          <div className="text-center">
            <Paperclip className="mx-auto mb-2 h-8 w-8 text-sky-600" />
            <p className="font-display text-lg font-bold text-slate-900">Dosyayı buraya bırak</p>
            <p className="text-xs text-slate-500">Görsel, PDF veya ses dosyası eklenebilir</p>
          </div>
        </div>
      )}

      {/* Hero / Messages Area */}
      <div className="custom-scroll flex-1 overflow-y-auto px-4 pt-4 pb-6 md:px-8">
        {messages.length === 0 ? (
          <div className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center py-6 text-center">
            {/* Elevated Brand Orb Lockup */}
            <div className="relative mb-5 flex items-center justify-center">
              <div
                aria-hidden="true"
                className="animate-orb-float pointer-events-none absolute h-24 w-24 rounded-full"
                style={{
                  background:
                    'radial-gradient(circle, rgba(56,189,248,0.22) 0%, rgba(139,92,246,0.12) 48%, transparent 72%)',
                }}
              />
              <BrandMark
                size={62}
                className="animate-orb-float relative shadow-[0_14px_34px_-12px_rgba(37,99,235,0.38)]"
              />
            </div>

            <h1
              className="text-shimmer font-display text-[clamp(2.45rem,5.4vw,4.25rem)] font-extrabold leading-[1.04] tracking-[-0.04em]"
              style={{textWrap: 'balance'}}
            >
              burakai-rebuilded
            </h1>
            <p className="mt-4 max-w-xl text-[15.5px] leading-relaxed text-slate-600">
              Buz mavisi cam estetiği ve akıllı model havuzu ile kesintisiz sohbet et, güncel web
              araması yap, görsel analiz et veya tek komutta canlı web siteleri oluştur.
            </p>

            {/* Spotlight Action Cards */}
            <div className="mt-9 grid w-full max-w-2xl grid-cols-1 gap-3.5 sm:grid-cols-2">
              {QUICK_PROMPTS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.title}
                    type="button"
                    onMouseMove={updateCardSpotlight}
                    onClick={() => {
                      if (item.mode === 'studio') {
                        onNavigate('studio', item.prompt);
                      } else if (item.mode === 'builder') {
                        onNavigate('builder', item.prompt);
                      } else {
                        sendMessage(item.prompt, item.search);
                      }
                    }}
                    className="glass-card group flex items-center gap-3.5 rounded-2xl px-4 py-4 text-left"
                  >
                    <div
                      className={`relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-transform duration-200 group-hover:scale-110 ${item.color}`}
                    >
                      <Icon className="h-[18px] w-[18px]" />
                    </div>
                    <span className="relative z-10 text-[13.5px] font-semibold text-slate-800 group-hover:text-slate-950">
                      {item.title}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Liquid Water-Fill Primary CTA */}
            <div className="mt-9 flex flex-col items-center gap-3.5">
              <button
                type="button"
                onClick={onOpenLiveSphere}
                className="btn-liquid-primary group inline-flex items-center gap-2.5 rounded-2xl px-8 py-4 text-[15px] font-semibold shadow-[0_14px_34px_-12px_rgba(37,99,235,0.42)]"
              >
                <Radio className="h-[18px] w-[18px] transition-transform group-hover:scale-110" />
                <span>Bağlantıyı Başlat</span>
              </button>
              <div className="flex flex-wrap items-center justify-center gap-2.5 text-[12px] font-medium text-slate-500 tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <span className="status-dot bg-emerald-500" />
                  {poolModels.length} aktif model havuzu
                </span>
                <span aria-hidden="true">·</span>
                <span>Otomatik kota geçişi</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
                <span className="hidden sm:inline">Ctrl+K Hızlı Menü</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-6 pb-4">
            {messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isLastAssistant = !isUser && idx === messages.length - 1;
              return (
                <div
                  key={msg.id}
                  className={`animate-message flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {isUser ? (
                    <div className="max-w-[85%] space-y-2 rounded-[22px] rounded-tr-md bg-gradient-to-br from-slate-900 via-blue-950 to-indigo-950 px-4.5 py-3.5 text-[14.5px] leading-relaxed text-white shadow-[0_14px_30px_-14px_rgba(37,99,235,0.45),inset_0_1px_0_rgba(255,255,255,0.16)]">
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2 pb-1">
                          {msg.attachments.map((att) =>
                            att.previewUrl ? (
                              <img
                                key={att.id}
                                src={att.previewUrl}
                                alt={att.name}
                                className="h-20 w-20 rounded-xl border border-white/25 object-cover shadow-sm"
                              />
                            ) : (
                              <div
                                key={att.id}
                                className="flex items-center gap-1.5 rounded-lg bg-white/15 px-2.5 py-1.5 text-[11.5px]"
                              >
                                <Paperclip className="h-3 w-3" />
                                <span className="max-w-[140px] truncate">{att.name}</span>
                              </div>
                            )
                          )}
                        </div>
                      )}
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    </div>
                  ) : (
                    <div className="group w-full max-w-[96%] space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-500">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-sky-700">
                          <span className="h-1.5 w-1.5 rounded-full bg-gradient-to-r from-sky-500 to-violet-500" />
                          {msg.modelLabel || 'burakai-rebuilded'}
                        </span>
                        {msg.latencyMs && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {(msg.latencyMs / 1000).toFixed(1)}s
                            </span>
                          </>
                        )}
                        {msg.switchedFrom && msg.switchedFrom.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-600">
                              Havuz geçişi: {msg.switchedFrom.join(' → ')} → {msg.modelLabel}
                            </span>
                          </>
                        )}
                        {msg.searchEnabled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-emerald-600">Web destekli</span>
                          </>
                        )}
                      </div>

                      <div
                        className={`rounded-[22px] rounded-tl-md border px-5 py-4 shadow-[0_12px_30px_-20px_rgba(37,99,235,0.2),inset_0_1px_0_rgba(255,255,255,0.92)] ${
                          msg.error
                            ? 'border-rose-200 bg-rose-50/90 text-rose-800'
                            : 'border-slate-900/[0.07] bg-white/88 backdrop-blur-xl'
                        }`}
                      >
                        {!msg.content && isLastAssistant && isStreaming ? (
                          <div className="flex items-center gap-3 py-0.5 text-[13px] font-medium text-slate-600">
                            <span className="inline-flex items-center gap-1.5" aria-hidden="true">
                              <span className="neural-dot neural-dot-1" />
                              <span className="neural-dot neural-dot-2" />
                              <span className="neural-dot neural-dot-3" />
                            </span>
                            <span>{activeStreamStatus || 'Neural Thinking...'}</span>
                          </div>
                        ) : (
                          <MarkdownMessage
                            content={msg.content}
                            streaming={isLastAssistant && isStreaming}
                            onOpenHtmlPreview={onOpenHtmlPreview}
                          />
                        )}

                        {msg.sources && msg.sources.length > 0 && (
                          <div className="mt-3.5 border-t border-slate-900/[0.07] pt-3">
                            <div className="mb-2 text-[11px] font-semibold text-slate-500">
                              Kaynaklar
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {msg.sources.slice(0, 6).map((src) => {
                                let safeUrl: string | null = null;
                                let host = src.url;
                                try {
                                  const parsed = new URL(src.url);
                                  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                    safeUrl = parsed.toString();
                                    host = parsed.hostname.replace(/^www\./, '');
                                  }
                                } catch {
                                  safeUrl = null;
                                }
                                if (!safeUrl) return null;
                                return (
                                  <a
                                    key={safeUrl}
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn-liquid inline-flex items-center gap-1.5 rounded-lg border border-slate-900/[0.08] bg-slate-50 px-2.5 py-1 text-[11.5px] font-medium text-sky-700"
                                  >
                                    <Globe className="h-3 w-3 shrink-0" />
                                    <span className="max-w-[180px] truncate">
                                      {src.title || host}
                                    </span>
                                  </a>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      {msg.content && !(isLastAssistant && isStreaming) && (
                        <div className="flex items-center gap-2 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => copyMessage(msg)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-slate-500 transition hover:bg-slate-900/[0.06] hover:text-slate-900"
                          >
                            {copiedMsgId === msg.id ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {copiedMsgId === msg.id ? 'Kopyalandı' : 'Kopyala'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Notice Toast */}
      {notice && (
        <div className="mx-auto mb-2 max-w-3xl px-4">
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-center text-[12.5px] font-medium text-amber-800 shadow-sm">
            {notice}
          </div>
        </div>
      )}

      {/* Floating Frosted White Command Composer */}
      <div className="shrink-0 px-4 pb-4 md:px-8 md:pb-6">
        <div className="relative mx-auto max-w-3xl">
          {filteredSlash.length > 0 && (
            <div className="glass-panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-2xl p-1.5">
              {filteredSlash.map((item, idx) => (
                <button
                  key={item.cmd}
                  type="button"
                  onClick={() => applySlashCommand(item)}
                  className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition ${
                    idx === slashIndex
                      ? 'bg-sky-50 text-slate-950'
                      : 'text-slate-700 hover:bg-slate-900/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[12.5px] font-semibold text-sky-600">
                      {item.cmd.trim()}
                    </span>
                    <span className="text-[13px] font-medium">{item.label}</span>
                  </div>
                  <span className="hidden text-[11.5px] text-slate-400 sm:inline">
                    {item.desc}
                  </span>
                </button>
              ))}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="relative flex items-center gap-2 rounded-xl border border-slate-900/10 bg-white p-1.5 pr-7 shadow-sm"
                >
                  {att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="h-10 w-10 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                      <Code2 className="h-4 w-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="max-w-[120px] truncate text-[12px] font-medium text-slate-700">
                      {att.name}
                    </div>
                    {att.mimeType.startsWith('image/') && (
                      <div className="text-[10.5px] font-semibold text-sky-600">
                        Görsel analiz hazır
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-900"
                    aria-label="Eki kaldır"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div
            className={`input-dock-glow ${
              isDeepMaxDock ? 'dock-max-deep' : isFastMaxDock ? 'dock-max-fast' : ''
            }`}
          >
            <div className="rounded-[20.5px] bg-white/94 backdrop-blur-2xl">
              <ModelPowerSlider
                value={settings.modelSliderValue}
                onChange={(val) => onUpdateSettings({modelSliderValue: val})}
                coins={coins}
                geminiReady={geminiReady}
                disabled={isStreaming}
                soundEnabled={settings.soundEnabled}
                pinnedModelLabel={settings.pinnedModelId ? activePinnedLabel : null}
                onClearPin={() => onUpdateSettings({pinnedModelId: null, autoFailover: true})}
                onAutoFallback={(reason) => flashNotice(reason, 'warning')}
              />

              <div className="p-3 pt-2">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setSlashIndex(0);
                }}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder='Bir şey sorun veya "/" ile araçları görün...'
                className="custom-scroll max-h-[180px] w-full resize-none bg-transparent px-2.5 pt-1.5 pb-2.5 text-[15px] leading-relaxed text-slate-900 placeholder-slate-400 outline-none"
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,application/pdf,audio/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) handleFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="fab-tool btn-liquid flex h-9 w-9 items-center justify-center rounded-xl border border-slate-900/[0.08] bg-white text-slate-600"
                    title="Dosya veya görsel ekle"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    className={`fab-tool flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                      isRecording
                        ? 'border-rose-300 bg-rose-50 text-rose-600'
                        : 'btn-liquid border-slate-900/[0.08] bg-white text-slate-600'
                    }`}
                    title={isRecording ? 'Dinlemeyi durdur' : 'Sesle yaz'}
                  >
                    {isRecording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setUseWebSearch((v) => !v)}
                    className={`fab-tool inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[12px] font-semibold transition whitespace-nowrap shrink-0 ${
                      useWebSearch
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                        : 'btn-liquid border-slate-900/[0.08] bg-white text-slate-600'
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    Web Arama
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowModelMenu((v) => !v)}
                      className="fab-tool btn-liquid inline-flex h-9 items-center gap-2 rounded-xl border border-slate-900/[0.08] bg-white px-3 text-[12px] font-medium text-slate-700 whitespace-nowrap shrink-0"
                    >
                      <span
                        className={`status-dot ${
                          settings.pinnedModelId &&
                          poolModels.find((m) => m.id === settings.pinnedModelId)?.stats.status ===
                            'cooldown'
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                        }`}
                      />
                      <span className="max-w-[125px] truncate">{activePinnedLabel}</span>
                      <ChevronDown className="h-3 w-3 opacity-60" />
                    </button>

                    {showModelMenu && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => setShowModelMenu(false)} />
                        <div className="glass-panel animate-dropdown absolute bottom-full left-0 z-30 mb-2.5 w-72 rounded-2xl p-2">
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateSettings({pinnedModelId: null, autoFailover: true});
                              setShowModelMenu(false);
                            }}
                            className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition ${
                              settings.pinnedModelId === null
                                ? 'bg-gradient-to-r from-sky-50 to-violet-50/70 text-slate-950'
                                : 'text-slate-700 hover:bg-slate-900/[0.04]'
                            }`}
                          >
                            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-violet-600 text-white">
                              <Sparkles className="h-3.5 w-3.5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12.5px] font-semibold">Otomatik Model Havuzu</span>
                                <span className="status-dot bg-emerald-500" />
                              </div>
                              <div className="text-[11px] text-slate-500">
                                En kaliteli → maksimum limit geçişi
                              </div>
                            </div>
                          </button>
                          <div className="my-1.5 h-px bg-slate-900/[0.07]" />
                          <div className="custom-scroll max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
                            {poolModels.map((m, idx) => {
                              const TierIcon = idx === 0 ? Zap : idx === 1 ? Cpu : Shield;
                              const isCooldown = m.stats.status === 'cooldown';
                              const isUnconfigured = m.stats.status === 'unconfigured';
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => {
                                    onUpdateSettings({pinnedModelId: m.id});
                                    setShowModelMenu(false);
                                  }}
                                  className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left transition ${
                                    settings.pinnedModelId === m.id
                                      ? 'bg-sky-50 text-slate-950'
                                      : 'text-slate-700 hover:bg-slate-900/[0.04]'
                                  } ${isUnconfigured ? 'opacity-65' : ''}`}
                                >
                                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900/[0.05] text-sky-700">
                                    <TierIcon className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="truncate text-[12.5px] font-semibold">
                                        {m.label}
                                      </span>
                                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-semibold">
                                        <span
                                          className={`status-dot ${
                                            isUnconfigured
                                              ? 'bg-slate-300'
                                              : isCooldown
                                                ? 'bg-amber-500'
                                                : 'bg-emerald-500'
                                          }`}
                                        />
                                        <span
                                          className={
                                            isUnconfigured
                                              ? 'text-slate-400'
                                              : isCooldown
                                                ? 'text-amber-600'
                                                : 'text-emerald-600'
                                          }
                                        >
                                          {isUnconfigured
                                            ? 'Anahtar Yok'
                                            : isCooldown
                                              ? `${m.stats.remainingCooldownSec}s`
                                              : 'Hazır'}
                                        </span>
                                      </span>
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                                      {m.provider ? `${m.provider.toUpperCase()} · ` : ''}
                                      {m.tier} · {m.limitLabel}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={stopStreaming}
                    className="fab-tool flex h-10 items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-[12.5px] font-semibold text-white transition hover:bg-rose-500 whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Durdur
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => sendMessage()}
                    disabled={!input.trim() && attachments.length === 0}
                    className="fab-tool btn-liquid-primary flex h-10 items-center gap-1.5 rounded-xl px-4.5 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
                    title={`Gönder (-${effectiveCost} Coin)`}
                  >
                    <ArrowUp className="h-4 w-4" />
                    <span className="font-mono text-[11px] tabular-nums opacity-90">
                      -{effectiveCost}
                    </span>
                  </button>
                )}
              </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
