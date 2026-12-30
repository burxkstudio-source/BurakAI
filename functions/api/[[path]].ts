// Cloudflare Pages Functions catch-all backend for /api/*
// Keeps 100% API contract parity with Express server.ts (Google AI Studio preview)
// Supports native D1 binding (env.DB) first, with D1 REST API fallback.

interface D1PreparedStatement {
  bind(...values: Array<string | number | null>): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{results?: T[]; success?: boolean}>;
  run(): Promise<{success?: boolean}>;
}

interface D1DatabaseBinding {
  prepare(sql: string): D1PreparedStatement;
}

interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface PagesEnv {
  DB?: D1DatabaseBinding;
  AI?: WorkersAiBinding;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_D1_DATABASE_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  ADMIN_USERNAME?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENAI_API_KEY?: string;
}

interface PagesContext {
  request: Request;
  env: PagesEnv;
  params: {path?: string | string[]};
  waitUntil(promise: Promise<unknown>): void;
}

type ModelProvider = 'gemini' | 'groq' | 'openai';

interface PoolModelMeta {
  id: string;
  label: string;
  provider: ModelProvider;
  tier: 'Birincil' | 'Yedek' | 'Kota Kalkanı';
  description: string;
  qualityRank: number;
  limitLabel: string;
  supportsSearch: boolean;
  supportsThinking: boolean;
  supportsVision: boolean;
  defaultThinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
}

interface DbUser {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin' | 'user';
  created_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  is_banned: number;
  ban_until: number | null;
  ban_reason: string | null;
}

interface DbIpBan {
  ip: string;
  username: string | null;
  ban_until: number | null;
  ban_reason: string | null;
  created_at: number;
  created_by: string | null;
}

interface DbMessage {
  id: string;
  user_id: string;
  username: string;
  role: 'user' | 'assistant';
  content: string;
  model_id: string | null;
  provider: string | null;
  ip: string | null;
  created_at: number;
}

interface DbSession {
  token_hash: string;
  user_id: string;
  username: string;
  ip: string | null;
  expires_at: number;
  created_at: number;
}

interface ActiveBanInfo {
  scope: 'ip' | 'user';
  username: string | null;
  ip: string | null;
  reason: string;
  banUntil: number | null;
  remainingMs: number | null;
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{mimeType: string; data: string; name?: string}>;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14;
const PBKDF2_ITERATIONS = 100_000;

const DEFAULT_POOL_MODELS: PoolModelMeta[] = [
  {
    id: 'qwen/qwen3.8-27b',
    label: 'Qwen 3.8 27B · Groq',
    provider: 'groq',
    tier: 'Birincil',
    description: 'Varsayılan ana model — Groq üzerinde yüksek kalite, kodlama ve hızlı yanıt.',
    qualityRank: 1,
    limitLabel: 'Varsayılan · Hızlı',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B · Groq',
    provider: 'groq',
    tier: 'Yedek',
    description: 'Güçlü Groq alternatifi — akıl yürütme ve kodlama için büyük model.',
    qualityRank: 2,
    limitLabel: 'Güçlü Groq',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'openai/gpt-oss-20b',
    label: 'GPT-OSS 20B · Groq',
    provider: 'groq',
    tier: 'Yedek',
    description: 'Hızlı Groq yedek modeli — dengeli kalite ve düşük gecikme.',
    qualityRank: 3,
    limitLabel: 'Yedek · Hızlı',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'allam-2-7b',
    label: 'ALLaM 2 7B · Groq',
    provider: 'groq',
    tier: 'Kota Kalkanı',
    description: 'En hızlı Groq modeli — basit sorular ve kesintisiz kota koruması.',
    qualityRank: 4,
    limitLabel: 'Ultra Hızlı',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    provider: 'gemini',
    tier: 'Kota Kalkanı',
    description: 'Ekonomik görsel analiz ve web arama yedek modeli.',
    qualityRank: 5,
    limitLabel: 'Ekonomik Yedek',
    supportsSearch: true,
    supportsThinking: true,
    supportsVision: true,
    defaultThinkingLevel: 'minimal',
  },
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o Mini · OpenAI',
    provider: 'openai',
    tier: 'Kota Kalkanı',
    description: 'Hızlı, ekonomik ve görsel destekli OpenAI yedek modeli.',
    qualityRank: 6,
    limitLabel: 'Geniş Limit',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'gpt-4.1-mini',
    label: 'GPT-4.1 Mini · OpenAI',
    provider: 'openai',
    tier: 'Yedek',
    description: 'OpenAI dengeli kodlama, metin ve görsel analiz desteği.',
    qualityRank: 7,
    limitLabel: 'Dengeli Limit',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    provider: 'gemini',
    tier: 'Yedek',
    description: 'Yüksek model — yalnızca Derin Düşünme veya manuel seçimde kullanılır.',
    qualityRank: 8,
    limitLabel: 'Derin · Manuel',
    supportsSearch: true,
    supportsThinking: true,
    supportsVision: true,
    defaultThinkingLevel: 'low',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    tier: 'Yedek',
    description: 'Yüksek akıl yürütme — yalnızca Derin Düşünme veya manuel seçimde kullanılır.',
    qualityRank: 9,
    limitLabel: 'Derin · Manuel',
    supportsSearch: true,
    supportsThinking: true,
    supportsVision: true,
    defaultThinkingLevel: 'low',
  },
];

const DEFAULT_SYSTEM_INSTRUCTION = `Sen burakai-rebuilded'sın — Burak Eren Kısa'nın sıfırdan yenileyerek geliştirdiği modern, hızlı, zeki ve samimi Türkçe yapay zeka çalışma alanı asistanısın.
- Varsayılan olarak kullanıcının dilinde (Türkçe) doğal, akıcı ve net yanıtlar ver.
- Kod yazarken temiz, modern ve hatasız çözümler sun; Markdown ve kod bloklarını özenle biçimlendir.
- Gereksiz giriş cümlelerinden kaçın, doğrudan faydalı ve etkileyici yanıt ver.
- Bir URL veya YouTube linki paylaşıldığında içeriği anlaşılır başlıklarla ve maddelerle özetle.`;

// Per-isolate model stats snapshot (best-effort in serverless runtime)
interface PoolStats {
  requests: number;
  successes: number;
  rateLimits: number;
  errors: number;
  cooldownUntil: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

const statsMap = new Map<string, PoolStats>();
let schemaReady = false;
let schemaPromise: Promise<void> | null = null;

function ensureStats(modelId: string): PoolStats {
  let s = statsMap.get(modelId);
  if (!s) {
    s = {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
    };
    statsMap.set(modelId, s);
  }
  return s;
}

function getProviderStatuses(env: PagesEnv) {
  return {
    gemini: Boolean(env.GEMINI_API_KEY?.trim()),
    groq: Boolean(env.GROQ_API_KEY?.trim()),
    openai: Boolean(env.OPENAI_API_KEY?.trim()),
  };
}

function getD1Source(env: PagesEnv): 'binding' | 'rest' | 'missing' {
  if (env.DB && typeof env.DB.prepare === 'function') return 'binding';
  if (
    env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
    env.CLOUDFLARE_D1_DATABASE_ID?.trim() &&
    env.CLOUDFLARE_API_TOKEN?.trim()
  ) {
    return 'rest';
  }
  return 'missing';
}

function getPoolSnapshot(env: PagesEnv) {
  const now = Date.now();
  const providers = getProviderStatuses(env);
  return DEFAULT_POOL_MODELS.map((model) => {
    const s = ensureStats(model.id);
    const configured = providers[model.provider];
    const remainingCooldownSec = Math.max(0, Math.ceil((s.cooldownUntil - now) / 1000));
    const status = !configured
      ? 'unconfigured'
      : remainingCooldownSec > 0
        ? 'cooldown'
        : 'ready';
    return {
      ...model,
      configured,
      stats: {
        ...s,
        status,
        remainingCooldownSec,
      },
    };
  });
}

function baseHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-BurakAI-Backend': 'cloudflare-pages-function',
  });
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v);
    }
  }
  return headers;
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = baseHeaders({'Content-Type': 'application/json; charset=utf-8', ...extraHeaders});
  return new Response(JSON.stringify(data), {status, headers});
}

function methodNotAllowed(pathname: string, allow: string, method: string): Response {
  return jsonResponse(
    {error: `${pathname} yalnızca ${allow.split(',')[0].trim()} isteklerini kabul eder (gelen: ${method}).`},
    405,
    {Allow: allow}
  );
}

// =========================================================================
// D1 ACCESS LAYER (Native Binding env.DB -> REST API Fallback)
// =========================================================================

