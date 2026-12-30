import 'dotenv/config';
import crypto from 'crypto';
import express, {type Request, type Response, type NextFunction} from 'express';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI, LiveServerMessage, Modality} from '@google/genai';
import {WebSocketServer} from 'ws';
import {
  classifyError,
  getOrderedCandidates,
  getPoolSnapshot,
  getProviderStatuses,
  recordAttempt,
  recordFailure,
  recordSuccess,
  resetPoolStats,
} from './server/modelPool.ts';
import {
  generateOpenAiCompatText,
  streamOpenAiCompat,
} from './server/openaiCompat.ts';
import {
  countAdmins,
  countUsers,
  createSession,
  createUser,
  deleteMessageById,
  deleteSession,
  findUserById,
  findUserByUsername,
  getStorageMode,
  listIpBans,
  listMessages,
  listUsers,
  logMessage,
  removeIpBan,
  revokeSessionsForIp,
  revokeSessionsForUser,
  setUserBan,
  updateUserLogin,
  upsertIpBan,
} from './server/d1.ts';
import {
  authenticateToken,
  buildSessionCookieHeader,
  checkActiveIpBan,
  checkActiveUserBan,
  extractBearerToken,
  extractClientIp,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  normalizeUsername,
  sanitizePublicUser,
  SESSION_TTL_MS,
  validatePassword,
  validateUsername,
  verifyPassword,
  type AuthResult,
} from './server/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Lazy server-side Gemini clients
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
app.set('trust proxy', 1);
app.use(express.json({limit: '16mb'}));

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-BurakAI-Backend', 'express');
  next();
});

app.options('/api/*', (_req, res) => {
  res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.status(204).end();
});

// Extend Express Request with authenticated user context
interface AuthedRequest extends Request {
  auth?: AuthResult;
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    const ip = extractClientIp(req);
    const token = extractBearerToken(req);
    const result = await authenticateToken(token, ip);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        banned: Boolean(result.ban),
        ban: result.ban,
      });
      return;
    }
    req.auth = result.auth;
    next();
  } catch (err) {
    console.error('[Auth] check failed:', err);
    res.status(500).json({error: 'Kimlik doğrulama hatası.'});
  }
}

async function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  await requireAuth(req, res, () => {
    if (req.auth?.user.role !== 'admin') {
      res.status(403).json({error: 'Bu işlem için yönetici (admin) yetkisi gerekiyor.'});
      return;
    }
    next();
  });
}

const DEFAULT_SYSTEM_INSTRUCTION = `Sen burakai-rebuilded'sın — Burak Eren Kısa'nın sıfırdan yenileyerek geliştirdiği modern, hızlı, zeki ve samimi Türkçe yapay zeka çalışma alanı asistanısın.
- Varsayılan olarak kullanıcının dilinde (Türkçe) doğal, akıcı ve net yanıtlar ver.
- Kod yazarken temiz, modern ve hatasız çözümler sun; Markdown ve kod bloklarını özenle biçimlendir.
- Gereksiz giriş cümlelerinden kaçın, doğrudan faydalı ve etkileyici yanıt ver.
- Bir URL veya YouTube linki paylaşıldığında içeriği anlaşılır başlıklarla ve maddelerle özetle.`;

function formatFriendlyError(err: unknown): string {
  const info = classifyError(err);
  if (info.isAuthError) {
    return 'API anahtarı doğrulanamadı. Lütfen Settings > Secrets panelindeki GEMINI_API_KEY, GROQ_API_KEY veya OPENAI_API_KEY ayarlarını kontrol et.';
  }
  if (info.isRateLimit) {
    return 'Şu an model havuzundaki kotalar geçici olarak yoğun. Birkaç saniye içinde tekrar dene veya ek sağlayıcı anahtarı (Groq / OpenAI) bağla.';
  }
  return `İstek tamamlanamadı: ${info.message.slice(0, 180)}`;
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>"']+/gi);
  return matches ? Array.from(new Set(matches)).slice(0, 5) : [];
}

function isConfiguredAdminUsername(username: string): boolean {
  const configured = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  return Boolean(configured && configured === username);
}

// =========================================================================
// AUTH & BAN CHECK ROUTES (Username + Password + IP Ban via Cloudflare D1)
// =========================================================================

