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
  hasAnyConfiguredProvider,
  recordAttempt,
  recordFailure,
  recordSuccess,
  resetPoolStats,
  type DailyCapMap,
} from './server/modelPool.ts';
import {
  generateOpenAiCompatText,
  streamOpenAiCompat,
} from './server/openaiCompat.ts';
import {
  claimStarPopAtomically,
  countAdmins,
  countRecentBonusAccountsByIp,
  countUsers,
  createSession,
  createUser,
  deleteMessageById,
  deleteSession,
  findUserById,
  findUserByUsername,
  getProviderDailyUsageCount,
  getStorageMode,
  listIpBans,
  listMessages,
  listStarHistory,
  listUsers,
  logMessage,
  refundCoins,
  removeIpBan,
  revokeSessionsForIp,
  revokeSessionsForUser,
  setUserBan,
  tryConsumeProviderDailyQuota,
  tryDeductCoins,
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
  verifyCsrfOrigin,
  verifyPassword,
  type AuthResult,
} from './server/auth.ts';
import {
  checkRateLimit,
  COIN_COSTS,
  computeServerChatCost,
  getOpenAiDailyLimit,
  isAllowedImageMime,
  isValidIpAddress,
  rollCosmicLootServer,
  SIGNUP_BONUS_MAX_PER_IP,
  SIGNUP_BONUS_WINDOW_MS,
  STAR_COOLDOWN_MS,
  STARTING_COINS,
} from './server/economy.ts';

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

const largeJsonParser = express.json({limit: '12mb'});
const defaultJsonParser = express.json({limit: '256kb'});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use((req, res, next) => {
  if (
    req.path === '/api/chat/stream' ||
    req.path === '/api/chat' ||
    req.path === '/api/builder/generate' ||
    req.path === '/api/image/generate'
  ) {
    largeJsonParser(req, res, next);
    return;
  }
  if (req.path === '/api/voice/transcribe') {
    next();
    return;
  }
  defaultJsonParser(req, res, next);
});

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-BurakAI-Backend', 'express');

  // Protect cookie-authenticated state-changing requests against cross-site request forgery
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (!verifyCsrfOrigin(req)) {
      res.status(403).json({error: 'Geçersiz istek kaynağı (CSRF koruması).'});
      return;
    }
  }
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