async function d1Query<T = Record<string, unknown>>(
  env: PagesEnv,
  sql: string,
  params: Array<string | number | null> = []
): Promise<T[]> {
  const source = getD1Source(env);
  if (source === 'binding' && env.DB) {
    const stmt = env.DB.prepare(sql);
    const bound = params.length > 0 ? stmt.bind(...params) : stmt;
    const res = await bound.all<T>();
    return (res.results ?? []) as T[];
  }

  if (source === 'rest') {
    const accountId = env.CLOUDFLARE_ACCOUNT_ID!.trim();
    const databaseId = env.CLOUDFLARE_D1_DATABASE_ID!.trim();
    const apiToken = env.CLOUDFLARE_API_TOKEN!.trim();
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({sql, params}),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Cloudflare D1 REST HTTP ${res.status}: ${text.slice(0, 180)}`);
    }

    const data = (await res.json()) as {
      success: boolean;
      errors?: Array<{message: string}>;
      result?: Array<{results?: T[]}>;
    };
    if (!data.success) {
      throw new Error(data.errors?.map((e) => e.message).join('; ') || 'Cloudflare D1 hatası');
    }
    return data.result?.[0]?.results ?? [];
  }

  throw new Error('D1_NOT_CONFIGURED');
}

async function ensureSchema(env: PagesEnv): Promise<void> {
  if (schemaReady) return;
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    try {
      const existing = await d1Query<{name: string}>(
        env,
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','ip_bans','messages','sessions')"
      );
      if (existing.length >= 4) {
        schemaReady = true;
        return;
      }

      const existingSet = new Set(existing.map((r) => r.name));
      const statements: Array<[string, string]> = [
        [
          'users',
          `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            created_at INTEGER NOT NULL,
            last_login_at INTEGER,
            last_ip TEXT,
            is_banned INTEGER NOT NULL DEFAULT 0,
            ban_until INTEGER,
            ban_reason TEXT
          )`,
        ],
        [
          'ip_bans',
          `CREATE TABLE IF NOT EXISTS ip_bans (
            ip TEXT PRIMARY KEY,
            username TEXT,
            ban_until INTEGER,
            ban_reason TEXT,
            created_at INTEGER NOT NULL,
            created_by TEXT
          )`,
        ],
        [
          'messages',
          `CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            model_id TEXT,
            provider TEXT,
            ip TEXT,
            created_at INTEGER NOT NULL
          )`,
        ],
        [
          'sessions',
          `CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            ip TEXT,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
          )`,
        ],
      ];

      for (const [name, sql] of statements) {
        if (!existingSet.has(name)) {
          await d1Query(env, sql);
        }
      }
      schemaReady = true;
    } finally {
      schemaPromise = null;
    }
  })();

  return schemaPromise;
}

// =========================================================================
// WEB CRYPTO AUTH HELPERS (100% compatible with server/auth.ts)
// =========================================================================

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const len = Math.floor(hex.length / 2);
  const buf = new ArrayBuffer(len);
  const out = new Uint8Array(buf);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hashPassword(password: string): Promise<string> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(saltBytes)}$${bytesToHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts[0] === 'pbkdf2' && parts.length === 4) {
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const hashHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || !saltHex || !hashHex) return false;
    try {
      const saltBytes = hexToBytes(saltHex);
      const expected = hexToBytes(hashHex);
      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt: saltBytes,
          iterations,
        },
        key,
        expected.length * 8
      );
      return constantTimeEqual(new Uint8Array(bits), expected);
    } catch {
      return false;
    }
  }
  return false;
}

function generateSessionToken(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return bytesToHex(new Uint8Array(digest));
}

function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function validateUsername(username: string): string | null {
  if (username.length < 3 || username.length > 24) {
    return 'Kullanıcı adı 3 ile 24 karakter arasında olmalıdır.';
  }
  if (!/^[a-z0-9._-]+$/.test(username)) {
    return 'Kullanıcı adı yalnızca harf, rakam, nokta, alt çizgi ve tire içerebilir.';
  }
  return null;
}

function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 6) {
    return 'Şifre en az 6 karakter olmalıdır.';
  }
  if (password.length > 128) {
    return 'Şifre en fazla 128 karakter olabilir.';
  }
  return null;
}

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp?.trim()) return cfIp.trim().split(',')[0].trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded?.trim()) return forwarded.split(',')[0].trim();
  return 'unknown';
}

const SESSION_COOKIE_NAME = 'burakai_session';

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const raw of cookieHeader.split(';')) {
    const idx = raw.indexOf('=');
    if (idx <= 0) continue;
    const key = raw.slice(0, idx).trim();
    if (key === name) {
      const val = raw.slice(idx + 1).trim();
      try {
        return val ? decodeURIComponent(val) : null;
      } catch {
        return val || null;
      }
    }
  }
  return null;
}

function buildSessionCookieHeader(token: string | null, request: Request): string {
  let isHttps = false;
  try {
    isHttps = new URL(request.url).protocol === 'https:';
  } catch {
    isHttps = false;
  }
  const proto = (request.headers.get('x-forwarded-proto') || '').toLowerCase();
  if (proto.includes('https')) isHttps = true;
  const sameSite = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  if (!token) {
    return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; ${sameSite}`;
  }
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; ${sameSite}`;
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return parseCookieValue(request.headers.get('cookie'), SESSION_COOKIE_NAME);
}

function sanitizePublicUser(user: DbUser) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
    lastIp: user.last_ip,
    isBanned: user.is_banned === 1,
    banUntil: user.ban_until,
    banReason: user.ban_reason,
  };
}

function isConfiguredAdminUsername(env: PagesEnv, username: string): boolean {
  const configured = env.ADMIN_USERNAME?.trim().toLowerCase();
  return Boolean(configured && configured === username);
}

async function checkActiveIpBan(env: PagesEnv, ip: string): Promise<ActiveBanInfo | null> {
  if (!ip || ip === 'unknown') return null;
  const rows = await d1Query<DbIpBan>(env, 'SELECT * FROM ip_bans WHERE ip = ? LIMIT 1', [ip]);
  const ban = rows[0];
  if (!ban) return null;
  const now = Date.now();
  if (ban.ban_until !== null && ban.ban_until <= now) {
    await d1Query(env, 'DELETE FROM ip_bans WHERE ip = ?', [ip]);
    return null;
  }
  return {
    scope: 'ip',
    username: ban.username,
    ip: ban.ip,
    reason: ban.ban_reason || 'Platform kurallarını ihlal.',
    banUntil: ban.ban_until,
    remainingMs: ban.ban_until === null ? null : Math.max(0, ban.ban_until - now),
  };
}

async function checkActiveUserBan(env: PagesEnv, user: DbUser): Promise<ActiveBanInfo | null> {
  if (user.is_banned !== 1) return null;
  const now = Date.now();
  if (user.ban_until !== null && user.ban_until <= now) {
    await d1Query(env, 'UPDATE users SET is_banned = 0, ban_until = NULL, ban_reason = NULL WHERE id = ?', [user.id]);
    return null;
  }
  return {
    scope: 'user',
    username: user.username,
    ip: user.last_ip,
    reason: user.ban_reason || 'Platform kurallarını ihlal.',
    banUntil: user.ban_until,
    remainingMs: user.ban_until === null ? null : Math.max(0, user.ban_until - now),
  };
}

async function authenticateRequest(request: Request, env: PagesEnv): Promise<
  | {ok: true; user: DbUser; tokenHash: string; ip: string}
  | {ok: false; status: number; error: string; ban?: ActiveBanInfo}
> {
  const ip = extractClientIp(request);
  const token = extractBearerToken(request);
  if (!token) {
    const ipBan = await checkActiveIpBan(env, ip);
    if (ipBan) {
      return {
        ok: false,
        status: 403,
        error: 'IP adresiniz geçici veya kalıcı olarak engellendi.',
        ban: ipBan,
      };
    }
    return {ok: false, status: 401, error: 'Oturum açmanız gerekiyor.'};
  }

  const tokenHash = await hashSessionToken(token);
  const [ipBan, sessions] = await Promise.all([
    checkActiveIpBan(env, ip),
    d1Query<DbSession>(env, 'SELECT * FROM sessions WHERE token_hash = ? LIMIT 1', [tokenHash]),
  ]);
  if (ipBan) {
    return {
      ok: false,
      status: 403,
      error: 'IP adresiniz geçici veya kalıcı olarak engellendi.',
      ban: ipBan,
    };
  }

  const session = sessions[0];
  if (!session || session.expires_at <= Date.now()) {
    return {ok: false, status: 401, error: 'Oturum süresi doldu. Lütfen tekrar giriş yapın.'};
  }

  const users = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [session.user_id]);
  const user = users[0];
  if (!user) {
    return {ok: false, status: 401, error: 'Kullanıcı hesabı bulunamadı.'};
  }

  const userBan = await checkActiveUserBan(env, user);
  if (userBan) {
    return {
      ok: false,
      status: 403,
      error: 'Hesabınız engellendi.',
      ban: userBan,
    };
  }

  return {ok: true, user, tokenHash, ip};
}

async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
}

// =========================================================================
// MODEL POOL & AI PROVIDERS (Gemini REST + Groq + OpenAI)
// =========================================================================

function classifyError(err: unknown) {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch = raw.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : 500;
  const lower = raw.toLowerCase();
  const isRateLimit =
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests');
  const isAuthError =
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid_api_key') ||
    lower.includes('permission_denied') ||
    lower.includes('api key not valid');
  const isNotFound =
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('model_not_found') ||
    lower.includes('decommissioned') ||
    lower.includes('does not exist') ||
    lower.includes('not supported');
  const isModelBadRequest =
    status === 400 || lower.includes('empty response') || lower.includes('boş yanıt');
  const isOverloaded =
    status >= 500 ||
    lower.includes('overloaded') ||
    lower.includes('unavailable') ||
    lower.includes('timeout') ||
    lower.includes('fetch failed');

  return {
    status,
    message: raw,
    retryable: isRateLimit || isOverloaded || isNotFound || isAuthError || isModelBadRequest,
    isRateLimit,
    isAuthError,
    cooldownMs: isRateLimit ? 30_000 : isNotFound || isAuthError ? 60_000 : 12_000,
  };
}

function formatFriendlyError(err: unknown): string {
  const info = classifyError(err);
  if (info.isAuthError) {
    return 'API anahtarı doğrulanamadı. Cloudflare Pages > Environment variables içindeki GEMINI_API_KEY, GROQ_API_KEY veya OPENAI_API_KEY ayarlarını kontrol et.';
  }
  if (info.isRateLimit) {
    return 'Şu an model havuzundaki kotalar geçici olarak yoğun. Birkaç saniye içinde tekrar dene.';
  }
  return `İstek tamamlanamadı: ${info.message.slice(0, 180)}`;
}

function getOrderedCandidates(
  env: PagesEnv,
  preferredOrder?: string[],
  pinnedModelId?: string | null,
  autoFailover = true,
  requireVision = false,
  strictOrder = false
): PoolModelMeta[] {
  const byId = new Map(DEFAULT_POOL_MODELS.map((m) => [m.id, m]));
  const providers = getProviderStatuses(env);

  let ordered: PoolModelMeta[] = [];
  if (pinnedModelId && byId.has(pinnedModelId)) {
    ordered.push(byId.get(pinnedModelId)!);
    if (autoFailover) {
      for (const id of preferredOrder ?? DEFAULT_POOL_MODELS.map((m) => m.id)) {
        const m = byId.get(id);
        if (m && !ordered.some((o) => o.id === m.id)) ordered.push(m);
      }
      for (const m of DEFAULT_POOL_MODELS) {
        if (!ordered.some((o) => o.id === m.id)) ordered.push(m);
      }
    }
  } else {
    if (Array.isArray(preferredOrder) && preferredOrder.length > 0) {
      for (const id of preferredOrder) {
        const m = byId.get(id);
        if (m && !ordered.some((o) => o.id === m.id)) ordered.push(m);
      }
    }
    if (!strictOrder || requireVision || ordered.length === 0) {
      for (const m of DEFAULT_POOL_MODELS) {
        if (!ordered.some((o) => o.id === m.id)) ordered.push(m);
      }
    }
    if (!autoFailover) ordered = ordered.slice(0, 1);
  }

  const configured = ordered.filter((m) => providers[m.provider]);
  const fallbackAll = DEFAULT_POOL_MODELS.filter((m) => providers[m.provider]);
  const pool =
    configured.length > 0 ? configured : fallbackAll.length > 0 ? fallbackAll : ordered;
  const capabilityFiltered = requireVision
    ? [...pool.filter((m) => m.supportsVision), ...pool.filter((m) => !m.supportsVision)]
    : pool;

  const now = Date.now();
  const ready = capabilityFiltered.filter((m) => ensureStats(m.id).cooldownUntil <= now);
  const cooling = capabilityFiltered
    .filter((m) => ensureStats(m.id).cooldownUntil > now)
    .sort((a, b) => ensureStats(a.id).cooldownUntil - ensureStats(b.id).cooldownUntil);

  return [...ready, ...cooling];
}

function buildOpenAiMessages(
  systemInstruction: string,
  messages: IncomingMessage[],
  includeVision: boolean
) {
  const out: Array<Record<string, unknown>> = [{role: 'system', content: systemInstruction}];
  const recent = messages.slice(-16);
  recent.forEach((msg, idx) => {
    const attachImages =
      includeVision &&
      msg.role === 'user' &&
      Array.isArray(msg.attachments) &&
      idx >= recent.length - 4 &&
      msg.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'));
    if (attachImages) {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content?.trim()) parts.push({type: 'text', text: msg.content});
      for (const att of msg.attachments ?? []) {
        if (!att?.data || !att?.mimeType?.startsWith('image/')) continue;
        const mime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        parts.push({type: 'image_url', image_url: {url: `data:${mime};base64,${att.data}`}});
      }
      out.push({role: 'user', content: parts});
    } else {
      out.push({role: msg.role === 'assistant' ? 'assistant' : 'user', content: msg.content || ' '});
    }
  });
  return out;
}

async function* streamOpenAiCompat(params: {
  env: PagesEnv;
  provider: 'groq' | 'openai';
  model: string;
  systemInstruction: string;
  messages: IncomingMessage[];
  includeVision: boolean;
}): AsyncGenerator<string, void, unknown> {
  const key =
    params.provider === 'groq'
      ? params.env.GROQ_API_KEY?.trim()
      : params.env.OPENAI_API_KEY?.trim();
  const url =
    params.provider === 'groq'
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
  if (!key) throw new Error(`401 ${params.provider.toUpperCase()}_API_KEY tanımlı değil.`);

  const timeoutMs = params.provider === 'groq' ? 8000 : 15000;
  const controller = new AbortController();
  const connectTimer = setTimeout(() => {
    controller.abort(new Error(`408 ${params.provider.toUpperCase()} zaman aşımı (${timeoutMs}ms)`));
  }, timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        messages: buildOpenAiMessages(params.systemInstruction, params.messages, params.includeVision),
        stream: true,
        temperature: 0.7,
      }),
    });
  } finally {
    clearTimeout(connectTimer);
  }

  if (!res.ok || !res.body) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(`${res.status} ${params.provider.toUpperCase()} hatası: ${bodyText.slice(0, 200)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {choices?: Array<{delta?: {content?: string}}>};
        const delta = parsed.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) yield delta;
      } catch {
        // ignore partial chunk
      }
    }
  }
}