app.get('/api/auth/status', async (req, res) => {
  try {
    const ip = extractClientIp(req);
    const ipBan = await checkActiveIpBan(ip);
    const totalUsers = await countUsers();
    const adminExists = (await countAdmins()) > 0;
    const hasConfiguredAdmin = Boolean(process.env.ADMIN_USERNAME?.trim());

    const storageMode = getStorageMode();
    res.json({
      ok: true,
      storageMode,
      d1Source: storageMode === 'd1' ? 'rest' : 'memory',
      backend: 'express',
      banned: Boolean(ipBan),
      ban: ipBan,
      needsFirstAdmin: !adminExists && !hasConfiguredAdmin,
      totalUsers,
      providers: getProviderStatuses(),
    });
  } catch (err) {
    console.error('[Auth] status failed:', err);
    res.status(500).json({error: 'Sunucu durumu alınamadı.'});
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const ip = extractClientIp(req);
    const ipBan = await checkActiveIpBan(ip);
    if (ipBan) {
      res.status(403).json({
        error: 'IP adresiniz engellendiği için yeni hesap oluşturamazsınız.',
        banned: true,
        ban: ipBan,
      });
      return;
    }

    const username = normalizeUsername((req.body as {username?: unknown})?.username);
    const password = (req.body as {password?: unknown})?.password;

    const uErr = validateUsername(username);
    if (uErr) {
      res.status(400).json({error: uErr});
      return;
    }
    const pErr = validatePassword(password);
    if (pErr) {
      res.status(400).json({error: pErr});
      return;
    }

    const existing = await findUserByUsername(username);
    if (existing) {
      res.status(409).json({error: 'Bu kullanıcı adı zaten alınmış.'});
      return;
    }

    const configuredAdmin = isConfiguredAdminUsername(username);
    const hasConfiguredAdminEnv = Boolean(process.env.ADMIN_USERNAME?.trim());
    const adminCount = await countAdmins();
    const role: 'admin' | 'user' =
      configuredAdmin || (!hasConfiguredAdminEnv && adminCount === 0) ? 'admin' : 'user';

    const now = Date.now();
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(password as string);

    const newUser = {
      id: userId,
      username,
      password_hash: passwordHash,
      role,
      created_at: now,
      last_login_at: now,
      last_ip: ip,
      is_banned: 0,
      ban_until: null,
      ban_reason: null,
    };

    await createUser(newUser);

    const token = generateSessionToken();
    await createSession({
      token_hash: hashSessionToken(token),
      user_id: userId,
      username,
      ip,
      expires_at: now + SESSION_TTL_MS,
      created_at: now,
    });

    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req));
    res.status(201).json({
      ok: true,
      token,
      user: sanitizePublicUser(newUser),
      storageMode: getStorageMode(),
    });
  } catch (err) {
    console.error('[Auth] register failed:', err);
    res.status(500).json({error: 'Kayıt işlemi tamamlanamadı.'});
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const ip = extractClientIp(req);
    const ipBan = await checkActiveIpBan(ip);
    if (ipBan) {
      res.status(403).json({
        error: 'IP adresiniz engellendi.',
        banned: true,
        ban: ipBan,
      });
      return;
    }

    const username = normalizeUsername((req.body as {username?: unknown})?.username);
    const password = (req.body as {password?: unknown})?.password;

    if (!username || typeof password !== 'string') {
      res.status(400).json({error: 'Kullanıcı adı ve şifre gereklidir.'});
      return;
    }

    const user = await findUserByUsername(username);
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      res.status(401).json({error: 'Kullanıcı adı veya şifre hatalı.'});
      return;
    }

    const userBan = await checkActiveUserBan(user);
    if (userBan) {
      res.status(403).json({
        error: 'Hesabınız engellendi.',
        banned: true,
        ban: userBan,
      });
      return;
    }

    // Sync admin env override if configured
    if (isConfiguredAdminUsername(user.username) && user.role !== 'admin') {
      user.role = 'admin';
    }

    await updateUserLogin(user.id, ip);
    user.last_login_at = Date.now();
    user.last_ip = ip;

    const now = Date.now();
    const token = generateSessionToken();
    await createSession({
      token_hash: hashSessionToken(token),
      user_id: user.id,
      username: user.username,
      ip,
      expires_at: now + SESSION_TTL_MS,
      created_at: now,
    });

    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req));
    res.json({
      ok: true,
      token,
      user: sanitizePublicUser(user),
      storageMode: getStorageMode(),
    });
  } catch (err) {
    console.error('[Auth] login failed:', err);
    res.status(500).json({error: 'Giriş yapılamadı.'});
  }
});

app.get('/api/auth/me', async (req, res) => {
  try {
    const ip = extractClientIp(req);
    const token = extractBearerToken(req);
    const result = await authenticateToken(token, ip);
    const storageMode = getStorageMode();
    const providers = getProviderStatuses();

    if (!result.ok) {
      let needsFirstAdmin = false;
      if (result.status === 401 && !process.env.ADMIN_USERNAME?.trim()) {
        needsFirstAdmin = (await countAdmins()) === 0;
      }
      res.status(result.status).json({
        error: result.error,
        banned: Boolean(result.ban),
        ban: result.ban ?? null,
        needsFirstAdmin,
        storageMode,
        providers,
      });
      return;
    }

    res.json({
      ok: true,
      token,
      user: sanitizePublicUser(result.auth.user),
      storageMode,
      providers,
    });
  } catch (err) {
    console.error('[Auth] me failed:', err);
    res.status(500).json({error: 'Oturum doğrulanamadı.'});
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    if (token) {
      await deleteSession(hashSessionToken(token));
    }
    res.setHeader('Set-Cookie', buildSessionCookieHeader(null, req));
    res.json({ok: true});
  } catch {
    res.setHeader('Set-Cookie', buildSessionCookieHeader(null, req));
    res.json({ok: true});
  }
});