const DEFAULT_SYSTEM_INSTRUCTION = `Sen Burakai-Rebuilt'sın — Burak Eren Kısa'nın sıfırdan yenileyerek geliştirdiği modern, hızlı, zeki ve samimi Türkçe yapay zeka çalışma alanı asistanısın.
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
    const rate = checkRateLimit(`register:${ip}`, 8, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Çok fazla kayıt denemesi. Lütfen ${rate.retryAfterSec} saniye sonra tekrar deneyin.`,
      });
      return;
    }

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
    const rawEmail = (req.body as {email?: unknown})?.email;
    const email =
      typeof rawEmail === 'string' && rawEmail.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())
        ? rawEmail.trim().slice(0, 120).toLowerCase()
        : null;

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
    // Anti-abuse: cap starting 15-coin bonus grants per IP within 24h
    let bonusGranted = true;
    if (role !== 'admin') {
      if (ip === 'unknown') {
        bonusGranted = false;
      } else {
        const recentBonusCount = await countRecentBonusAccountsByIp(
          ip,
          now - SIGNUP_BONUS_WINDOW_MS
        );
        bonusGranted = recentBonusCount < SIGNUP_BONUS_MAX_PER_IP;
      }
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(password as string);

    const newUser = {
      id: userId,
      username,
      email,
      password_hash: passwordHash,
      role,
      coins: bonusGranted ? STARTING_COINS : 0,
      last_star_at: null,
      star_streak: 0,
      signup_ip: ip,
      signup_bonus_granted: bonusGranted ? 1 : 0,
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
      signupBonusGranted: bonusGranted,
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
    const rate = checkRateLimit(`login:${ip}`, 20, 10 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Çok fazla giriş denemesi. Lütfen ${rate.retryAfterSec} saniye sonra tekrar deneyin.`,
      });
      return;
    }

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
// STAR POP (SERVER-AUTHORITATIVE DAILY REWARD & STREAK)
// =========================================================================

app.get('/api/star-pop/status', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const user = req.auth!.user;
    const history = await listStarHistory(user.id, 20);
    const serverNow = Date.now();
    const nextAvailableAt =
      user.last_star_at !== null ? user.last_star_at + STAR_COOLDOWN_MS : 0;

    res.json({
      ok: true,
      coins: user.coins,
      lastStarAt: user.last_star_at ?? 0,
      starStreak: user.star_streak,
      serverNow,
      nextAvailableAt,
      canOpen: serverNow >= nextAvailableAt,
      history: history.map((h) => ({
        id: h.id,
        rarity: h.rarity,
        name: h.name,
        coins: h.coins,
        streakBonus: h.streak_bonus,
        openedAt: h.opened_at,
      })),
    });
  } catch (err) {
    console.error('[StarPop] status failed:', err);
    res.status(500).json({error: 'Yıldız durumu alınamadı.'});
  }
});

app.post('/api/star-pop', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const user = req.auth!.user;
    const rate = checkRateLimit(`star:${user.id}`, 10, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Çok hızlı istek gönderildi. ${rate.retryAfterSec} saniye bekleyin.`,
      });
      return;
    }

    // Strictly ignore any reward amount, rarity, or timestamp sent by the client
    const loot = rollCosmicLootServer();
    const now = Date.now();
    const result = await claimStarPopAtomically({
      userId: user.id,
      dropId: crypto.randomUUID(),
      rarity: loot.rarity,
      name: loot.name,
      baseCoins: loot.coins,
      now,
    });

    if (!result.ok) {
      res.status(429).json({
        error: 'Bugünkü yıldız hakkını zaten kullandın. 24 saat dolunca tekrar dene.',
        code: 'STAR_COOLDOWN',
        coins: result.coins,
        lastStarAt: result.lastStarAt ?? 0,
        remainingMs: result.remainingMs,
        serverNow: now,
      });
      return;
    }

    const history = await listStarHistory(user.id, 20);
    res.json({
      ok: true,
      coins: result.coins,
      lastStarAt: result.lastStarAt,
      starStreak: result.starStreak,
      streakBonus: result.streakBonus,
      totalCoinsAwarded: result.drop.coins + result.streakBonus,
      serverNow: now,
      drop: {
        id: result.drop.id,
        rarity: result.drop.rarity,
        name: result.drop.name,
        coins: result.drop.coins,
        streakBonus: result.drop.streak_bonus,
        openedAt: result.drop.opened_at,
      },
      history: history.map((h) => ({
        id: h.id,
        rarity: h.rarity,
        name: h.name,
        coins: h.coins,
        streakBonus: h.streak_bonus,
        openedAt: h.opened_at,
      })),
    });
  } catch (err) {
    console.error('[StarPop] claim failed:', err);
    res.status(500).json({error: 'Yıldız ödülü işlenemedi.'});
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
      if (!isValidIpAddress(cleanIp)) {
        res.status(400).json({error: 'Geçersiz IP adresi formatı.'});
        return;
      }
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

async function loadDailyCaps(): Promise<DailyCapMap> {
  const limit = getOpenAiDailyLimit();
  const usage = await getProviderDailyUsageCount('openai').catch(() => ({
    used: 0,
    dayUtc: new Date().toISOString().slice(0, 10),
  }));
  return {
    openai: {used: usage.used, limit, dayUtc: usage.dayUtc},
  };
}

app.get('/api/pool/status', async (_req, res) => {
  const providers = getProviderStatuses();
  const storageMode = getStorageMode();
  const dailyCaps = await loadDailyCaps();
  res.json({
    ok: true,
    hasApiKey: hasAnyConfiguredProvider(providers),
    providers,
    dailyCaps,
    storageMode,
    d1Source: storageMode === 'd1' ? 'rest' : 'memory',
    backend: 'express',
    models: getPoolSnapshot(dailyCaps),
    timestamp: Date.now(),
  });
});

app.post('/api/pool/reset', requireAuth, async (_req, res) => {
  resetPoolStats();
  const dailyCaps = await loadDailyCaps();
  res.json({
    ok: true,
    providers: getProviderStatuses(),
    dailyCaps,
    models: getPoolSnapshot(dailyCaps),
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
  if (!hasAnyConfiguredProvider(providers)) {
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
  const rate = checkRateLimit(`chat:${auth.user.id}`, 30, 60_000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Çok sık mesaj gönderildi. Lütfen ${rate.retryAfterSec} saniye bekleyin.`,
    });
    return;
  }

  const safeMessages = messages.slice(-30).map((m) => ({
    role: (m?.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
    content: typeof m?.content === 'string' ? m.content.slice(0, 12_000) : '',
    attachments: Array.isArray(m?.attachments)
      ? m.attachments
          .slice(0, 4)
          .filter((a) => a && typeof a.data === 'string' && typeof a.mimeType === 'string')
      : undefined,
  }));
  const safeSystemInstruction =
    typeof systemInstruction === 'string' ? systemInstruction.slice(0, 2000) : undefined;

  const lastUserMsg = safeMessages[safeMessages.length - 1];
  const detectedUrls = extractUrls(lastUserMsg?.content || '');
  const useUrlContext = detectedUrls.length > 0;
  const hasImageAttachment = safeMessages.some(
    (m) =>
      m.role === 'user' &&
      Array.isArray(m.attachments) &&
      m.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'))
  );

  // Server-authoritative cost calculation & atomic balance check BEFORE any AI call
  const cost = computeServerChatCost({
    preferredOrder,
    pinnedModelId,
    strictOrder,
    useWebSearch,
    hasImageAttachment,
  });

  const deduction = await tryDeductCoins(auth.user.id, cost);
  if (!deduction.ok) {
    res.status(403).json({
      error: `Yetersiz kredi! Bu işlem için ${cost} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin). Günlük Yıldız Patlat ile kredi kazanabilirsin.`,
      code: 'INSUFFICIENT_COINS',
      coins: deduction.coins,
      required: cost,
    });
    return;
  }
  let remainingCoins = deduction.coins;
  let refunded = false;
  const safeRefundOnce = async () => {
    if (refunded) return;
    refunded = true;
    remainingCoins = await refundCoins(auth.user.id, cost).catch(() => remainingCoins);
  };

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
  const recentMessages = safeMessages.slice(-6);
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
    'X-Burak-Remaining-Coins': String(remainingCoins),
    'Access-Control-Expose-Headers': 'X-Burak-Remaining-Coins',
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
  const effectiveSystem = safeSystemInstruction?.trim()
    ? `${DEFAULT_SYSTEM_INSTRUCTION}\n\nEk Kullanıcı Talimatı:\n${safeSystemInstruction.trim()}`
    : DEFAULT_SYSTEM_INSTRUCTION;

  let succeeded = false;
  let lastError: unknown = null;
  const switchedFrom: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    if (clientClosed) break;
    const candidate = candidates[i];
    // Guard paid OpenAI fallback with persistent atomic daily UTC cap BEFORE calling the API
    if (candidate.provider === 'openai') {
      const cap = await tryConsumeProviderDailyQuota('openai', getOpenAiDailyLimit()).catch(() => ({
        allowed: false,
        used: getOpenAiDailyLimit(),
        limit: getOpenAiDailyLimit(),
        dayUtc: new Date().toISOString().slice(0, 10),
      }));
      if (!cap.allowed) {
        lastError = new Error(
          `OpenAI günlük istek limiti doldu (${cap.used}/${cap.limit}).`
        );
        console.warn(`[DailyCap] openai skipped (${cap.used}/${cap.limit} for ${cap.dayUtc})`);
        if (i < candidates.length - 1) {
          switchedFrom.push(candidate.label);
          sendEvent('model_switch', {
            from: candidate.id,
            fromLabel: candidate.label,
            reason: 'Günlük ücretli limit doldu',
            nextLabel: candidates[i + 1].label,
          });
        }
        continue;
      }
    }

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
      urlContextEnabled: useUrlContext && candidate.provider === 'gemini' && candidate.supportsSearch,
      coins: remainingCoins,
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
        if (useUrlContext && candidate.supportsSearch) {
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
          messages: safeMessages,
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
        pool: getPoolSnapshot(await loadDailyCaps()),
        coins: remainingCoins,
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
          pool: getPoolSnapshot(await loadDailyCaps()),
          coins: remainingCoins,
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

  if (!succeeded) {
    await safeRefundOnce();
    if (!clientClosed) {
      sendEvent('error', {
        message: formatFriendlyError(lastError),
        pool: getPoolSnapshot(await loadDailyCaps()),
        coins: remainingCoins,
      });
    }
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
  if (!hasAnyConfiguredProvider(providers)) {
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

  const auth = req.auth!;
  const rate = checkRateLimit(`builder:${auth.user.id}`, 10, 60_000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Çok sık web sitesi üretimi isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`,
    });
    return;
  }

  const deduction = await tryDeductCoins(auth.user.id, COIN_COSTS.builder);
  if (!deduction.ok) {
    res.status(403).json({
      error: `Yetersiz kredi! Web Oluşturucu için ${COIN_COSTS.builder} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin).`,
      code: 'INSUFFICIENT_COINS',
      coins: deduction.coins,
      required: COIN_COSTS.builder,
    });
    return;
  }
  const safePrompt = prompt.trim().slice(0, 4000);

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
    ? `Mevcut HTML kodunu şu kullanıcı talimatına göre geliştir ve eksiksiz güncel HTML'i döndür:\n\nTalimat: ${safePrompt}\n\nMevcut HTML:\n${currentHtml.slice(0, 32000)}`
    : `Şu web sitesini sıfırdan tasarla ve kodla:\n\n${safePrompt}`;

  const candidates = getOrderedCandidates(preferredOrder, null, true);
  let lastError: unknown = null;

  for (const candidate of candidates) {
    if (candidate.provider === 'openai') {
      const cap = await tryConsumeProviderDailyQuota('openai', getOpenAiDailyLimit()).catch(() => ({
        allowed: false,
        used: getOpenAiDailyLimit(),
        limit: getOpenAiDailyLimit(),
        dayUtc: new Date().toISOString().slice(0, 10),
      }));
      if (!cap.allowed) {
        lastError = new Error(
          `OpenAI günlük istek limiti doldu (${cap.used}/${cap.limit}).`
        );
        console.warn(`[DailyCap] builder openai skipped (${cap.used}/${cap.limit} for ${cap.dayUtc})`);
        continue;
      }
    }

    const startTime = Date.now();
    recordAttempt(candidate.id);
    try {
      let html = '';
      if (candidate.provider === 'gemini') {
        const builderPayload: Record<string, unknown> = {
          model: candidate.id,
          input: userInput,
          system_instruction: builderSystem,
          stream: false,
          store: false,
        };
        if (candidate.defaultThinkingLevel) {
          builderPayload.generation_config = {
            thinking_level: candidate.defaultThinkingLevel,
          };
        }
        const ai = getAi();
        const interaction = (await ai.interactions.create(
          builderPayload as unknown as Parameters<typeof ai.interactions.create>[0]
        )) as {output_text?: string};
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
      if (!html) throw new Error('Model boş yanıt döndürdü');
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
        coins: deduction.coins,
        pool: getPoolSnapshot(await loadDailyCaps()),
      });
      return;
    } catch (err) {
      lastError = err;
      const info = recordFailure(candidate.id, err);
      if (!info.retryable) break;
    }
  }

  const refundedCoins = await refundCoins(auth.user.id, COIN_COSTS.builder).catch(
    () => deduction.coins
  );
  res.status(502).json({
    error: formatFriendlyError(lastError),
    coins: refundedCoins,
    pool: getPoolSnapshot(await loadDailyCaps()),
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
  meta: {
    model: string;
    modelLabel: string;
    aspectRatio: string;
    switchedFrom?: string;
    remainingCoins?: number;
  }
) {
  res.status(200);
  res.setHeader('Content-Type', mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Burak-Image-Model', meta.model);
  res.setHeader('X-Burak-Image-Model-Label', encodeURIComponent(meta.modelLabel));
  res.setHeader('X-Burak-Aspect-Ratio', meta.aspectRatio);
  if (typeof meta.remainingCoins === 'number') {
    res.setHeader('X-Burak-Remaining-Coins', String(meta.remainingCoins));
  }
  if (meta.switchedFrom) {
    res.setHeader('X-Burak-Switched-From', encodeURIComponent(meta.switchedFrom));
  }
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Burak-Image-Model, X-Burak-Image-Model-Label, X-Burak-Aspect-Ratio, X-Burak-Switched-From, X-Burak-Remaining-Coins'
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

type NvidiaImageModelId =
  | 'black-forest-labs/flux-3-image-klein'
  | 'black-forest-labs/flux.1-dev';

class NvidiaUnavailableError extends Error {
  status: number;
  constructor(status: number, modelId: string) {
    super(`NVIDIA NIM (${modelId}) unavailable (HTTP ${status})`);
    this.name = 'NvidiaUnavailableError';
    this.status = status;
  }
}

async function generateViaNvidiaNim(
  finalPrompt: string,
  apiKey: string,
  modelId: NvidiaImageModelId
): Promise<{buffer: Buffer; mimeType: string}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const endpoint = `https://ai.api.nvidia.com/v1/genai/${modelId}`;
    const payload = {
      prompt: finalPrompt,
      width: 1024,
      height: 1024,
      steps: 25,
      seed: 0,
    };

    const nRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify(payload),
    });

    if (nRes.status === 404 || nRes.status === 402 || nRes.status === 403 || nRes.status === 429) {
      throw new NvidiaUnavailableError(nRes.status, modelId);
    }

    if (!nRes.ok) {
      const text = await nRes.text().catch(() => '');
      throw new Error(`NVIDIA NIM (${modelId}) HTTP ${nRes.status}: ${text.slice(0, 140)}`);
    }

    const contentType = (nRes.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('image/')) {
      const arrBuf = await nRes.arrayBuffer();
      if (!arrBuf.byteLength) throw new Error('NVIDIA NIM boş görsel döndürdü');
      return {buffer: Buffer.from(arrBuf), mimeType: contentType.split(';')[0]};
    }

    const data = (await nRes.json()) as {
      artifacts?: Array<{base64?: string}>;
      image?: string;
      result?: {image?: string};
    };
    const b64 = data.artifacts?.[0]?.base64 || data.image || data.result?.image;
    if (!b64) {
      throw new Error(`NVIDIA NIM (${modelId}) boş görsel verisi döndürdü`);
    }
    return {buffer: Buffer.from(cleanBase64Data(b64), 'base64'), mimeType: 'image/jpeg'};
  } finally {
    clearTimeout(timer);
  }
}

async function generateViaHuggingFace(
  finalPrompt: string,
  hfToken: string
): Promise<{buffer: Buffer; mimeType: string}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const hfRes = await fetch(
      'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': 'application/json',
          Accept: 'image/*',
        },
        signal: controller.signal,
        body: JSON.stringify({inputs: finalPrompt}),
      }
    );

    if (!hfRes.ok) {
      const text = await hfRes.text().catch(() => '');
      throw new Error(`Hugging Face HTTP ${hfRes.status}: ${text.slice(0, 140)}`);
    }

    const contentType = (hfRes.headers.get('content-type') || 'image/jpeg')
      .split(';')[0]
      .toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error(`Hugging Face geçersiz içerik döndürdü (${contentType})`);
    }
    const arrBuf = await hfRes.arrayBuffer();
    if (!arrBuf.byteLength) throw new Error('Hugging Face boş görsel döndürdü');
    return {buffer: Buffer.from(arrBuf), mimeType: contentType};
  } finally {
    clearTimeout(timer);
  }
}

