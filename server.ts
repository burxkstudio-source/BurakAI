import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI, LiveServerMessage, Modality} from '@google/genai';
import {WebSocketServer} from 'ws';
import {
  classifyError,
  getOrderedCandidates,
  getPoolSnapshot,
  recordAttempt,
  recordFailure,
  recordSuccess,
  resetPoolStats,
} from './server/modelPool.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Lazy server-side Gemini clients (avoids boot warnings and reads runtime env)
let cachedAi: GoogleGenAI | null = null;
let cachedLiveAi: GoogleGenAI | null = null;

function getAi(): GoogleGenAI {
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
    });
  }
  return cachedAi;
}

function getLiveAi(): GoogleGenAI {
  if (!cachedLiveAi) {
    cachedLiveAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
    });
  }
  return cachedLiveAi;
}

const app = express();
app.use(express.json({limit: '16mb'}));

app.options('/api/*', (_req, res) => {
  res.setHeader('Allow', 'GET, POST, OPTIONS');
  res.status(204).end();
});

const DEFAULT_SYSTEM_INSTRUCTION = `Sen burakai-rebuilded'sın — Burak Eren Kısa'nın sıfırdan yenileyerek geliştirdiği modern, hızlı, zeki ve samimi Türkçe yapay zeka çalışma alanı asistanısın.
- Varsayılan olarak kullanıcının dilinde (Türkçe) doğal, akıcı ve net yanıtlar ver.
- Kod yazarken temiz, modern ve hatasız çözümler sun; Markdown ve kod bloklarını özenle biçimlendir.
- Gereksiz giriş cümlelerinden kaçın, doğrudan faydalı ve etkileyici yanıt ver.
- Bir URL veya YouTube linki paylaşıldığında içeriği anlaşılır başlıklarla ve maddelerle özetle.`;

function formatFriendlyError(err: unknown): string {
  const info = classifyError(err);
  if (info.isAuthError) {
    return 'API anahtarı doğrulanamadı. Lütfen Settings > Secrets panelindeki GEMINI_API_KEY ayarını kontrol et.';
  }
  if (info.isRateLimit) {
    return 'Şu an model havuzundaki kotalar geçici olarak yoğun. Birkaç saniye içinde tekrar dene veya Ayarlar bölümünden faturalandırmalı bir anahtar bağla.';
  }
  return `İstek tamamlanamadı: ${info.message.slice(0, 180)}`;
}

// Health & Model Pool endpoints
app.get('/api/pool/status', (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    models: getPoolSnapshot(),
    timestamp: Date.now(),
  });
});

app.post('/api/pool/reset', (_req, res) => {
  resetPoolStats();
  res.json({
    ok: true,
    models: getPoolSnapshot(),
  });
});

// Check if text contains any URL
function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>"']+/gi);
  return matches ? Array.from(new Set(matches)).slice(0, 5) : [];
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    mimeType: string;
    data: string;
    name?: string;
  }>;
}