// =========================================================================
// ADMIN MODERATION & CLOUDFLARE D1 MANAGEMENT ROUTES
// =========================================================================

app.get('/api/admin/overview', requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const usernameFilter = typeof req.query.q === 'string' ? req.query.q : undefined;
    const [users, ipBans, messages] = await Promise.all([
      listUsers(200),
      listIpBans(200),
      listMessages(180, usernameFilter),
    ]);

    res.json({
      ok: true,
      storageMode: getStorageMode(),
      providers: getProviderStatuses(),
      users: users.map(sanitizePublicUser),
      ipBans: ipBans.map((b) => ({
        ip: b.ip,
        username: b.username,
        banUntil: b.ban_until,
        reason: b.ban_reason || 'Belirtilmedi',
        createdAt: b.created_at,
        createdBy: b.created_by,
      })),
      messages: messages.map((m) => ({
        id: m.id,
        userId: m.user_id,
        username: m.username,
        role: m.role,
        content: m.content,
        modelId: m.model_id,
        provider: m.provider,
        ip: m.ip,
        createdAt: m.created_at,
      })),
    });
  } catch (err) {
    console.error('[Admin] overview failed:', err);
    res.status(500).json({error: 'Yönetim verileri yüklenemedi.'});
  }
});

app.post('/api/admin/ban', requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const {
      userId,
      username: rawUsername,
      ip: rawIp,
      durationHours,
      permanent = false,
      reason: rawReason,
      alsoBanIp = true,
    } = (req.body ?? {}) as {
      userId?: string;
      username?: string;
      ip?: string;
      durationHours?: number;
      permanent?: boolean;
      reason?: string;
      alsoBanIp?: boolean;
    };

    const reason =
      typeof rawReason === 'string' && rawReason.trim()
        ? rawReason.trim().slice(0, 280)
        : 'Platform kurallarına aykırı kullanım.';

    const hours = Number(durationHours);
    const banUntil = permanent
      ? null
      : Date.now() + Math.max(1, Math.min(24 * 365, Number.isFinite(hours) && hours > 0 ? hours : 24)) * 3_600_000;

    let targetUser = null;
    if (typeof userId === 'string' && userId.trim()) {
      targetUser = await findUserById(userId.trim());
    } else if (typeof rawUsername === 'string' && rawUsername.trim()) {
      targetUser = await findUserByUsername(rawUsername);
    }

    if (targetUser && targetUser.id === req.auth!.user.id) {
      res.status(400).json({error: 'Kendi yönetici hesabınızı engelleyemezsiniz.'});
      return;
    }

    const now = Date.now();
    if (targetUser) {
      await setUserBan(targetUser.id, true, banUntil, reason);
      await revokeSessionsForUser(targetUser.id);
      if (alsoBanIp && targetUser.last_ip && targetUser.last_ip !== 'unknown') {
        await upsertIpBan({
          ip: targetUser.last_ip,
          username: targetUser.username,
          ban_until: banUntil,
          ban_reason: reason,
          created_at: now,
          created_by: req.auth!.user.username,
        });
        await revokeSessionsForIp(targetUser.last_ip);
      }
    }

    const cleanIp = typeof rawIp === 'string' ? rawIp.trim() : '';
    if (cleanIp) {
      await upsertIpBan({
        ip: cleanIp,
        username: targetUser?.username ?? null,
        ban_until: banUntil,
        ban_reason: reason,
        created_at: now,
        created_by: req.auth!.user.username,
      });
      await revokeSessionsForIp(cleanIp);
    }

    if (!targetUser && !cleanIp) {
      res.status(400).json({error: 'Yasaklamak için bir kullanıcı veya IP adresi seçin.'});
      return;
    }

    res.json({ok: true, banUntil, reason});
  } catch (err) {
    console.error('[Admin] ban failed:', err);
    res.status(500).json({error: 'Ban işlemi uygulanamadı.'});
  }
});

app.post('/api/admin/unban', requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const {userId, ip} = (req.body ?? {}) as {userId?: string; ip?: string};
    if (typeof userId === 'string' && userId.trim()) {
      const target = await findUserById(userId.trim());
      if (target) {
        await setUserBan(target.id, false, null, null);
        if (target.last_ip) {
          await removeIpBan(target.last_ip);
        }
      }
    }
    if (typeof ip === 'string' && ip.trim()) {
      await removeIpBan(ip.trim());
    }
    res.json({ok: true});
  } catch (err) {
    console.error('[Admin] unban failed:', err);
    res.status(500).json({error: 'Ban kaldırılamadı.'});
  }
});