async function generateViaPollinations(
  finalPrompt: string
): Promise<{buffer: Buffer; mimeType: string}> {
  const seed = Math.floor(Math.random() * 1_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(
    finalPrompt
  )}?width=768&height=768&nologo=true&seed=${seed}`;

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
    stylePreset,
    sourceImage,
  } = (req.body ?? {}) as {
    prompt?: string;
    aspectRatio?: string;
    stylePreset?: string;
    sourceImage?: {data: string; mimeType: string};
  };

  if (!prompt || !prompt.trim()) {
    res.status(400).json({error: 'Lütfen oluşturulacak görseli tarif et.'});
    return;
  }

  const auth = req.auth!;
  const rate = checkRateLimit(`image:${auth.user.id}`, 8, 60_000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Çok sık görsel üretimi isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`,
    });
    return;
  }

  const hasSourceImage = Boolean(sourceImage?.data && sourceImage?.mimeType);
  if (hasSourceImage) {
    if (!isAllowedImageMime(sourceImage!.mimeType)) {
      res.status(400).json({error: 'Desteklenmeyen kaynak görsel türü (JPEG, PNG veya WEBP olmalı).'});
      return;
    }
    if (cleanBase64Data(sourceImage!.data).length > 5_600_000) {
      res.status(400).json({error: 'Kaynak görsel boyutu çok büyük (maks. 4 MB).'});
      return;
    }
  }

  const allowedRatios = new Set(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']);
  const safeRatio = allowedRatios.has(aspectRatio) ? aspectRatio : '1:1';
  const safePrompt = prompt.trim().slice(0, 2000);
  const safeStyle = stylePreset?.trim().slice(0, 400);
  const finalPrompt = safeStyle
    ? `${safePrompt}. Style: ${safeStyle}. High quality, crisp details, professional composition.`
    : safePrompt;

  // Atomic server-side balance check & deduction BEFORE any image API call
  const deduction = await tryDeductCoins(auth.user.id, COIN_COSTS.image);
  if (!deduction.ok) {
    res.status(403).json({
      error: `Yetersiz kredi! Görsel üretimi için ${COIN_COSTS.image} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin).`,
      code: 'INSUFFICIENT_COINS',
      coins: deduction.coins,
      required: COIN_COSTS.image,
    });
    return;
  }
  const refundAndFail = async (status: number, errorMessage: string) => {
    const refundedCoins = await refundCoins(auth.user.id, COIN_COSTS.image).catch(
      () => deduction.coins
    );
    res.status(status).json({error: errorMessage, coins: refundedCoins});
  };

  const nvidiaKey = process.env.NVIDIA_API_KEY?.trim();
  const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfApiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const hfToken = process.env.HF_TOKEN?.trim();
  const switchedHistory: string[] = [];
  let lastError: unknown = null;

  // Optional reference-image editing attempts (silent failover into the 4-tier chain below if unavailable)
  if (hasSourceImage) {
    if (process.env.GEMINI_API_KEY?.trim()) {
      try {
        const interaction = await getAi().interactions.create({
          model: 'gemini-3.1-flash-lite-image',
          input: [
            {
              type: 'image' as const,
              data: cleanBase64Data(sourceImage!.data),
              mime_type:
                sourceImage!.mimeType === 'image/jpg' ? 'image/jpeg' : sourceImage!.mimeType,
            },
            {type: 'text' as const, text: finalPrompt},
          ],
          response_format: {type: 'image', aspect_ratio: safeRatio as '1:1'},
          store: false,
        });
        const img = interaction.output_image;
        if (img?.data) {
          sendBinaryImage(res, Buffer.from(img.data, 'base64'), img.mime_type || 'image/png', {
            model: 'gemini-3.1-flash-lite-image',
            modelLabel: 'Flash Lite · Gemini',
            aspectRatio: safeRatio,
            remainingCoins: deduction.coins,
          });
          return;
        }
      } catch (err) {
        lastError = err;
        switchedHistory.push('Gemini Görsel');
        console.warn('[Image] Gemini img2img failed, trying Cloudflare img2img:', err);
      }
    }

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
          switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
          remainingCoins: deduction.coins,
        });
        return;
      } catch (err) {
        lastError = err;
        switchedHistory.push('CF Img2Img');
        console.warn('[Image] Cloudflare img2img failed, falling back to automatic chain:', err);
      }
    }
  }

  // Tier 1: NVIDIA NIM API (flux-3-image-klein -> flux.1-dev)
  if (nvidiaKey) {
    const nvidiaModels: Array<{
      id: NvidiaImageModelId;
      label: string;
    }> = [
      {id: 'black-forest-labs/flux-3-image-klein', label: 'FLUX 3 Image Klein · NVIDIA'},
      {id: 'black-forest-labs/flux.1-dev', label: 'FLUX.1 Dev · NVIDIA'},
    ];
    for (let i = 0; i < nvidiaModels.length; i++) {
      const nm = nvidiaModels[i];
      const isLast = i === nvidiaModels.length - 1;
      try {
        const result = await generateViaNvidiaNim(finalPrompt, nvidiaKey, nm.id);
        sendBinaryImage(res, result.buffer, result.mimeType, {
          model: nm.id,
          modelLabel: nm.label,
          aspectRatio: safeRatio,
          switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
          remainingCoins: deduction.coins,
        });
        return;
      } catch (err) {
        lastError = err;
        switchedHistory.push(nm.label);
        if (err instanceof NvidiaUnavailableError) {
          const skipRemaining =
            err.status === 402 || err.status === 403 || err.status === 429 || isLast;
          if (skipRemaining) {
            console.info('NVIDIA NIM ücretsiz endpoint şu an aktif değil, Cloudflare motoruna geçiliyor');
            break;
          }
          continue;
        }
        console.warn(`[Image] ${nm.label} başarısız, sonraki motora geçiliyor:`, err);
      }
    }
  } else {
    console.info('NVIDIA NIM ücretsiz endpoint şu an aktif değil, Cloudflare motoruna geçiliyor');
  }

  // Tier 2: Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell, steps: 4)
  if (cfAccountId && cfApiToken) {
    try {
      const result = await generateViaWorkersAiRest(finalPrompt, cfAccountId, cfApiToken);
      sendBinaryImage(res, result.buffer, result.mimeType, {
        model: 'flux-1-schnell',
        modelLabel: 'FLUX.1 Schnell · Cloudflare',
        aspectRatio: safeRatio,
        switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
        remainingCoins: deduction.coins,
      });
      return;
    } catch (err) {
      lastError = err;
      switchedHistory.push('FLUX.1 Schnell · Cloudflare');
      console.warn('[Image] Cloudflare Workers AI başarısız, Hugging Face motoruna geçiliyor:', err);
    }
  } else {
    console.warn('[Image] Cloudflare Workers AI anahtarı eksik, Hugging Face motoruna geçiliyor.');
  }

  // Tier 3: Hugging Face Inference API (black-forest-labs/FLUX.1-schnell)
  if (hfToken) {
    try {
      const result = await generateViaHuggingFace(finalPrompt, hfToken);
      sendBinaryImage(res, result.buffer, result.mimeType, {
        model: 'hf-flux-1-schnell',
        modelLabel: 'FLUX.1 Schnell · Hugging Face',
        aspectRatio: safeRatio,
        switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
        remainingCoins: deduction.coins,
      });
      return;
    } catch (err) {
      lastError = err;
      switchedHistory.push('FLUX.1 Schnell · Hugging Face');
      console.warn('[Image] Hugging Face başarısız, Pollinations.ai motoruna geçiliyor:', err);
    }
  } else {
    console.warn('[Image] HF_TOKEN tanımlı değil, Pollinations.ai motoruna geçiliyor.');
  }

  // Tier 4: Pollinations.ai (no account, no API key)
  try {
    const result = await generateViaPollinations(finalPrompt);
    sendBinaryImage(res, result.buffer, result.mimeType, {
      model: 'pollinations',
      modelLabel: 'Pollinations.ai',
      aspectRatio: safeRatio,
      switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
      remainingCoins: deduction.coins,
    });
  } catch (err) {
    const primaryMsg = lastError instanceof Error ? `${lastError.message} · ` : '';
    const fallbackMsg = err instanceof Error ? err.message : String(err);
    await refundAndFail(502, `Görsel üretilemedi: ${primaryMsg}${fallbackMsg}`.slice(0, 220));
  }
});