async function* streamGeminiInteractions(params: {
  env: PagesEnv;
  model: string;
  systemInstruction: string;
  messages: IncomingMessage[];
  useWebSearch: boolean;
  useUrlContext: boolean;
  defaultThinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
}): AsyncGenerator<{type: 'text'; text: string} | {type: 'source'; url: string; title?: string}, void, unknown> {
  const key = params.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error('401 GEMINI_API_KEY tanımlı değil.');

  const recent = params.messages.slice(-6);
  const inputSteps = recent.map((msg, idx) => {
    const blocks: Array<Record<string, unknown>> = [];
    if (msg.role === 'user' && Array.isArray(msg.attachments) && idx >= recent.length - 4) {
      for (const att of msg.attachments) {
        if (!att?.data || !att?.mimeType) continue;
        const mime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        if (mime.startsWith('image/')) blocks.push({type: 'image', mime_type: mime, data: att.data});
        else if (mime.startsWith('audio/')) blocks.push({type: 'audio', mime_type: mime, data: att.data});
        else if (mime === 'application/pdf') blocks.push({type: 'document', mime_type: mime, data: att.data});
      }
    }
    if (msg.content?.trim()) blocks.push({type: 'text', text: msg.content});
    if (blocks.length === 0) blocks.push({type: 'text', text: ' '});
    return {type: msg.role === 'assistant' ? 'model_output' : 'user_input', content: blocks};
  });

  const body: Record<string, unknown> = {
    model: params.model,
    input: inputSteps,
    system_instruction: params.systemInstruction,
    stream: true,
    store: false,
  };
  const tools: Array<Record<string, unknown>> = [];
  if (params.useWebSearch) tools.push({type: 'google_search'});
  if (params.useUrlContext) tools.push({type: 'url_context'});
  if (tools.length > 0) body.tools = tools;
  if (params.defaultThinkingLevel && !params.useWebSearch) {
    body.generation_config = {thinking_level: params.defaultThinkingLevel};
  }

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': key,
      'User-Agent': 'aistudio-build',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${res.status} Gemini hatası: ${errText.slice(0, 200)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const ev = JSON.parse(payload) as {
          event_type?: string;
          delta?: {
            type?: string;
            text?: string;
            annotations?: Array<{type?: string; url?: string; title?: string}>;
          };
          step?: {
            type?: string;
            content?: Array<{annotations?: Array<{type?: string; url?: string; title?: string}>}>;
          };
        };
        if (ev.event_type === 'step.delta') {
          if (ev.delta?.type === 'text' && ev.delta.text) {
            yield {type: 'text', text: ev.delta.text};
          }
          if (Array.isArray(ev.delta?.annotations)) {
            for (const ann of ev.delta.annotations) {
              if (ann.type === 'url_citation' && ann.url) {
                yield {type: 'source', url: ann.url, title: ann.title};
              }
            }
          }
        } else if (ev.event_type === 'step.stop' || ev.event_type === 'interaction.completed') {
          if (ev.step?.type === 'model_output' && Array.isArray(ev.step.content)) {
            for (const block of ev.step.content) {
              if (Array.isArray(block.annotations)) {
                for (const ann of block.annotations) {
                  if (ann.type === 'url_citation' && ann.url) {
                    yield {type: 'source', url: ann.url, title: ann.title};
                  }
                }
              }
            }
          }
        }
      } catch {
        // ignore partial SSE chunk
      }
    }
  }
}