app.delete('/api/admin/messages/:id', requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      res.status(400).json({error: 'Mesaj kimliği eksik.'});
      return;
    }
    await deleteMessageById(id);
    res.json({ok: true});
  } catch (err) {
    console.error('[Admin] delete message failed:', err);
    res.status(500).json({error: 'Mesaj silinemedi.'});
  }
});

// =========================================================================
// MODEL POOL STATUS & RESET
// =========================================================================

app.get('/api/pool/status', (_req, res) => {
  const providers = getProviderStatuses();
  const storageMode = getStorageMode();
  res.json({
    ok: true,
    hasApiKey: providers.gemini || providers.groq || providers.openai,
    providers,
    storageMode,
    d1Source: storageMode === 'd1' ? 'rest' : 'memory',
    backend: 'express',
    models: getPoolSnapshot(),
    timestamp: Date.now(),
  });
});

app.post('/api/pool/reset', requireAuth, (_req, res) => {
  resetPoolStats();
  res.json({
    ok: true,
    providers: getProviderStatuses(),
    models: getPoolSnapshot(),
  });
});

// =========================================================================
// STREAMING NEURAL CHAT (Gemini + Groq + OpenAI Pool + D1 Logging + Ban Guard)
// =========================================================================

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    mimeType: string;
    data: string;
    name?: string;
  }>;
}