// Canlı Küre Hızlı Ses (Groq Whisper whisper-large-v3-turbo STT)
app.post(
  '/api/voice/transcribe',
  requireAuth,
  express.raw({type: ['audio/*', 'application/octet-stream'], limit: '10mb'}),
  async (req: AuthedRequest, res) => {
    const rate = checkRateLimit(`voice:${req.auth!.user.id}`, 20, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Çok sık ses çözümleme isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`,
      });
      return;
    }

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
app.all('/api/star-pop/status', (req, res) => {
  res.setHeader('Allow', 'GET, OPTIONS');
  res.status(405).json({error: `/api/star-pop/status yalnızca GET isteklerini kabul eder (gelen: ${req.method}).`});
});
app.all('/api/star-pop', (req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({error: `/api/star-pop yalnızca POST isteklerini kabul eder (gelen: ${req.method}).`});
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
    // Reject cross-origin WebSocket upgrades (CSWSH protection)
    const originHeader = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
    if (originHeader) {
      try {
        const originHost = new URL(originHeader).host.toLowerCase();
        const reqHost = String(request.headers['x-forwarded-host'] || request.headers.host || '')
          .split(',')[0]
          .trim()
          .toLowerCase();
        if (!reqHost || originHost !== reqHost) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  }
});

wss.on('connection', async (clientWs, request) => {
  const reqUrl = new URL(request.url || '/live', `http://${request.headers.host || 'localhost'}`);
  // Prefer HttpOnly session cookie or Authorization header; avoid raw tokens in query string logs
  const token = extractBearerToken({
    headers: request.headers as Record<string, string | string[] | undefined>,
  });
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

  // Server-side atomic credit check before opening Gemini Live API session
  const deduction = await tryDeductCoins(authCheck.auth.user.id, COIN_COSTS.voice);
  if (!deduction.ok) {
    clientWs.send(
      JSON.stringify({
        error: `Yetersiz kredi! Canlı sesli sohbet için ${COIN_COSTS.voice} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin).`,
        insufficientCoins: true,
        coins: deduction.coins,
      })
    );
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
          'Sen Burakai-Rebuilt Canlı Küre sesli asistanısın. Kısa, doğal, enerjik ve samimi Türkçe yanıtlar ver. Kullanıcı konuşmayı kestiğinde hemen dur ve onu dinle.',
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
      clientWs.send(JSON.stringify({ready: true, voiceName, coins: deduction.coins}));
    }
  } catch (err) {
    const refundedCoins = await refundCoins(authCheck.auth.user.id, COIN_COSTS.voice).catch(
      () => deduction.coins
    );
    const msg = err instanceof Error ? err.message : String(err);
    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({error: msg, coins: refundedCoins}));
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
      `Burakai-Rebuilt server running on http://localhost:${PORT} (storage=${getStorageMode()}, providers=${JSON.stringify(getProviderStatuses())})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start Burakai-Rebuilt server:', err);
  process.exit(1);
});