async function generateOpenAiCompatText(params: {
  env: PagesEnv;
  provider: 'groq' | 'openai';
  model: string;
  systemInstruction: string;
  userPrompt: string;
}): Promise<string> {
  const key =
    params.provider === 'groq'
      ? params.env.GROQ_API_KEY?.trim()
      : params.env.OPENAI_API_KEY?.trim();
  const url =
    params.provider === 'groq'
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
  if (!key) throw new Error(`401 ${params.provider.toUpperCase()}_API_KEY tanımlı değil.`);

  const timeoutMs = params.provider === 'groq' ? 16000 : 25000;
  const res = await fetch(url, {
    method: 'POST',
    headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: params.model,
      messages: [
        {role: 'system', content: params.systemInstruction},
        {role: 'user', content: params.userPrompt},
      ],
      stream: false,
      temperature: 0.65,
    }),
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(`${res.status} ${params.provider.toUpperCase()} hatası: ${bodyText.slice(0, 200)}`);
  }
  const data = (await res.json()) as {choices?: Array<{message?: {content?: string}}>};
  return (data.choices?.[0]?.message?.content ?? '').trim();
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>"']+/gi);
  return matches ? Array.from(new Set(matches)).slice(0, 5) : [];
}

// =========================================================================
// MAIN ROUTER
// =========================================================================