// Streaming Neural Chat endpoint with Model Pool cascade + Google Search & URL Context
app.post('/api/chat/stream', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({
      error: 'Sunucuda GEMINI_API_KEY tanımlı değil. Settings > Secrets panelinden ekleyebilirsin.',
    });
    return;
  }

  const {
    messages = [],
    useWebSearch = false,
    systemInstruction,
    preferredOrder,
    pinnedModelId,
    autoFailover = true,
  } = (req.body ?? {}) as {
    messages: IncomingMessage[];
    useWebSearch?: boolean;
    systemInstruction?: string;
    preferredOrder?: string[];
    pinnedModelId?: string | null;
    autoFailover?: boolean;
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({error: 'Gönderilecek mesaj bulunamadı.'});
    return;
  }

  const lastUserMsg = messages[messages.length - 1];
  const detectedUrls = extractUrls(lastUserMsg?.content || '');
  const useUrlContext = detectedUrls.length > 0;

  // Build stateless multi-turn input array (keep binary attachments on recent turns to prevent payload bloat)
  const recentMessages = messages.slice(-16);
  const inputSteps = recentMessages.map((msg, idx) => {
    const contentBlocks: Array<Record<string, unknown>> = [];
    const includeBinary = idx >= recentMessages.length - 4;
    if (msg.role === 'user' && Array.isArray(msg.attachments) && includeBinary) {
      for (const att of msg.attachments) {
        if (!att?.data || !att?.mimeType) continue;
        const normalizedMime =
          att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        if (normalizedMime.startsWith('image/')) {
          contentBlocks.push({
            type: 'image',
            mime_type: normalizedMime,
            data: att.data,
          });
        } else if (normalizedMime.startsWith('audio/')) {
          contentBlocks.push({
            type: 'audio',
            mime_type: normalizedMime,
            data: att.data,
          });
        } else if (normalizedMime === 'application/pdf') {
          contentBlocks.push({
            type: 'document',
            mime_type: normalizedMime,
            data: att.data,
          });
        }
      }
    }
    if (msg.content && msg.content.trim().length > 0) {
      contentBlocks.push({
        type: 'text',
        text: msg.content,
      });
    }
    if (contentBlocks.length === 0) {
      contentBlocks.push({type: 'text', text: ' '});
    }
    return msg.role === 'assistant'
      ? {type: 'model_output' as const, content: contentBlocks}
      : {type: 'user_input' as const, content: contentBlocks};
  });

  // Set up SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sendEvent = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  const candidates = getOrderedCandidates(preferredOrder, pinnedModelId, autoFailover);
  const effectiveSystem = systemInstruction?.trim()
    ? `${DEFAULT_SYSTEM_INSTRUCTION}\n\nEk Kullanıcı Talimatı:\n${systemInstruction.trim()}`
    : DEFAULT_SYSTEM_INSTRUCTION;

  let succeeded = false;
  let lastError: unknown = null;
  const switchedFrom: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    if (clientClosed) break;
    const candidate = candidates[i];
    const startTime = Date.now();
    recordAttempt(candidate.id);

    sendEvent('meta', {
      model: candidate.id,
      label: candidate.label,
      tier: candidate.tier,
      attempt: i + 1,
      totalCandidates: candidates.length,
      switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
      searchEnabled: useWebSearch,
      urlContextEnabled: useUrlContext,
    });

    const tools: Array<Record<string, unknown>> = [];
    if (useWebSearch && candidate.supportsSearch) {
      tools.push({type: 'google_search'});
    }
    if (useUrlContext) {
      tools.push({type: 'url_context'});
    }

    let emittedAnyText = false;
    const sources: Array<{url: string; title?: string}> = [];
    const seenUrls = new Set<string>();

    try {
      const requestPayload: Record<string, unknown> = {
        model: candidate.id,
        input: inputSteps,
        system_instruction: effectiveSystem,
        stream: true,
        store: false,
      };
      if (tools.length > 0) {
        requestPayload.tools = tools;
      }
      if (candidate.defaultThinkingLevel && !useWebSearch) {
        requestPayload.generation_config = {
          thinking_level: candidate.defaultThinkingLevel,
        };
      }

      const ai = getAi();
      const stream = (await ai.interactions.create(
        requestPayload as unknown as Parameters<typeof ai.interactions.create>[0]
      )) as unknown as AsyncIterable<Record<string, unknown>>;

      for await (const event of stream) {
        if (clientClosed) break;
        const evType = event.event_type as string | undefined;

        if (evType === 'step.delta') {
          const delta = event.delta as {type?: string; text?: string; annotations?: Array<{type?: string; url?: string; title?: string}>} | undefined;
          if (delta?.type === 'text' && delta.text) {
            emittedAnyText = true;
            sendEvent('delta', {text: delta.text});
          }
          if (delta?.annotations) {
            for (const ann of delta.annotations) {
              if (ann.type === 'url_citation' && ann.url && !seenUrls.has(ann.url)) {
                seenUrls.add(ann.url);
                sources.push({url: ann.url, title: ann.title});
              }
            }
          }
        } else if (evType === 'step.stop' || evType === 'interaction.completed') {
          const step = event.step as {type?: string; content?: Array<{type?: string; annotations?: Array<{type?: string; url?: string; title?: string}>}>} | undefined;
          if (step?.type === 'model_output' && Array.isArray(step.content)) {
            for (const block of step.content) {
              if (block.type === 'text' && Array.isArray(block.annotations)) {
                for (const ann of block.annotations) {
                  if (ann.type === 'url_citation' && ann.url && !seenUrls.has(ann.url)) {
                    seenUrls.add(ann.url);
                    sources.push({url: ann.url, title: ann.title});
                  }
                }
              }
            }
          }
          const completedInteraction = event.interaction as {
            steps?: Array<{type?: string; content?: Array<{type?: string; annotations?: Array<{type?: string; url?: string; title?: string}>}>}>;
          } | undefined;
          if (completedInteraction?.steps) {
            for (const s of completedInteraction.steps) {
              if (s.type === 'model_output' && Array.isArray(s.content)) {
                for (const block of s.content) {
                  if (block.type === 'text' && Array.isArray(block.annotations)) {
                    for (const ann of block.annotations) {
                      if (ann.type === 'url_citation' && ann.url && !seenUrls.has(ann.url)) {
                        seenUrls.add(ann.url);
                        sources.push({url: ann.url, title: ann.title});
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (sources.length > 0) {
        sendEvent('sources', {sources});
      }

      recordSuccess(candidate.id, Date.now() - startTime);
      sendEvent('done', {
        model: candidate.id,
        label: candidate.label,
        tier: candidate.tier,
        latencyMs: Date.now() - startTime,
        switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
        pool: getPoolSnapshot(),
      });
      succeeded = true;
      break;
    } catch (err) {
      lastError = err;
      const info = recordFailure(candidate.id, err);
      console.warn(`[ModelPool] ${candidate.id} failed (${info.status}): ${info.message.slice(0, 140)}`);

      if (emittedAnyText) {
        // Already streamed partial text — don't silently restart mid-sentence
        sendEvent('error', {
          message: formatFriendlyError(err),
          pool: getPoolSnapshot(),
        });
        succeeded = true;
        break;
      }

      if (!info.retryable || i === candidates.length - 1) {
        break;
      }

      switchedFrom.push(candidate.label);
      sendEvent('model_switch', {
        from: candidate.id,
        fromLabel: candidate.label,
        reason: info.isRateLimit ? 'Kota yoğunluğu' : 'Geçici hata',
        nextLabel: candidates[i + 1].label,
      });
    }
  }

  if (!succeeded && !clientClosed) {
    sendEvent('error', {
      message: formatFriendlyError(lastError),
      pool: getPoolSnapshot(),
    });
  }

  if (!res.writableEnded) {
    res.end();
  }
});

app.all('/api/chat/stream', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({
    error: `/api/chat/stream yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`,
  });
});

// Web Oluşturucu: generate a complete standalone HTML page with Tailwind CDN via Model Pool
app.post('/api/builder/generate', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({
      error: 'Sunucuda GEMINI_API_KEY tanımlı değil. Settings > Secrets panelinden ekleyebilirsin.',
    });
    return;
  }

  const {prompt, currentHtml, preferredOrder} = (req.body ?? {}) as {
    prompt?: string;
    currentHtml?: string;
    preferredOrder?: string[];
  };

  if (!prompt || !prompt.trim()) {
    res.status(400).json({error: 'Lütfen oluşturulacak web sitesini tarif et.'});
    return;
  }

  const builderSystem = `Sen dünya standartlarında bir kıdemli frontend tasarımcısı ve yazılım mühendisisin.
Görevin, kullanıcının isteğine göre TEK DOSYALIK, eksiksiz, responsive, çarpıcı ve hatasız bir HTML5 web sayfası üretmek.
Kurallar:
- Yalnızca ham HTML kodu döndür. Markdown kod çiti (\`\`\`html veya \`\`\`) veya açıklama metni KESİNLİKLE yazma.
- <!doctype html> ile başla ve </html> ile bitir.
- <script src="https://cdn.tailwindcss.com"></script> ve uygun Google Fonts kullan.
- Tüm metinleri kullanıcı hangi dilde istediyse o dilde (varsayılan Türkçe) yaz.
- Gerçekçi içerik, akıcı CSS animasyonları, güzel tipografi, SVG ikonlar ve çalışan JavaScript etkileşimleri ekle (sekmeler, mobil menü, modal, form bildirimi gibi).
- Harici bozulabilecek kırık görsel URL'leri kullanma; bunun yerine kaliteli CSS gradyanları, geometrik SVG illüstrasyonlar ve estetik tipografik kartlar kullan.`;

  const userInput = currentHtml?.trim()
    ? `Mevcut HTML kodunu şu kullanıcı talimatına göre geliştir ve eksiksiz güncel HTML'i döndür:\n\nTalimat: ${prompt.trim()}\n\nMevcut HTML:\n${currentHtml.slice(0, 32000)}`
    : `Şu web sitesini sıfırdan tasarla ve kodla:\n\n${prompt.trim()}`;

  const candidates = getOrderedCandidates(preferredOrder, null, true);
  let lastError: unknown = null;

  for (const candidate of candidates) {
    const startTime = Date.now();
    recordAttempt(candidate.id);
    try {
      const interaction = await getAi().interactions.create({
        model: candidate.id,
        input: userInput,
        system_instruction: builderSystem,
        generation_config: {
          thinking_level: candidate.defaultThinkingLevel ?? 'low',
        },
        store: false,
      });

      let html = (interaction.output_text ?? '').trim();
      // Strip markdown fences if model included them
      html = html.replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/i, '').trim();

      if (!html.toLowerCase().includes('<html') && !html.toLowerCase().includes('<!doctype')) {
        html = `<!doctype html>\n<html lang="tr">\n<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /><script src="https://cdn.tailwindcss.com"></script></head>\n<body>\n${html}\n</body>\n</html>`;
      }

      recordSuccess(candidate.id, Date.now() - startTime);
      res.json({
        ok: true,
        html,
        model: candidate.id,
        label: candidate.label,
        latencyMs: Date.now() - startTime,
        pool: getPoolSnapshot(),
      });
      return;
    } catch (err) {
      lastError = err;
      const info = recordFailure(candidate.id, err);
      if (!info.retryable) break;
    }
  }

  res.status(502).json({
    error: formatFriendlyError(lastError),
    pool: getPoolSnapshot(),
  });
});

// Resim Stüdyosu: real image generation & editing
app.post('/api/image/generate', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({
      error: 'Sunucuda GEMINI_API_KEY tanımlı değil. Settings > Secrets panelinden ekleyebilirsin.',
    });
    return;
  }

  const {
    prompt,
    aspectRatio = '1:1',
    model = 'gemini-3.1-flash-lite-image',
    stylePreset,
    sourceImage,
  } = (req.body ?? {}) as {
    prompt?: string;
    aspectRatio?: string;
    model?: string;
    stylePreset?: string;
    sourceImage?: {data: string; mimeType: string};
  };

  if (!prompt || !prompt.trim()) {
    res.status(400).json({error: 'Lütfen oluşturulacak görseli tarif et.'});
    return;
  }

  const allowedRatios = new Set(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']);
  const safeRatio = allowedRatios.has(aspectRatio) ? aspectRatio : '1:1';
  const safeModel =
    model === 'gemini-nano-banana-3' ? 'gemini-nano-banana-3' : 'gemini-3.1-flash-lite-image';

  const finalPrompt = stylePreset?.trim()
    ? `${prompt.trim()}. Style: ${stylePreset.trim()}. High quality, crisp details, professional composition.`
    : prompt.trim();

  const inputPayload = sourceImage?.data && sourceImage?.mimeType
    ? [
        {
          type: 'image' as const,
          data: sourceImage.data,
          mime_type: sourceImage.mimeType,
        },
        {
          type: 'text' as const,
          text: finalPrompt,
        },
      ]
    : finalPrompt;

  try {
    const interaction = await getAi().interactions.create({
      model: safeModel,
      input: inputPayload,
      response_format: {
        type: 'image',
        aspect_ratio: safeRatio as '1:1',
      },
      store: false,
    });

    const img = interaction.output_image;
    if (!img?.data) {
      res.status(502).json({
        error: 'Görsel çıktısı alınamadı. Farklı bir istemle tekrar deneyebilirsin.',
      });
      return;
    }

    const mimeType = img.mime_type || 'image/png';
    res.json({
      ok: true,
      imageUrl: `data:${mimeType};base64,${img.data}`,
      mimeType,
      model: safeModel,
      aspectRatio: safeRatio,
    });
  } catch (err) {
    const info = classifyError(err);
    const message = info.isRateLimit
      ? 'Görsel modelleri için faturalandırmalı (paid) Gemini API anahtarı gerekiyor. Settings > Secrets panelinden anahtarını güncelleyerek Resim Stüdyosu’nu aktifleştirebilirsin.'
      : info.isAuthError
        ? 'API anahtarı görsel üretim iznine sahip değil. Lütfen Settings > Secrets panelini kontrol et.'
        : `Görsel üretilemedi: ${info.message.slice(0, 180)}`;
    res.status(info.status === 429 ? 429 : 502).json({error: message});
  }
});

// Create HTTP server so we can attach WebSocket server for Canlı Küre (Gemini Live API)
const server = http.createServer(app);
const wss = new WebSocketServer({noServer: true});

server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
  if (pathname === '/live') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  }
});