async function handleChatStream(req: AuthedRequest, res: Response) {
  const providers = getProviderStatuses();
  if (!providers.gemini && !providers.groq && !providers.openai) {
    res.status(500).json({
      error:
        'Sunucuda tanımlı model API anahtarı bulunamadı. Settings > Secrets panelinden GEMINI_API_KEY, GROQ_API_KEY veya OPENAI_API_KEY ekleyebilirsin.',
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
    strictOrder = false,
  } = (req.body ?? {}) as {
    messages: IncomingMessage[];
    useWebSearch?: boolean;
    systemInstruction?: string;
    preferredOrder?: string[];
    pinnedModelId?: string | null;
    autoFailover?: boolean;
    strictOrder?: boolean;
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({error: 'Gönderilecek mesaj bulunamadı.'});
    return;
  }

  const auth = req.auth!;
  const lastUserMsg = messages[messages.length - 1];
  const detectedUrls = extractUrls(lastUserMsg?.content || '');
  const useUrlContext = detectedUrls.length > 0;
  const hasImageAttachment = messages.some(
    (m) =>
      m.role === 'user' &&
      Array.isArray(m.attachments) &&
      m.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'))
  );

  // Persist user message to Cloudflare D1 (or server-side memory during preview)
  if (lastUserMsg?.role === 'user' && lastUserMsg.content?.trim()) {
    logMessage({
      id: crypto.randomUUID(),
      user_id: auth.user.id,
      username: auth.user.username,
      role: 'user',
      content: lastUserMsg.content,
      model_id: null,
      provider: null,
      ip: auth.ip,
      created_at: Date.now(),
    }).catch((e) => console.warn('[D1] user message log failed:', e));
  }

  // Build Gemini multi-turn input array (capped to last 6 turns to preserve Gemini TPM quota)
  const recentMessages = messages.slice(-6);
  const geminiInputSteps = recentMessages.map((msg, idx) => {
    const contentBlocks: Array<Record<string, unknown>> = [];
    const includeBinary = idx >= recentMessages.length - 4;
    if (msg.role === 'user' && Array.isArray(msg.attachments) && includeBinary) {
      for (const att of msg.attachments) {
        if (!att?.data || !att?.mimeType) continue;
        const normalizedMime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        if (normalizedMime.startsWith('image/')) {
          contentBlocks.push({type: 'image', mime_type: normalizedMime, data: att.data});
        } else if (normalizedMime.startsWith('audio/')) {
          contentBlocks.push({type: 'audio', mime_type: normalizedMime, data: att.data});
        } else if (normalizedMime === 'application/pdf') {
          contentBlocks.push({type: 'document', mime_type: normalizedMime, data: att.data});
        }
      }
    }
    if (msg.content && msg.content.trim().length > 0) {
      contentBlocks.push({type: 'text', text: msg.content});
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
  const reqAbort = new AbortController();
  req.on('close', () => {
    clientClosed = true;
    reqAbort.abort();
  });

  const candidates = getOrderedCandidates(preferredOrder, pinnedModelId, autoFailover, {
    requireVision: hasImageAttachment,
    strictOrder: Boolean(strictOrder),
  });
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
      provider: candidate.provider,
      tier: candidate.tier,
      attempt: i + 1,
      totalCandidates: candidates.length,
      switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
      searchEnabled: useWebSearch && candidate.supportsSearch,
      urlContextEnabled: useUrlContext && candidate.provider === 'gemini',
    });

    let emittedAnyText = false;
    let assistantFullText = '';
    const sources: Array<{url: string; title?: string}> = [];
    const seenUrls = new Set<string>();

    try {
      if (candidate.provider === 'gemini') {
        const tools: Array<Record<string, unknown>> = [];
        if (useWebSearch && candidate.supportsSearch) {
          tools.push({type: 'google_search'});
        }
        if (useUrlContext) {
          tools.push({type: 'url_context'});
        }

        const requestPayload: Record<string, unknown> = {
          model: candidate.id,
          input: geminiInputSteps,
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
            const delta = event.delta as {
              type?: string;
              text?: string;
              annotations?: Array<{type?: string; url?: string; title?: string}>;
            } | undefined;
            if (delta?.type === 'text' && delta.text) {
              emittedAnyText = true;
              assistantFullText += delta.text;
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
            const step = event.step as {
              type?: string;
              content?: Array<{
                type?: string;
                annotations?: Array<{type?: string; url?: string; title?: string}>;
              }>;
            } | undefined;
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
          }
        }
      } else {
        // Groq or OpenAI streaming via OpenAI-compatible SSE
        const stream = streamOpenAiCompat({
          provider: candidate.provider,
          model: candidate.id,
          systemInstruction: effectiveSystem,
          messages,
          includeVision: candidate.supportsVision,
          signal: reqAbort.signal,
        });

        for await (const chunk of stream) {
          if (clientClosed) break;
          emittedAnyText = true;
          assistantFullText += chunk;
          sendEvent('delta', {text: chunk});
        }
      }

      if (!assistantFullText.trim() && !clientClosed) {
        throw new Error('Model boş yanıt döndürdü');
      }

      if (sources.length > 0) {
        sendEvent('sources', {sources});
      }

      if (assistantFullText.trim()) {
        logMessage({
          id: crypto.randomUUID(),
          user_id: auth.user.id,
          username: auth.user.username,
          role: 'assistant',
          content: assistantFullText,
          model_id: candidate.id,
          provider: candidate.provider,
          ip: auth.ip,
          created_at: Date.now(),
        }).catch((e) => console.warn('[D1] assistant message log failed:', e));
      }

      recordSuccess(candidate.id, Date.now() - startTime);
      sendEvent('done', {
        model: candidate.id,
        label: candidate.label,
        provider: candidate.provider,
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
      console.warn(
        `[ModelPool] ${candidate.provider}/${candidate.id} failed (${info.status}): ${info.message.slice(0, 140)}`
      );

      if (emittedAnyText) {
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
        reason: info.isRateLimit ? 'Kota yoğunluğu' : info.isAuthError ? 'Anahtar hatası' : 'Geçici hata',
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
}

app.post('/api/chat/stream', requireAuth, handleChatStream);
app.post('/api/chat', requireAuth, handleChatStream);
app.all('/api/chat/stream', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({
    error: `/api/chat/stream yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`,
  });
});

// Web Oluşturucu: Gemini + Groq + OpenAI Pool
app.post('/api/builder/generate', requireAuth, async (req: AuthedRequest, res) => {
  const providers = getProviderStatuses();
  if (!providers.gemini && !providers.groq && !providers.openai) {
    res.status(500).json({
      error: 'Sunucuda tanımlı model API anahtarı yok. Settings > Secrets panelinden anahtar ekleyin.',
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
- Gerçekçi içerik, akıcı CSS animasyonları, güzel tipografi, SVG ikonlar ve çalışan JavaScript etkileşimleri ekle.
- Harici bozulabilecek kırık görsel URL'leri kullanma.`;

  const userInput = currentHtml?.trim()
    ? `Mevcut HTML kodunu şu kullanıcı talimatına göre geliştir ve eksiksiz güncel HTML'i döndür:\n\nTalimat: ${prompt.trim()}\n\nMevcut HTML:\n${currentHtml.slice(0, 32000)}`
    : `Şu web sitesini sıfırdan tasarla ve kodla:\n\n${prompt.trim()}`;

  const candidates = getOrderedCandidates(preferredOrder, null, true);
  let lastError: unknown = null;

  for (const candidate of candidates) {
    const startTime = Date.now();
    recordAttempt(candidate.id);
    try {
      let html = '';
      if (candidate.provider === 'gemini') {
        const interaction = await getAi().interactions.create({
          model: candidate.id,
          input: userInput,
          system_instruction: builderSystem,
          generation_config: {
            thinking_level: candidate.defaultThinkingLevel ?? 'low',
          },
          store: false,
        });
        html = (interaction.output_text ?? '').trim();
      } else {
        html = await generateOpenAiCompatText({
          provider: candidate.provider,
          model: candidate.id,
          systemInstruction: builderSystem,
          userPrompt: userInput,
        });
      }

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
        provider: candidate.provider,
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

// Resim Stüdyosu (Gemini Image Models)
function ratioToDimensions(ratio: string): {width: number; height: number} {
  switch (ratio) {
    case '16:9':
      return {width: 1024, height: 576};
    case '9:16':
      return {width: 576, height: 1024};
    case '4:3':
      return {width: 1024, height: 768};
    case '3:4':
      return {width: 768, height: 1024};
    case '3:2':
      return {width: 1024, height: 680};
    case '2:3':
      return {width: 680, height: 1024};
    default:
      return {width: 1024, height: 1024};
  }
}

function sendBinaryImage(
  res: Response,
  buffer: Buffer,
  mimeType: string,
  meta: {model: string; modelLabel: string; aspectRatio: string; switchedFrom?: string}
) {
  res.status(200);
  res.setHeader('Content-Type', mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Burak-Image-Model', meta.model);
  res.setHeader('X-Burak-Image-Model-Label', encodeURIComponent(meta.modelLabel));
  res.setHeader('X-Burak-Aspect-Ratio', meta.aspectRatio);
  if (meta.switchedFrom) {
    res.setHeader('X-Burak-Switched-From', encodeURIComponent(meta.switchedFrom));
  }
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Burak-Image-Model, X-Burak-Image-Model-Label, X-Burak-Aspect-Ratio, X-Burak-Switched-From'
  );
  res.send(buffer);
}

function cleanBase64Data(raw: string): string {
  const idx = raw.indexOf('base64,');
  return (idx >= 0 ? raw.slice(idx + 7) : raw).replace(/\s+/g, '');
}

async function generateViaWorkersAiRest(
  finalPrompt: string,
  accountId: string,
  apiToken: string,
  img2imgBase64?: string
): Promise<{buffer: Buffer; mimeType: string}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const modelSlug = img2imgBase64
      ? '@cf/runwayml/stable-diffusion-v1-5-img2img'
      : '@cf/black-forest-labs/flux-1-schnell';
    const payload = img2imgBase64
      ? {
          prompt: finalPrompt,
          image: Array.from(Buffer.from(cleanBase64Data(img2imgBase64), 'base64')),
          strength: 0.65,
          num_steps: 20,
        }
      : {
          prompt: finalPrompt,
          steps: 4,
        };

    const cfRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${modelSlug}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify(payload),
      }
    );

    if (!cfRes.ok) {
      const text = await cfRes.text().catch(() => '');
      throw new Error(`Workers AI HTTP ${cfRes.status}: ${text.slice(0, 140)}`);
    }

    const contentType = cfRes.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await cfRes.json()) as {
        success?: boolean;
        result?: {image?: string};
        image?: string;
        errors?: Array<{message?: string}>;
      };
      const b64 = data.result?.image || data.image;
      if (!b64) {
        const msg = data.errors?.[0]?.message || 'Boş görsel yanıtı';
        throw new Error(`Workers AI: ${msg}`);
      }
      return {buffer: Buffer.from(b64, 'base64'), mimeType: 'image/jpeg'};
    }

    const arrBuf = await cfRes.arrayBuffer();
    if (!arrBuf.byteLength) throw new Error('Workers AI boş görsel döndürdü');
    return {
      buffer: Buffer.from(arrBuf),
      mimeType: contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/png',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function generateViaPollinations(
  finalPrompt: string,
  ratio: string
): Promise<{buffer: Buffer; mimeType: string}> {
  const {width, height} = ratioToDimensions(ratio);
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(
    finalPrompt
  )}?width=${width}&height=${height}&nologo=true&enhance=true&seed=${seed}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const pRes = await fetch(url, {
      method: 'GET',
      headers: {Accept: 'image/*'},
      signal: controller.signal,
    });
    if (!pRes.ok) {
      throw new Error(`Pollinations.ai HTTP ${pRes.status}`);
    }
    const contentType = (pRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (!contentType.startsWith('image/')) {
      throw new Error('Pollinations.ai geçersiz içerik döndürdü');
    }
    const arrBuf = await pRes.arrayBuffer();
    if (!arrBuf.byteLength) throw new Error('Pollinations.ai boş görsel döndürdü');
    return {
      buffer: Buffer.from(arrBuf),
      mimeType: contentType,
    };
  } finally {
    clearTimeout(timer);
  }
}

app.post('/api/image/generate', requireAuth, async (req: AuthedRequest, res) => {
  const {
    prompt,
    aspectRatio = '1:1',
    model = 'auto',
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
  const finalPrompt = stylePreset?.trim()
    ? `${prompt.trim()}. Style: ${stylePreset.trim()}. High quality, crisp details, professional composition.`
    : prompt.trim();

  const wantsGemini =
    model === 'gemini-3.1-flash-lite-image' || model === 'gemini-nano-banana-3';
  const hasSourceImage = Boolean(sourceImage?.data && sourceImage?.mimeType);
  const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfApiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  let geminiFailReason: string | undefined;

  if (hasSourceImage || wantsGemini) {
    if (process.env.GEMINI_API_KEY?.trim()) {
      const safeGeminiModel =
        model === 'gemini-nano-banana-3' ? 'gemini-nano-banana-3' : 'gemini-3.1-flash-lite-image';
      const inputPayload = hasSourceImage
        ? [
            {
              type: 'image' as const,
              data: cleanBase64Data(sourceImage!.data),
              mime_type: sourceImage!.mimeType,
            },
            {type: 'text' as const, text: finalPrompt},
          ]
        : finalPrompt;
      try {
        const interaction = await getAi().interactions.create({
          model: safeGeminiModel,
          input: inputPayload,
          response_format: {type: 'image', aspect_ratio: safeRatio as '1:1'},
          store: false,
        });
        const img = interaction.output_image;
        if (!img?.data) {
          throw new Error('Görsel çıktısı alınamadı.');
        }
        const mimeType = img.mime_type || 'image/png';
        sendBinaryImage(res, Buffer.from(img.data, 'base64'), mimeType, {
          model: safeGeminiModel,
          modelLabel:
            safeGeminiModel === 'gemini-nano-banana-3'
              ? 'Nano Banana 3 · Gemini'
              : 'Flash Lite · Gemini',
          aspectRatio: safeRatio,
        });
        return;
      } catch (err) {
        const info = classifyError(err);
        geminiFailReason =
          info.isRateLimit || info.isAuthError
            ? 'Gemini (ücretli/Pro kota)'
            : 'Gemini Görsel';
        if (wantsGemini && !hasSourceImage) {
          res.status(info.status === 429 || info.status === 403 ? info.status : 502).json({
            error:
              info.isRateLimit || info.isAuthError
                ? 'Gemini görsel modelleri yalnızca ücretli/Pro API anahtarında çalışır. Otomatik (FLUX.1 Schnell → Pollinations) motorunu seçebilirsin.'
                : `Görsel üretilemedi: ${info.message.slice(0, 180)}`,
          });
          return;
        }
      }
    } else if (wantsGemini && !hasSourceImage) {
      res.status(400).json({
        error:
          'Gemini Görsel modeli için ücretli/Pro GEMINI_API_KEY tanımlı değil. Otomatik (FLUX.1 Schnell → Pollinations) seçeneğini kullanabilirsin.',
      });
      return;
    } else {
      geminiFailReason = 'Gemini anahtarı yok';
    }

    // Reference image fallback to Cloudflare Workers AI img2img
    if (hasSourceImage) {
      if (cfAccountId && cfApiToken) {
        try {
          const result = await generateViaWorkersAiRest(
            finalPrompt,
            cfAccountId,
            cfApiToken,
            sourceImage!.data
          );
          sendBinaryImage(res, result.buffer, result.mimeType, {
            model: 'stable-diffusion-v1-5-img2img',
            modelLabel: 'SD v1.5 Img2Img · Cloudflare',
            aspectRatio: safeRatio,
            switchedFrom: geminiFailReason,
          });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isAccessDenied = msg.includes('403') || msg.toLowerCase().includes('not allowed');
          res.status(isAccessDenied ? 403 : 502).json({
            error: isAccessDenied
              ? 'Referans görsel düzenleme için ücretli/Pro GEMINI_API_KEY veya bu model için yetkili Cloudflare Workers AI hesabı gerekiyor. Sıfırdan görsel üretmek için kaynak görseli kaldırabilirsin.'
              : `Referans görsel düzenleme başarısız (${geminiFailReason ? `${geminiFailReason} → ` : ''}Workers AI): ${msg.slice(0, 140)}`,
          });
          return;
        }
      }
      res.status(429).json({
        error:
          'Referans görsel düzenleme ücretsiz Gemini anahtarında kapalıdır; ücretli/Pro GEMINI_API_KEY veya Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN) gerekiyor.',
      });
      return;
    }
  }

  // Primary: Cloudflare Workers AI (flux-1-schnell) -> Fallback: Pollinations.ai (Binary Stream)
  let switchedFrom: string | undefined;
  let lastError: unknown = null;

  if (model !== 'pollinations') {
    if (cfAccountId && cfApiToken) {
      try {
        const result = await generateViaWorkersAiRest(finalPrompt, cfAccountId, cfApiToken);
        sendBinaryImage(res, result.buffer, result.mimeType, {
          model: 'flux-1-schnell',
          modelLabel: 'FLUX.1 Schnell · Cloudflare',
          aspectRatio: safeRatio,
        });
        return;
      } catch (err) {
        lastError = err;
        switchedFrom = 'FLUX.1 Schnell';
        console.warn('[Image] Workers AI failed, falling back to Pollinations.ai:', err);
      }
    } else if (model === 'flux-1-schnell') {
      switchedFrom = 'FLUX.1 Schnell (anahtar yok)';
    }
  }

  try {
    const result = await generateViaPollinations(finalPrompt, safeRatio);
    sendBinaryImage(res, result.buffer, result.mimeType, {
      model: 'pollinations',
      modelLabel: 'Pollinations.ai',
      aspectRatio: safeRatio,
      switchedFrom,
    });
  } catch (err) {
    const primaryMsg = lastError instanceof Error ? `${lastError.message} · ` : '';
    const fallbackMsg = err instanceof Error ? err.message : String(err);
    res.status(502).json({
      error: `Görsel üretilemedi: ${primaryMsg}${fallbackMsg}`.slice(0, 220),
    });
  }
});

// Canlı Küre Hızlı Ses (Groq Whisper whisper-large-v3-turbo STT)
app.post(
  '/api/voice/transcribe',
  requireAuth,
  express.raw({type: ['audio/*', 'application/octet-stream'], limit: '10mb'}),
  async (req: AuthedRequest, res) => {
    const groqKey = process.env.GROQ_API_KEY?.trim();
    if (!groqKey) {
      res.status(503).json({
        error: 'Groq Whisper için GROQ_API_KEY tanımlı değil.',
      });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (rawBody.byteLength < 64) {
      res.status(400).json({error: 'Ses kaydı çok kısa veya boş.'});
      return;
    }

    const headerMime = String(
      req.headers['x-audio-mime'] || req.headers['content-type'] || 'audio/webm'
    )
      .split(';')[0]
      .trim()
      .toLowerCase();
    const safeMime = headerMime.startsWith('audio/') ? headerMime : 'audio/webm';
    const ext = safeMime.includes('mp4') || safeMime.includes('m4a')
      ? 'm4a'
      : safeMime.includes('ogg')
        ? 'ogg'
        : safeMime.includes('wav')
          ? 'wav'
          : safeMime.includes('mpeg') || safeMime.includes('mp3')
            ? 'mp3'
            : 'webm';

    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(rawBody)], {type: safeMime}), `speech.${ext}`);
      form.append('model', 'whisper-large-v3-turbo');
      form.append('language', 'tr');
      form.append('response_format', 'json');

      const gRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
        },
        signal: AbortSignal.timeout(12000),
        body: form,
      });

      if (!gRes.ok) {
        const errText = await gRes.text().catch(() => '');
        res.status(502).json({
          error: `Groq Whisper hatası (${gRes.status}): ${errText.slice(0, 140)}`,
        });
        return;
      }

      const data = (await gRes.json()) as {text?: string};
      res.json({
        ok: true,
        text: (data.text || '').trim(),
        model: 'whisper-large-v3-turbo',
        provider: 'groq',
      });
    } catch (err) {
      res.status(502).json({
        error: `Ses çözümlenemedi: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`,
      });
    }
  }
);

// Explicit JSON 405 & 404 guards so /api/* never returns HTML fallback
app.all('/api/auth/register', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/auth/register yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/auth/login', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/auth/login yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/auth/logout', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/auth/logout yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/auth/me', (req, res) => {
  res.setHeader('Allow', 'GET, OPTIONS');
  res.status(405).json({error: `/api/auth/me yalnızca GET isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/auth/status', (req, res) => {
  res.setHeader('Allow', 'GET, OPTIONS');
  res.status(405).json({error: `/api/auth/status yalnızca GET isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/pool/status', (req, res) => {
  res.setHeader('Allow', 'GET, OPTIONS');
  res.status(405).json({error: `/api/pool/status yalnızca GET isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/pool/reset', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/pool/reset yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/builder/generate', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/builder/generate yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/image/generate', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/image/generate yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/voice/transcribe', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/voice/transcribe yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/*', (req, res) => {
  res.status(404).json({error: `API uç noktası bulunamadı: ${req.method} ${req.path}`});
});

// HTTP Server & Authenticated WebSocket Server for Canlı Küre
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
  const reqUrl = new URL(request.url || '/live', `http://${request.headers.host || 'localhost'}`);
  const token =
    reqUrl.searchParams.get('token') ||
    extractBearerToken({headers: request.headers as Record<string, string | string[] | undefined>});
  const forwarded = request.headers['x-forwarded-for'];
  const cfIp = request.headers['cf-connecting-ip'];
  const ip =
    (typeof cfIp === 'string' && cfIp.trim()) ||
    (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
    request.socket?.remoteAddress?.replace(/^::ffff:/, '') ||
    'unknown';

  const authCheck = await authenticateToken(token, ip);
  if (!authCheck.ok) {
    clientWs.send(
      JSON.stringify({error: authCheck.error, banned: Boolean(authCheck.ban), ban: authCheck.ban})
    );
    clientWs.close();
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    clientWs.send(JSON.stringify({error: 'GEMINI_API_KEY eksik.'}));
    clientWs.close();
    return;
  }

  const allowedVoices = new Set(['Zephyr', 'Puck', 'Kore', 'Charon', 'Fenrir']);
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
          voiceConfig: {prebuiltVoiceConfig: {voiceName}},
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
        hmr: false,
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
    console.log(
      `BurakAI server running on http://localhost:${PORT} (storage=${getStorageMode()}, providers=${JSON.stringify(getProviderStatuses())})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start BurakAI server:', err);
  process.exit(1);
});