export async function onRequest(context: PagesContext): Promise<Response> {
  const {request, env} = context;
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/api';

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: baseHeaders({
        Allow: 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      }),
    });
  }

  const d1Source = getD1Source(env);
  const providers = getProviderStatuses(env);

  // Public pool status works even if D1 isn't bound yet
  if (pathname === '/api/pool/status') {
    if (method !== 'GET') return methodNotAllowed(pathname, 'GET, OPTIONS', method);
    return jsonResponse({
      ok: true,
      hasApiKey: providers.gemini || providers.groq || providers.openai,
      providers,
      storageMode: d1Source === 'missing' ? 'memory' : 'd1',
      d1Source,
      backend: 'cloudflare-pages-function',
      models: getPoolSnapshot(env),
      timestamp: Date.now(),
    });
  }

  // Auth status reports D1 wiring cleanly even when missing
  if (pathname === '/api/auth/status') {
    if (method !== 'GET') return methodNotAllowed(pathname, 'GET, OPTIONS', method);
    if (d1Source === 'missing') {
      return jsonResponse({
        ok: true,
        storageMode: 'memory',
        d1Source: 'missing',
        backend: 'cloudflare-pages-function',
        banned: false,
        ban: null,
        needsFirstAdmin: false,
        totalUsers: 0,
        providers,
        error:
          'Cloudflare D1 bağlı değil. Pages Dashboard > Settings > Functions > D1 database bindings bölümünde "DB" bağlaması ekleyin veya CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_D1_DATABASE_ID / CLOUDFLARE_API_TOKEN değişkenlerini tanımlayın.',
      });
    }
    try {
      await ensureSchema(env);
      const ip = extractClientIp(request);
      const ipBan = await checkActiveIpBan(env, ip);
      const totalRows = await d1Query<{cnt: number}>(env, 'SELECT COUNT(*) as cnt FROM users');
      const adminRows = await d1Query<{cnt: number}>(
        env,
        "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'"
      );
      return jsonResponse({
        ok: true,
        storageMode: 'd1',
        d1Source,
        backend: 'cloudflare-pages-function',
        banned: Boolean(ipBan),
        ban: ipBan,
        needsFirstAdmin:
          Number(adminRows[0]?.cnt ?? 0) === 0 && !Boolean(env.ADMIN_USERNAME?.trim()),
        totalUsers: Number(totalRows[0]?.cnt ?? 0),
        providers,
      });
    } catch (err) {
      return jsonResponse(
        {error: `D1 bağlantı hatası: ${err instanceof Error ? err.message : String(err)}`},
        500
      );
    }
  }

  // From here on, verify D1 is actually configured on Cloudflare Pages
  if (
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/admin/') ||
    pathname === '/api/pool/reset' ||
    pathname === '/api/chat/stream' ||
    pathname === '/api/chat' ||
    pathname === '/api/builder/generate' ||
    pathname === '/api/image/generate' ||
    pathname === '/api/voice/transcribe'
  ) {
    if (d1Source === 'missing') {
      return jsonResponse(
        {
          error:
            'Cloudflare D1 veritabanı bağlı değil. Cloudflare Pages > Settings > Bindings altında "DB" D1 bağlamasını (veya REST API anahtarlarını) ekleyin.',
          d1Source: 'missing',
        },
        503
      );
    }
    await ensureSchema(env);
  }

  try {
    // POST /api/auth/register
    if (pathname === '/api/auth/register') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const ip = extractClientIp(request);
      const ipBan = await checkActiveIpBan(env, ip);
      if (ipBan) {
        return jsonResponse(
          {
            error: 'IP adresiniz engellendiği için yeni hesap oluşturamazsınız.',
            banned: true,
            ban: ipBan,
          },
          403
        );
      }

      const body = await readJsonBody<{username?: unknown; password?: unknown}>(request);
      const username = normalizeUsername(body.username);
      const uErr = validateUsername(username);
      if (uErr) return jsonResponse({error: uErr}, 400);
      const pErr = validatePassword(body.password);
      if (pErr) return jsonResponse({error: pErr}, 400);

      const existing = await d1Query<DbUser>(
        env,
        'SELECT * FROM users WHERE username = ? LIMIT 1',
        [username]
      );
      if (existing.length > 0) {
        return jsonResponse({error: 'Bu kullanıcı adı zaten alınmış.'}, 409);
      }

      const adminRows = await d1Query<{cnt: number}>(
        env,
        "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'"
      );
      const role: 'admin' | 'user' =
        isConfiguredAdminUsername(env, username) ||
        (!env.ADMIN_USERNAME?.trim() && Number(adminRows[0]?.cnt ?? 0) === 0)
          ? 'admin'
          : 'user';

      const now = Date.now();
      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(body.password as string);

      const newUser: DbUser = {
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

      await d1Query(
        env,
        `INSERT INTO users (id, username, password_hash, role, created_at, last_login_at, last_ip, is_banned, ban_until, ban_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newUser.id,
          newUser.username,
          newUser.password_hash,
          newUser.role,
          newUser.created_at,
          newUser.last_login_at,
          newUser.last_ip,
          0,
          null,
          null,
        ]
      );

      const token = generateSessionToken();
      await d1Query(
        env,
        `INSERT INTO sessions (token_hash, user_id, username, ip, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [await hashSessionToken(token), userId, username, ip, now + SESSION_TTL_MS, now]
      );

      return jsonResponse(
        {ok: true, token, user: sanitizePublicUser(newUser), storageMode: 'd1', d1Source},
        201,
        {'Set-Cookie': buildSessionCookieHeader(token, request)}
      );
    }

    // POST /api/auth/login
    if (pathname === '/api/auth/login') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const ip = extractClientIp(request);
      const ipBan = await checkActiveIpBan(env, ip);
      if (ipBan) {
        return jsonResponse({error: 'IP adresiniz engellendi.', banned: true, ban: ipBan}, 403);
      }

      const body = await readJsonBody<{username?: unknown; password?: unknown}>(request);
      const username = normalizeUsername(body.username);
      if (!username || typeof body.password !== 'string') {
        return jsonResponse({error: 'Kullanıcı adı ve şifre gereklidir.'}, 400);
      }

      const rows = await d1Query<DbUser>(
        env,
        'SELECT * FROM users WHERE username = ? LIMIT 1',
        [username]
      );
      const user = rows[0];
      if (!user || !(await verifyPassword(body.password, user.password_hash))) {
        return jsonResponse({error: 'Kullanıcı adı veya şifre hatalı.'}, 401);
      }

      const userBan = await checkActiveUserBan(env, user);
      if (userBan) {
        return jsonResponse({error: 'Hesabınız engellendi.', banned: true, ban: userBan}, 403);
      }

      if (isConfiguredAdminUsername(env, user.username) && user.role !== 'admin') {
        user.role = 'admin';
        await d1Query(env, "UPDATE users SET role = 'admin' WHERE id = ?", [user.id]);
      }

      const now = Date.now();
      await d1Query(env, 'UPDATE users SET last_login_at = ?, last_ip = ? WHERE id = ?', [
        now,
        ip,
        user.id,
      ]);
      user.last_login_at = now;
      user.last_ip = ip;

      const token = generateSessionToken();
      await d1Query(
        env,
        `INSERT INTO sessions (token_hash, user_id, username, ip, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [await hashSessionToken(token), user.id, user.username, ip, now + SESSION_TTL_MS, now]
      );

      return jsonResponse(
        {
          ok: true,
          token,
          user: sanitizePublicUser(user),
          storageMode: 'd1',
          d1Source,
        },
        200,
        {'Set-Cookie': buildSessionCookieHeader(token, request)}
      );
    }

    // GET /api/auth/me
    if (pathname === '/api/auth/me') {
      if (method !== 'GET') return methodNotAllowed(pathname, 'GET, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        let needsFirstAdmin = false;
        if (auth.status === 401 && !env.ADMIN_USERNAME?.trim()) {
          const adminRows = await d1Query<{cnt: number}>(
            env,
            "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'"
          );
          needsFirstAdmin = Number(adminRows[0]?.cnt ?? 0) === 0;
        }
        return jsonResponse(
          {
            error: auth.error,
            banned: Boolean(auth.ban),
            ban: auth.ban ?? null,
            needsFirstAdmin,
            storageMode: 'd1',
            d1Source,
            providers,
          },
          auth.status
        );
      }
      return jsonResponse({
        ok: true,
        token: extractBearerToken(request),
        user: sanitizePublicUser(auth.user),
        storageMode: 'd1',
        d1Source,
        providers,
      });
    }

    // POST /api/auth/logout
    if (pathname === '/api/auth/logout') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const token = extractBearerToken(request);
      if (token) {
        await d1Query(env, 'DELETE FROM sessions WHERE token_hash = ?', [
          await hashSessionToken(token),
        ]);
      }
      return jsonResponse({ok: true}, 200, {'Set-Cookie': buildSessionCookieHeader(null, request)});
    }

    // GET /api/admin/overview
    if (pathname === '/api/admin/overview') {
      if (method !== 'GET') return methodNotAllowed(pathname, 'GET, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (auth.user.role !== 'admin') {
        return jsonResponse({error: 'Bu işlem için yönetici (admin) yetkisi gerekiyor.'}, 403);
      }
      const q = url.searchParams.get('q')?.trim().toLowerCase() || '';
      const [users, ipBans, messages] = await Promise.all([
        d1Query<DbUser>(env, 'SELECT * FROM users ORDER BY created_at DESC LIMIT 200'),
        d1Query<DbIpBan>(env, 'SELECT * FROM ip_bans ORDER BY created_at DESC LIMIT 200'),
        q
          ? d1Query<DbMessage>(
              env,
              'SELECT * FROM messages WHERE LOWER(username) LIKE ? ORDER BY created_at DESC LIMIT 180',
              [`%${q}%`]
            )
          : d1Query<DbMessage>(env, 'SELECT * FROM messages ORDER BY created_at DESC LIMIT 180'),
      ]);
      return jsonResponse({
        ok: true,
        storageMode: 'd1',
        d1Source,
        providers,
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
    }

    // POST /api/admin/ban
    if (pathname === '/api/admin/ban') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (auth.user.role !== 'admin') {
        return jsonResponse({error: 'Bu işlem için yönetici (admin) yetkisi gerekiyor.'}, 403);
      }

      const body = await readJsonBody<{
        userId?: string;
        username?: string;
        ip?: string;
        durationHours?: number;
        permanent?: boolean;
        reason?: string;
        alsoBanIp?: boolean;
      }>(request);

      const reason =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 280)
          : 'Platform kurallarına aykırı kullanım.';
      const hours = Number(body.durationHours);
      const banUntil = body.permanent
        ? null
        : Date.now() +
          Math.max(1, Math.min(24 * 365, Number.isFinite(hours) && hours > 0 ? hours : 24)) *
            3_600_000;
      const alsoBanIp = body.alsoBanIp ?? true;

      let targetUser: DbUser | null = null;
      if (typeof body.userId === 'string' && body.userId.trim()) {
        const rows = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [
          body.userId.trim(),
        ]);
        targetUser = rows[0] ?? null;
      } else if (typeof body.username === 'string' && body.username.trim()) {
        const rows = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE username = ? LIMIT 1', [
          normalizeUsername(body.username),
        ]);
        targetUser = rows[0] ?? null;
      }

      if (targetUser && targetUser.id === auth.user.id) {
        return jsonResponse({error: 'Kendi yönetici hesabınızı engelleyemezsiniz.'}, 400);
      }

      const now = Date.now();
      if (targetUser) {
        await d1Query(
          env,
          'UPDATE users SET is_banned = 1, ban_until = ?, ban_reason = ? WHERE id = ?',
          [banUntil, reason, targetUser.id]
        );
        await d1Query(env, 'DELETE FROM sessions WHERE user_id = ?', [targetUser.id]);
        if (alsoBanIp && targetUser.last_ip && targetUser.last_ip !== 'unknown') {
          await d1Query(
            env,
            `INSERT INTO ip_bans (ip, username, ban_until, ban_reason, created_at, created_by)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(ip) DO UPDATE SET
               username = excluded.username,
               ban_until = excluded.ban_until,
               ban_reason = excluded.ban_reason,
               created_at = excluded.created_at,
               created_by = excluded.created_by`,
            [targetUser.last_ip, targetUser.username, banUntil, reason, now, auth.user.username]
          );
          await d1Query(env, 'DELETE FROM sessions WHERE ip = ?', [targetUser.last_ip]);
        }
      }

      const cleanIp = typeof body.ip === 'string' ? body.ip.trim() : '';
      if (cleanIp) {
        await d1Query(
          env,
          `INSERT INTO ip_bans (ip, username, ban_until, ban_reason, created_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(ip) DO UPDATE SET
             username = excluded.username,
             ban_until = excluded.ban_until,
             ban_reason = excluded.ban_reason,
             created_at = excluded.created_at,
             created_by = excluded.created_by`,
          [cleanIp, targetUser?.username ?? null, banUntil, reason, now, auth.user.username]
        );
        await d1Query(env, 'DELETE FROM sessions WHERE ip = ?', [cleanIp]);
      }

      if (!targetUser && !cleanIp) {
        return jsonResponse({error: 'Yasaklamak için bir kullanıcı veya IP adresi seçin.'}, 400);
      }

      return jsonResponse({ok: true, banUntil, reason});
    }

    // POST /api/admin/unban
    if (pathname === '/api/admin/unban') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (auth.user.role !== 'admin') {
        return jsonResponse({error: 'Bu işlem için yönetici (admin) yetkisi gerekiyor.'}, 403);
      }
      const body = await readJsonBody<{userId?: string; ip?: string}>(request);
      if (typeof body.userId === 'string' && body.userId.trim()) {
        const rows = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [
          body.userId.trim(),
        ]);
        const target = rows[0];
        if (target) {
          await d1Query(
            env,
            'UPDATE users SET is_banned = 0, ban_until = NULL, ban_reason = NULL WHERE id = ?',
            [target.id]
          );
          if (target.last_ip) {
            await d1Query(env, 'DELETE FROM ip_bans WHERE ip = ?', [target.last_ip]);
          }
        }
      }
      if (typeof body.ip === 'string' && body.ip.trim()) {
        await d1Query(env, 'DELETE FROM ip_bans WHERE ip = ?', [body.ip.trim()]);
      }
      return jsonResponse({ok: true});
    }

    // DELETE /api/admin/messages/:id
    if (pathname.startsWith('/api/admin/messages/')) {
      if (method !== 'DELETE') return methodNotAllowed(pathname, 'DELETE, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (auth.user.role !== 'admin') {
        return jsonResponse({error: 'Bu işlem için yönetici (admin) yetkisi gerekiyor.'}, 403);
      }
      const id = decodeURIComponent(pathname.slice('/api/admin/messages/'.length));
      if (!id) return jsonResponse({error: 'Mesaj kimliği eksik.'}, 400);
      await d1Query(env, 'DELETE FROM messages WHERE id = ?', [id]);
      return jsonResponse({ok: true});
    }

    // POST /api/pool/reset
    if (pathname === '/api/pool/reset') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      statsMap.clear();
      return jsonResponse({ok: true, providers, models: getPoolSnapshot(env)});
    }

    // POST /api/chat/stream & /api/chat
    if (pathname === '/api/chat/stream' || pathname === '/api/chat') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (!providers.gemini && !providers.groq && !providers.openai) {
        return jsonResponse(
          {
            error:
              'Sunucuda tanımlı model API anahtarı bulunamadı. Cloudflare Pages > Environment variables panelinden GEMINI_API_KEY, GROQ_API_KEY veya OPENAI_API_KEY ekleyin.',
          },
          500
        );
      }

      const body = await readJsonBody<{
        messages?: IncomingMessage[];
        useWebSearch?: boolean;
        systemInstruction?: string;
        preferredOrder?: string[];
        pinnedModelId?: string | null;
        autoFailover?: boolean;
        strictOrder?: boolean;
      }>(request);

      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (messages.length === 0) {
        return jsonResponse({error: 'Gönderilecek mesaj bulunamadı.'}, 400);
      }

      const lastUserMsg = messages[messages.length - 1];
      const useWebSearch = Boolean(body.useWebSearch);
      const useUrlContext = extractUrls(lastUserMsg?.content || '').length > 0;
      const hasImageAttachment = messages.some(
        (m) =>
          m.role === 'user' &&
          Array.isArray(m.attachments) &&
          m.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'))
      );

      if (lastUserMsg?.role === 'user' && lastUserMsg.content?.trim()) {
        context.waitUntil(
          d1Query(
            env,
            `INSERT INTO messages (id, user_id, username, role, content, model_id, provider, ip, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              auth.user.id,
              auth.user.username,
              'user',
              lastUserMsg.content.slice(0, 8000),
              null,
              null,
              auth.ip,
              Date.now(),
            ]
          ).catch(() => {})
        );
      }

      const candidates = getOrderedCandidates(
        env,
        body.preferredOrder,
        body.pinnedModelId,
        body.autoFailover ?? true,
        hasImageAttachment,
        Boolean(body.strictOrder)
      );
      const effectiveSystem = body.systemInstruction?.trim()
        ? `${DEFAULT_SYSTEM_INSTRUCTION}\n\nEk Kullanıcı Talimatı:\n${body.systemInstruction.trim()}`
        : DEFAULT_SYSTEM_INSTRUCTION;

      const {readable, writable} = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();

      const sendEvent = async (event: string, data: unknown) => {
        await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const runStream = async () => {
        let succeeded = false;
        let lastError: unknown = null;
        const switchedFrom: string[] = [];

        try {
          for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            const startTime = Date.now();
            ensureStats(candidate.id).requests += 1;

            await sendEvent('meta', {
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
                for await (const item of streamGeminiInteractions({
                  env,
                  model: candidate.id,
                  systemInstruction: effectiveSystem,
                  messages,
                  useWebSearch: useWebSearch && candidate.supportsSearch,
                  useUrlContext,
                  defaultThinkingLevel: candidate.defaultThinkingLevel,
                })) {
                  if (item.type === 'text') {
                    emittedAnyText = true;
                    assistantFullText += item.text;
                    await sendEvent('delta', {text: item.text});
                  } else if (!seenUrls.has(item.url)) {
                    seenUrls.add(item.url);
                    sources.push({url: item.url, title: item.title});
                  }
                }
              } else {
                for await (const chunk of streamOpenAiCompat({
                  env,
                  provider: candidate.provider,
                  model: candidate.id,
                  systemInstruction: effectiveSystem,
                  messages,
                  includeVision: candidate.supportsVision,
                })) {
                  emittedAnyText = true;
                  assistantFullText += chunk;
                  await sendEvent('delta', {text: chunk});
                }
              }

              if (!assistantFullText.trim()) {
                throw new Error('Model boş yanıt döndürdü');
              }

              if (sources.length > 0) {
                await sendEvent('sources', {sources});
              }

              await d1Query(
                env,
                `INSERT INTO messages (id, user_id, username, role, content, model_id, provider, ip, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  crypto.randomUUID(),
                  auth.user.id,
                  auth.user.username,
                  'assistant',
                  assistantFullText.slice(0, 8000),
                  candidate.id,
                  candidate.provider,
                  auth.ip,
                  Date.now(),
                ]
              ).catch(() => {});

              const st = ensureStats(candidate.id);
              st.successes += 1;
              st.cooldownUntil = 0;
              st.lastLatencyMs = Date.now() - startTime;
              st.lastError = null;

              await sendEvent('done', {
                model: candidate.id,
                label: candidate.label,
                provider: candidate.provider,
                tier: candidate.tier,
                latencyMs: st.lastLatencyMs,
                switchedFrom: switchedFrom.length > 0 ? switchedFrom : undefined,
                pool: getPoolSnapshot(env),
              });
              succeeded = true;
              break;
            } catch (err) {
              lastError = err;
              const info = classifyError(err);
              const st = ensureStats(candidate.id);
              st.errors += 1;
              if (info.isRateLimit) st.rateLimits += 1;
              st.cooldownUntil = Date.now() + info.cooldownMs;
              st.lastError = info.message.slice(0, 220);

              if (emittedAnyText) {
                await sendEvent('error', {
                  message: formatFriendlyError(err),
                  pool: getPoolSnapshot(env),
                });
                succeeded = true;
                break;
              }
              if (!info.retryable || i === candidates.length - 1) break;

              switchedFrom.push(candidate.label);
              await sendEvent('model_switch', {
                from: candidate.id,
                fromLabel: candidate.label,
                reason: info.isRateLimit
                  ? 'Kota yoğunluğu'
                  : info.isAuthError
                    ? 'Anahtar hatası'
                    : 'Geçici hata',
                nextLabel: candidates[i + 1].label,
              });
            }
          }

          if (!succeeded) {
            await sendEvent('error', {
              message: formatFriendlyError(lastError),
              pool: getPoolSnapshot(env),
            });
          }
        } finally {
          await writer.close().catch(() => {});
        }
      };

      context.waitUntil(runStream());

      return new Response(readable, {
        status: 200,
        headers: baseHeaders({
          'Content-Type': 'text/event-stream; charset=utf-8',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        }),
      });
    }

    // POST /api/builder/generate
    if (pathname === '/api/builder/generate') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (!providers.gemini && !providers.groq && !providers.openai) {
        return jsonResponse({error: 'Sunucuda tanımlı model API anahtarı yok.'}, 500);
      }
      const body = await readJsonBody<{
        prompt?: string;
        currentHtml?: string;
        preferredOrder?: string[];
      }>(request);
      if (!body.prompt?.trim()) {
        return jsonResponse({error: 'Lütfen oluşturulacak web sitesini tarif et.'}, 400);
      }

      const builderSystem = `Sen dünya standartlarında bir kıdemli frontend tasarımcısı ve yazılım mühendisisin.
Görevin, kullanıcının isteğine göre TEK DOSYALIK, eksiksiz, responsive, çarpıcı ve hatasız bir HTML5 web sayfası üretmek.
Kurallar:
- Yalnızca ham HTML kodu döndür. Markdown kod çiti (\`\`\`html veya \`\`\`) veya açıklama metni KESİNLİKLE yazma.
- <!doctype html> ile başla ve </html> ile bitir.
- <script src="https://cdn.tailwindcss.com"></script> ve uygun Google Fonts kullan.
- Tüm metinleri kullanıcı hangi dilde istediyse o dilde (varsayılan Türkçe) yaz.`;

      const userInput = body.currentHtml?.trim()
        ? `Mevcut HTML kodunu şu kullanıcı talimatına göre geliştir ve eksiksiz güncel HTML'i döndür:\n\nTalimat: ${body.prompt.trim()}\n\nMevcut HTML:\n${body.currentHtml.slice(0, 32000)}`
        : `Şu web sitesini sıfırdan tasarla ve kodla:\n\n${body.prompt.trim()}`;

      const candidates = getOrderedCandidates(env, body.preferredOrder, null, true);
      let lastError: unknown = null;

      for (const candidate of candidates) {
        const startTime = Date.now();
        ensureStats(candidate.id).requests += 1;
        try {
          let html = '';
          if (candidate.provider === 'gemini') {
            for await (const item of streamGeminiInteractions({
              env,
              model: candidate.id,
              systemInstruction: builderSystem,
              messages: [{role: 'user', content: userInput}],
              useWebSearch: false,
              useUrlContext: false,
              defaultThinkingLevel: candidate.defaultThinkingLevel ?? 'low',
            })) {
              if (item.type === 'text') html += item.text;
            }
          } else {
            html = await generateOpenAiCompatText({
              env,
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

          const st = ensureStats(candidate.id);
          st.successes += 1;
          st.lastLatencyMs = Date.now() - startTime;
          return jsonResponse({
            ok: true,
            html,
            model: candidate.id,
            label: candidate.label,
            provider: candidate.provider,
            latencyMs: st.lastLatencyMs,
            pool: getPoolSnapshot(env),
          });
        } catch (err) {
          lastError = err;
          const info = classifyError(err);
          ensureStats(candidate.id).errors += 1;
          if (!info.retryable) break;
        }
      }

      return jsonResponse({error: formatFriendlyError(lastError), pool: getPoolSnapshot(env)}, 502);
    }

    // POST /api/image/generate — Binary stream responses (CF 128 MB RAM safe) + img2img fallback
    if (pathname === '/api/image/generate') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      const body = await readJsonBody<{
        prompt?: string;
        aspectRatio?: string;
        model?: string;
        stylePreset?: string;
        sourceImage?: {data: string; mimeType: string};
      }>(request);
      if (!body.prompt?.trim()) {
        return jsonResponse({error: 'Lütfen oluşturulacak görseli tarif et.'}, 400);
      }

      const cleanBase64 = (raw: string): string => {
        const idx = raw.indexOf('base64,');
        return (idx >= 0 ? raw.slice(idx + 7) : raw).replace(/\s+/g, '');
      };

      const base64ToBytes = (b64: string): Uint8Array<ArrayBuffer> => {
        const binary = atob(cleanBase64(b64));
        const buf = new ArrayBuffer(binary.length);
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      };

      const binaryImageResponse = (
        payload: BodyInit | Uint8Array,
        mimeType: string,
        meta: {model: string; modelLabel: string; aspectRatio: string; switchedFrom?: string}
      ): Response => {
        const extra: Record<string, string> = {
          'Content-Type': mimeType,
          'X-Content-Type-Options': 'nosniff',
          'X-Burak-Image-Model': meta.model,
          'X-Burak-Image-Model-Label': encodeURIComponent(meta.modelLabel),
          'X-Burak-Aspect-Ratio': meta.aspectRatio,
          'Access-Control-Expose-Headers':
            'X-Burak-Image-Model, X-Burak-Image-Model-Label, X-Burak-Aspect-Ratio, X-Burak-Switched-From',
        };
        if (meta.switchedFrom) {
          extra['X-Burak-Switched-From'] = encodeURIComponent(meta.switchedFrom);
        }
        return new Response(payload as BodyInit, {status: 200, headers: baseHeaders(extra)});
      };

      const ratioToDims = (ratio: string): {width: number; height: number} => {
        switch (ratio) {
          case '16:9': return {width: 1024, height: 576};
          case '9:16': return {width: 576, height: 1024};
          case '4:3': return {width: 1024, height: 768};
          case '3:4': return {width: 768, height: 1024};
          case '3:2': return {width: 1024, height: 680};
          case '2:3': return {width: 680, height: 1024};
          default: return {width: 1024, height: 1024};
        }
      };

      const allowedRatios = new Set(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']);
      const safeRatio = body.aspectRatio && allowedRatios.has(body.aspectRatio) ? body.aspectRatio : '1:1';
      const requestedModel = body.model || 'auto';
      const finalPrompt = body.stylePreset?.trim()
        ? `${body.prompt.trim()}. Style: ${body.stylePreset.trim()}. High quality, crisp details, professional composition.`
        : body.prompt.trim();

      const wantsGemini =
        requestedModel === 'gemini-3.1-flash-lite-image' ||
        requestedModel === 'gemini-nano-banana-3';
      const hasSourceImage = Boolean(body.sourceImage?.data && body.sourceImage?.mimeType);
      let geminiFailReason: string | undefined;

      if (hasSourceImage || wantsGemini) {
        const key = env.GEMINI_API_KEY?.trim();
        if (key) {
          const safeGeminiModel =
            requestedModel === 'gemini-nano-banana-3'
              ? 'gemini-nano-banana-3'
              : 'gemini-3.1-flash-lite-image';
          const input = hasSourceImage
            ? [
                {
                  type: 'image',
                  data: cleanBase64(body.sourceImage!.data),
                  mime_type: body.sourceImage!.mimeType,
                },
                {type: 'text', text: finalPrompt},
              ]
            : finalPrompt;

          try {
            const gRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': key,
                'User-Agent': 'aistudio-build',
              },
              body: JSON.stringify({
                model: safeGeminiModel,
                input,
                response_format: {type: 'image', aspect_ratio: safeRatio},
                store: false,
              }),
            });
            if (!gRes.ok) {
              const text = await gRes.text().catch(() => '');
              const info = classifyError(`${gRes.status} ${text}`);
              geminiFailReason =
                info.isRateLimit || info.isAuthError
                  ? 'Gemini (ücretli/Pro kota)'
                  : 'Gemini Görsel';
              if (wantsGemini && !hasSourceImage) {
                return jsonResponse(
                  {
                    error:
                      info.isRateLimit || info.isAuthError
                        ? 'Gemini görsel modelleri yalnızca ücretli/Pro API anahtarında çalışır. Otomatik (FLUX.1 Schnell → Pollinations) motorunu seçebilirsin.'
                        : `Görsel üretilemedi: ${text.slice(0, 180)}`,
                  },
                  info.status === 429 || info.status === 403 ? info.status : 502
                );
              }
            } else {
              const data = (await gRes.json()) as {
                output_image?: {data?: string; mime_type?: string};
              };
              if (!data.output_image?.data) {
                geminiFailReason = 'Gemini boş çıktı';
              } else {
                const mimeType = data.output_image.mime_type || 'image/png';
                return binaryImageResponse(
                  base64ToBytes(data.output_image.data),
                  mimeType,
                  {
                    model: safeGeminiModel,
                    modelLabel:
                      safeGeminiModel === 'gemini-nano-banana-3'
                        ? 'Nano Banana 3 · Gemini'
                        : 'Flash Lite · Gemini',
                    aspectRatio: safeRatio,
                  }
                );
              }
            }
          } catch {
            geminiFailReason = 'Gemini Görsel hatası';
          }
        } else if (wantsGemini && !hasSourceImage) {
          return jsonResponse(
            {
              error:
                'Gemini Görsel modeli için ücretli/Pro GEMINI_API_KEY tanımlı değil. Otomatik (FLUX.1 Schnell → Pollinations) seçeneğini kullanabilirsin.',
            },
            400
          );
        } else {
          geminiFailReason = 'Gemini anahtarı yok';
        }

        // Reference image fallback to Cloudflare Workers AI @cf/runwayml/stable-diffusion-v1-5-img2img
        if (hasSourceImage) {
          const imgBytes = Array.from(base64ToBytes(body.sourceImage!.data));
          const img2imgPayload = {
            prompt: finalPrompt,
            image: imgBytes,
            strength: 0.65,
            num_steps: 20,
          };

          if (env.AI && typeof env.AI.run === 'function') {
            try {
              const output = await env.AI.run(
                '@cf/runwayml/stable-diffusion-v1-5-img2img',
                img2imgPayload
              );
              if (output instanceof ReadableStream || output instanceof ArrayBuffer || output instanceof Uint8Array) {
                return binaryImageResponse(output as BodyInit, 'image/png', {
                  model: 'stable-diffusion-v1-5-img2img',
                  modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                  aspectRatio: safeRatio,
                  switchedFrom: geminiFailReason,
                });
              }
              if (output && typeof output === 'object' && typeof (output as {image?: string}).image === 'string') {
                return binaryImageResponse(
                  base64ToBytes((output as {image: string}).image),
                  'image/jpeg',
                  {
                    model: 'stable-diffusion-v1-5-img2img',
                    modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                    aspectRatio: safeRatio,
                    switchedFrom: geminiFailReason,
                  }
                );
              }
              throw new Error('Workers AI img2img boş yanıt döndürdü');
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              const isAccessDenied = msg.includes('403') || msg.toLowerCase().includes('not allowed');
              return jsonResponse(
                {
                  error: isAccessDenied
                    ? 'Referans görsel düzenleme için ücretli/Pro GEMINI_API_KEY veya bu model için yetkili Cloudflare Workers AI hesabı gerekiyor. Sıfırdan görsel üretmek için kaynak görseli kaldırabilirsin.'
                    : `Referans görsel düzenleme başarısız (${geminiFailReason ? `${geminiFailReason} → ` : ''}Workers AI): ${msg.slice(0, 140)}`,
                },
                isAccessDenied ? 403 : 502
              );
            }
          }

          if (env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()) {
            try {
              const cfRes = await fetch(
                `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID.trim()}/ai/run/@cf/runwayml/stable-diffusion-v1-5-img2img`,
                {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN.trim()}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify(img2imgPayload),
                }
              );
              if (!cfRes.ok) {
                const t = await cfRes.text().catch(() => '');
                throw new Error(`Workers AI HTTP ${cfRes.status}: ${t.slice(0, 120)}`);
              }
              const ct = cfRes.headers.get('content-type') || '';
              if (ct.includes('application/json')) {
                const j = (await cfRes.json()) as {result?: {image?: string}; image?: string};
                const b64 = j.result?.image || j.image;
                if (!b64) throw new Error('Workers AI boş görsel döndürdü');
                return binaryImageResponse(base64ToBytes(b64), 'image/jpeg', {
                  model: 'stable-diffusion-v1-5-img2img',
                  modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                  aspectRatio: safeRatio,
                  switchedFrom: geminiFailReason,
                });
              }
              if (!cfRes.body) throw new Error('Workers AI boş akış');
              return binaryImageResponse(
                cfRes.body,
                ct.startsWith('image/') ? ct.split(';')[0] : 'image/png',
                {
                  model: 'stable-diffusion-v1-5-img2img',
                  modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                  aspectRatio: safeRatio,
                  switchedFrom: geminiFailReason,
                }
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              const isAccessDenied = msg.includes('403') || msg.toLowerCase().includes('not allowed');
              return jsonResponse(
                {
                  error: isAccessDenied
                    ? 'Referans görsel düzenleme için ücretli/Pro GEMINI_API_KEY veya bu model için yetkili Cloudflare Workers AI hesabı gerekiyor. Sıfırdan görsel üretmek için kaynak görseli kaldırabilirsin.'
                    : `Referans görsel düzenleme başarısız (${geminiFailReason ? `${geminiFailReason} → ` : ''}Workers AI): ${msg.slice(0, 140)}`,
                },
                isAccessDenied ? 403 : 502
              );
            }
          }

          return jsonResponse(
            {
              error:
                'Referans görsel düzenleme ücretsiz Gemini anahtarında kapalıdır; ücretli/Pro GEMINI_API_KEY veya Cloudflare Workers AI (AI binding / API token) gerekiyor.',
            },
            429
          );
        }
      }

      let switchedFrom: string | undefined;
      let lastErrMsg = '';

      // Primary: Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell)
      if (requestedModel !== 'pollinations') {
        if (env.AI && typeof env.AI.run === 'function') {
          try {
            const output = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', {
              prompt: finalPrompt,
              steps: 4,
            });
            if (output instanceof ReadableStream || output instanceof ArrayBuffer || output instanceof Uint8Array) {
              return binaryImageResponse(output as BodyInit, 'image/png', {
                model: 'flux-1-schnell',
                modelLabel: 'FLUX.1 Schnell · Cloudflare',
                aspectRatio: safeRatio,
              });
            }
            if (output && typeof output === 'object') {
              const maybeImg = (output as {image?: string}).image;
              if (typeof maybeImg === 'string' && maybeImg.length > 0) {
                return binaryImageResponse(base64ToBytes(maybeImg), 'image/jpeg', {
                  model: 'flux-1-schnell',
                  modelLabel: 'FLUX.1 Schnell · Cloudflare',
                  aspectRatio: safeRatio,
                });
              }
            }
            throw new Error('Workers AI binding boş yanıt döndürdü');
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedFrom = 'FLUX.1 Schnell';
          }
        } else if (env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()) {
          try {
            const cfRes = await fetch(
              `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID.trim()}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN.trim()}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({prompt: finalPrompt, steps: 4}),
              }
            );
            if (!cfRes.ok) {
              const t = await cfRes.text().catch(() => '');
              throw new Error(`Workers AI HTTP ${cfRes.status}: ${t.slice(0, 120)}`);
            }
            const ct = cfRes.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
              const j = (await cfRes.json()) as {result?: {image?: string}; image?: string};
              const b64 = j.result?.image || j.image;
              if (!b64) throw new Error('Workers AI boş görsel döndürdü');
              return binaryImageResponse(base64ToBytes(b64), 'image/jpeg', {
                model: 'flux-1-schnell',
                modelLabel: 'FLUX.1 Schnell · Cloudflare',
                aspectRatio: safeRatio,
              });
            }
            if (!cfRes.body) throw new Error('Workers AI boş görsel döndürdü');
            return binaryImageResponse(
              cfRes.body,
              ct.startsWith('image/') ? ct.split(';')[0] : 'image/png',
              {
                model: 'flux-1-schnell',
                modelLabel: 'FLUX.1 Schnell · Cloudflare',
                aspectRatio: safeRatio,
              }
            );
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedFrom = 'FLUX.1 Schnell';
          }
        } else if (requestedModel === 'flux-1-schnell') {
          switchedFrom = 'FLUX.1 Schnell (binding/anahtar yok)';
        }
      }

      // Fallback: Pollinations.ai proxied directly as binary stream (zero Base64 RAM overhead)
      try {
        const {width, height} = ratioToDims(safeRatio);
        const seed = Math.floor(Math.random() * 1_000_000_000);
        const pUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
          finalPrompt
        )}?width=${width}&height=${height}&nologo=true&enhance=true&seed=${seed}`;
        const pRes = await fetch(pUrl, {
          method: 'GET',
          headers: {Accept: 'image/*'},
          signal: AbortSignal.timeout(30000),
        });
        if (!pRes.ok || !pRes.body) {
          throw new Error(`Pollinations.ai HTTP ${pRes.status}`);
        }
        const pMime = (pRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
        if (!pMime.startsWith('image/')) {
          throw new Error('Pollinations.ai geçersiz içerik döndürdü');
        }
        return binaryImageResponse(pRes.body, pMime, {
          model: 'pollinations',
          modelLabel: 'Pollinations.ai',
          aspectRatio: safeRatio,
          switchedFrom,
        });
      } catch (err) {
        const pMsg = err instanceof Error ? err.message : String(err);
        return jsonResponse(
          {
            error: `Görsel üretilemedi: ${lastErrMsg ? `${lastErrMsg} · ` : ''}${pMsg}`.slice(0, 220),
          },
          502
        );
      }
    }

    // POST /api/voice/transcribe — Canlı Küre Hızlı Ses (Groq Whisper whisper-large-v3-turbo)
    if (pathname === '/api/voice/transcribe') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      const groqKey = env.GROQ_API_KEY?.trim();
      if (!groqKey) {
        return jsonResponse({error: 'Groq Whisper için GROQ_API_KEY tanımlı değil.'}, 503);
      }

      const rawBytes = await request.arrayBuffer();
      if (rawBytes.byteLength < 64) {
        return jsonResponse({error: 'Ses kaydı çok kısa veya boş.'}, 400);
      }

      const headerMime = (
        request.headers.get('x-audio-mime') ||
        request.headers.get('content-type') ||
        'audio/webm'
      )
        .split(';')[0]
        .trim()
        .toLowerCase();
      const safeMime = headerMime.startsWith('audio/') ? headerMime : 'audio/webm';
      const ext =
        safeMime.includes('mp4') || safeMime.includes('m4a')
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
        form.append('file', new Blob([rawBytes], {type: safeMime}), `speech.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', 'tr');
        form.append('response_format', 'json');

        const gRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: {Authorization: `Bearer ${groqKey}`},
          signal: AbortSignal.timeout(12000),
          body: form,
        });
        if (!gRes.ok) {
          const errText = await gRes.text().catch(() => '');
          return jsonResponse(
            {error: `Groq Whisper hatası (${gRes.status}): ${errText.slice(0, 140)}`},
            502
          );
        }
        const data = (await gRes.json()) as {text?: string};
        return jsonResponse({
          ok: true,
          text: (data.text || '').trim(),
          model: 'whisper-large-v3-turbo',
          provider: 'groq',
        });
      } catch (err) {
        return jsonResponse(
          {
            error: `Ses çözümlenemedi: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`,
          },
          502
        );
      }
    }

    return jsonResponse({error: `API uç noktası bulunamadı: ${method} ${pathname}`}, 404);
  } catch (err) {
    return jsonResponse(
      {error: `Sunucu hatası: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`},
      500
    );
  }
}