wss.on('connection', async (clientWs, request) => {
  if (!process.env.GEMINI_API_KEY) {
    clientWs.send(JSON.stringify({error: 'GEMINI_API_KEY eksik.'}));
    clientWs.close();
    return;
  }

  const allowedVoices = new Set(['Zephyr', 'Puck', 'Kore', 'Charon', 'Fenrir']);
  const reqUrl = new URL(request.url || '/live', `http://${request.headers.host || 'localhost'}`);
  const requestedVoice = reqUrl.searchParams.get('voice') || 'Zephyr';
  const voiceName = allowedVoices.has(requestedVoice) ? requestedVoice : 'Zephyr';
  let session: Awaited<ReturnType<ReturnType<typeof getLiveAi>['live']['connect']>> | null = null;
  let closed = false;

  try {
    session = await getLiveAi().live.connect({
      model: 'gemini-4-live',
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {voiceName},
          },
        },
        systemInstruction:
          'Sen BurakAI Canlı Küre sesli asistanısın. Kısa, doğal, enerjik ve samimi Türkçe yanıtlar ver. Kullanıcı konuşmayı kestiğinde hemen dur ve onu dinle.',
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          if (closed || clientWs.readyState !== 1) return;
          const content = message.serverContent;
          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              clientWs.send(JSON.stringify({audio: part.inlineData.data}));
            }
          }
          if (content?.inputTranscription?.text) {
            clientWs.send(JSON.stringify({inputTranscript: content.inputTranscription.text}));
          }
          if (content?.outputTranscription?.text) {
            clientWs.send(JSON.stringify({outputTranscript: content.outputTranscription.text}));
          }
          if (content?.interrupted) {
            clientWs.send(JSON.stringify({interrupted: true}));
          }
          if (content?.turnComplete) {
            clientWs.send(JSON.stringify({turnComplete: true}));
          }
        },
        onerror: (err: unknown) => {
          if (closed || clientWs.readyState !== 1) return;
          clientWs.send(
            JSON.stringify({
              error: err instanceof Error ? err.message : 'Canlı ses bağlantısı hatası.',
            })
          );
        },
        onclose: () => {
          if (closed) return;
          closed = true;
          if (clientWs.readyState === 1) {
            clientWs.send(JSON.stringify({closed: true}));
            clientWs.close();
          }
        },
      },
    });

    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({ready: true, voiceName}));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({error: msg}));
      clientWs.close();
    }
    return;
  }

  clientWs.on('message', (data) => {
    if (!session || closed) return;
    try {
      const payload = JSON.parse(data.toString()) as {audio?: string; text?: string};
      if (payload.audio) {
        session.sendRealtimeInput({
          audio: {data: payload.audio, mimeType: 'audio/pcm;rate=16000'},
        });
      } else if (payload.text) {
        session.sendRealtimeInput({text: payload.text});
      }
    } catch {
      // Ignore malformed frames
    }
  });

  clientWs.on('close', () => {
    closed = true;
    try {
      session?.close();
    } catch {
      // Safe close
    }
  });
});

async function startServer() {
  if (!isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true' ? {server} : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`BurakAI server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start BurakAI server:', err);
  process.exit(1);
});
