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
  OPENAI_DAILY_MAX_REQUESTS?: string;
  CEREBRAS_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  HF_TOKEN?: string;
}

interface PagesContext {
  request: Request;
  env: PagesEnv;
  params: {path?: string | string[]};
  waitUntil(promise: Promise<unknown>): void;
}

type ModelProvider =
  | 'gemini'
  | 'groq'
  | 'openai'
  | 'cloudflare'
  | 'cerebras'
  | 'openrouter';

type OpenAiCompatProvider =
  | 'groq'
  | 'openai'
  | 'cloudflare'
  | 'cerebras'
  | 'openrouter';

interface DailyCapMap {
  openai?: {used: number; limit: number; dayUtc?: string};
}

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
  email: string | null;
  password_hash: string;
  role: 'admin' | 'user';
  coins: number;
  last_star_at: number | null;
  star_streak: number;
  signup_ip: string | null;
  signup_bonus_granted: number;
  created_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  is_banned: number;
  ban_until: number | null;
  ban_reason: string | null;
}

interface DbStarDrop {
  id: string;
  user_id: string;
  rarity: 'black_hole' | 'neutron' | 'supernova' | 'blue_giant' | 'yellow_dwarf';
  name: string;
  coins: number;
  streak_bonus: number;
  opened_at: number;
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

const STARTING_COINS = 15;
const SIGNUP_BONUS_WINDOW_MS = 24 * 60 * 60 * 1000;
const SIGNUP_BONUS_MAX_PER_IP = 1;
const STAR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const STAR_STREAK_WINDOW_MS = 48 * 60 * 60 * 1000;

const COIN_COSTS = {
  chatFast: 0.5,
  chat: 0.5,
  chatDeep: 2,
  voice: 1,
  builder: 3,
  image: 5,
} as const;

const DEEP_MODEL_IDS = new Set(['gemini-helium', 'gemini-4-hydrogen']);
const DEFAULT_OPENAI_DAILY_MAX_REQUESTS = 100;

function getUtcDayKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function getOpenAiDailyLimit(env: PagesEnv): number {
  const raw = env.OPENAI_DAILY_MAX_REQUESTS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_OPENAI_DAILY_MAX_REQUESTS;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_OPENAI_DAILY_MAX_REQUESTS;
  return Math.min(100_000, parsed);
}

const COSMIC_LOOT_TABLE: Array<{
  rarity: DbStarDrop['rarity'];
  name: string;
  coins: number;
  chance: number;
}> = [
  {rarity: 'black_hole', name: 'Kara Delik', chance: 4, coins: 50},
  {rarity: 'neutron', name: 'Nötron Yıldızı', chance: 11, coins: 25},
  {rarity: 'supernova', name: 'Süpernova', chance: 20, coins: 14},
  {rarity: 'blue_giant', name: 'Mavi Dev', chance: 30, coins: 8},
  {rarity: 'yellow_dwarf', name: 'Sarı Cüce', chance: 35, coins: 4},
];

function roundCoins(value: number): number {
  return Math.max(0, Math.round(value * 10) / 10);
}

function normalizeUserRow(row: DbUser): DbUser {
  return {
    ...row,
    email: row.email ?? null,
    coins: Number.isFinite(Number(row.coins)) ? roundCoins(Number(row.coins)) : STARTING_COINS,
    last_star_at:
      row.last_star_at !== null && row.last_star_at !== undefined && Number(row.last_star_at) > 0
        ? Number(row.last_star_at)
        : null,
    star_streak: Number.isFinite(Number(row.star_streak))
      ? Math.max(0, Math.floor(Number(row.star_streak)))
      : 0,
    signup_ip: row.signup_ip ?? null,
    signup_bonus_granted:
      row.signup_bonus_granted !== null && row.signup_bonus_granted !== undefined
        ? Number(row.signup_bonus_granted)
        : 1,
  };
}

function rollCosmicLootServer() {
  // Unbiased uniform roll in [0, 99] using Web Crypto rejection sampling
  const arr = new Uint32Array(1);
  let value = 0;
  do {
    crypto.getRandomValues(arr);
    value = arr[0];
  } while (value >= 4_294_967_200);
  const roll = value % 100;
  let acc = 0;
  for (const item of COSMIC_LOOT_TABLE) {
    acc += item.chance;
    if (roll < acc) return item;
  }
  return COSMIC_LOOT_TABLE[COSMIC_LOOT_TABLE.length - 1];
}

function computeServerChatCost(params: {
  preferredOrder?: unknown;
  pinnedModelId?: unknown;
  strictOrder?: unknown;
  useWebSearch?: unknown;
  hasImageAttachment?: boolean;
}): number {
  const pinned = typeof params.pinnedModelId === 'string' ? params.pinnedModelId.trim() : '';
  if (pinned) {
    return DEEP_MODEL_IDS.has(pinned) ? COIN_COSTS.chatDeep : COIN_COSTS.chat;
  }
  const order = Array.isArray(params.preferredOrder)
    ? params.preferredOrder.filter((id): id is string => typeof id === 'string')
    : [];

  if (order.length > 0 && DEEP_MODEL_IDS.has(order[0])) {
    return COIN_COSTS.chatDeep;
  }
  return COIN_COSTS.chat;
}

const rateBuckets = new Map<string, number[]>();

function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): {allowed: boolean; retryAfterSec: number} {
  const now = Date.now();
  const cutoff = now - windowMs;
  const fresh = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (fresh.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((fresh[0] + windowMs - now) / 1000));
    rateBuckets.set(key, fresh);
    return {allowed: false, retryAfterSec};
  }
  fresh.push(now);
  rateBuckets.set(key, fresh);
  if (rateBuckets.size > 3000) {
    for (const [k, tsList] of rateBuckets.entries()) {
      const active = tsList.filter((ts) => ts > cutoff);
      if (active.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, active);
    }
  }
  return {allowed: true, retryAfterSec: 0};
}

function isValidIpAddress(ip: string): boolean {
  const clean = ip.trim();
  if (!clean || clean === 'unknown' || clean.length > 45) return false;
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  if (ipv4.test(clean)) return true;
  const ipv6 = /^[0-9a-fA-F:]+$/;
  return clean.includes(':') && ipv6.test(clean);
}

function isAllowedImageMime(mime: string): boolean {
  const clean = mime.trim().toLowerCase().split(';')[0];
  return (
    clean === 'image/jpeg' ||
    clean === 'image/jpg' ||
    clean === 'image/png' ||
    clean === 'image/webp'
  );
}

const DEFAULT_POOL_MODELS: PoolModelMeta[] = [
  {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B IT',
    provider: 'gemini',
    tier: 'Birincil',
    description: 'Yeni ana model — 256K bağlam, görsel anlama ve günde ~14.4K geniş istek limiti.',
    qualityRank: 1,
    limitLabel: 'Birincil · ~14.4K/gün',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    provider: 'gemini',
    tier: 'Birincil',
    description: 'Hızlı birincil eş — Google Arama, görsel analiz ve yüksek günlük kota.',
    qualityRank: 2,
    limitLabel: 'Birincil · Arama',
    supportsSearch: true,
    supportsThinking: true,
    supportsVision: true,
    defaultThinkingLevel: 'minimal',
  },
  {
    id: 'gemma-4-26b-a4b-it',
    label: 'Gemma 4 26B MoE',
    provider: 'gemini',
    tier: 'Birincil',
    description: 'Ultra hızlı MoE (A4B) — düşük gecikme, görsel destek ve ~14.4K/gün kota.',
    qualityRank: 3,
    limitLabel: 'Hızlı MoE · ~14.4K/gün',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'qwen/qwen3.8-27b',
    label: 'Qwen 3.8 27B · Groq',
    provider: 'groq',
    tier: 'Yedek',
    description: 'Güçlü Groq yedeği — kodlama ve günlük sohbet için yüksek hız.',
    qualityRank: 4,
    limitLabel: 'Groq Yedek',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B · Groq',
    provider: 'groq',
    tier: 'Yedek',
    description: 'Büyük Groq alternatifi — akıl yürütme ve kodlama için güçlü yedek.',
    qualityRank: 5,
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
    qualityRank: 6,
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
    qualityRank: 7,
    limitLabel: 'Ultra Hızlı',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    label: 'Llama 3.3 70B · Cloudflare',
    provider: 'cloudflare',
    tier: 'Kota Kalkanı',
    description: 'Workers AI metin yedeği — mevcut Cloudflare hesabıyla 10K Nöron/gün ortak havuz.',
    qualityRank: 8,
    limitLabel: 'Workers AI · 10K/gün',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'qwen-3-32b',
    label: 'Qwen 3 32B · Cerebras',
    provider: 'cerebras',
    tier: 'Yedek',
    description: 'Opsiyonel ultra hızlı çıkarım — CEREBRAS_API_KEY eklendiğinde devreye girer.',
    qualityRank: 9,
    limitLabel: 'Opsiyonel · Hızlı',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'openrouter/free',
    label: 'Free Router · OpenRouter',
    provider: 'openrouter',
    tier: 'Kota Kalkanı',
    description: 'Opsiyonel ücretsiz yönlendirici — OPENROUTER_API_KEY eklendiğinde aktifleşir.',
    qualityRank: 10,
    limitLabel: 'Opsiyonel · Ücretsiz',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: false,
  },
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o Mini · OpenAI',
    provider: 'openai',
    tier: 'Yedek',
    description: 'Günlük güvenlik limitli ücretli yedek — hızlı ve görsel destekli.',
    qualityRank: 11,
    limitLabel: 'Günlük Limitli',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'gpt-4.1-mini',
    label: 'GPT-4.1 Mini · OpenAI',
    provider: 'openai',
    tier: 'Yedek',
    description: 'Günlük güvenlik limitli ücretli yedek — dengeli kod ve görsel analiz.',
    qualityRank: 12,
    limitLabel: 'Günlük Limitli',
    supportsSearch: false,
    supportsThinking: false,
    supportsVision: true,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    provider: 'gemini',
    tier: 'Yedek',
    description: 'Yüksek model — yalnızca Derin Düşünme veya Web Oluşturucu için ayrılır.',
    qualityRank: 13,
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
    description: 'Yüksek akıl yürütme — yalnızca Derin Düşünme veya Web Oluşturucu için ayrılır.',
    qualityRank: 14,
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
    cloudflare: Boolean(
      env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()
    ),
    cerebras: Boolean(env.CEREBRAS_API_KEY?.trim()),
    openrouter: Boolean(env.OPENROUTER_API_KEY?.trim()),
  };
}

function hasAnyConfiguredProvider(p: ReturnType<typeof getProviderStatuses>): boolean {
  return Boolean(p.gemini || p.groq || p.openai || p.cloudflare || p.cerebras || p.openrouter);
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

function getPoolSnapshot(env: PagesEnv, dailyCaps?: DailyCapMap) {
  const now = Date.now();
  const providers = getProviderStatuses(env);
  return DEFAULT_POOL_MODELS.map((model) => {
    const s = ensureStats(model.id);
    const configured = providers[model.provider];
    const remainingCooldownSec = Math.max(0, Math.ceil((s.cooldownUntil - now) / 1000));
    const cap = model.provider === 'openai' ? dailyCaps?.openai : undefined;
    const dailyCapReached = Boolean(cap && cap.used >= cap.limit);
    const status = !configured
      ? 'unconfigured'
      : dailyCapReached
        ? 'daily_cap'
        : remainingCooldownSec > 0
          ? 'cooldown'
          : 'ready';
    return {
      ...model,
      configured,
      dailyUsed: cap?.used,
      dailyLimit: cap?.limit,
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
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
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
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','ip_bans','messages','sessions','star_history','provider_daily_usage')"
      );
      const existingSet = new Set(existing.map((r) => r.name));
      const statements: Array<[string, string]> = [
        [
          'users',
          `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            email TEXT,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            coins REAL NOT NULL DEFAULT ${STARTING_COINS},
            last_star_at INTEGER,
            star_streak INTEGER NOT NULL DEFAULT 0,
            signup_ip TEXT,
            signup_bonus_granted INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            last_login_at INTEGER,
            last_ip TEXT,
            is_banned INTEGER NOT NULL DEFAULT 0,
            ban_until INTEGER,
            ban_reason TEXT
          )`,
        ],
        [
          'star_history',
          `CREATE TABLE IF NOT EXISTS star_history (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            rarity TEXT NOT NULL,
            name TEXT NOT NULL,
            coins REAL NOT NULL,
            streak_bonus REAL NOT NULL DEFAULT 0,
            opened_at INTEGER NOT NULL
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
        [
          'provider_daily_usage',
          `CREATE TABLE IF NOT EXISTS provider_daily_usage (
            provider TEXT NOT NULL,
            day_utc TEXT NOT NULL,
            request_count INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (provider, day_utc)
          )`,
        ],
      ];

      for (const [name, sql] of statements) {
        if (!existingSet.has(name)) {
          await d1Query(env, sql);
        }
      }

      const cols = await d1Query<{name: string}>(env, 'PRAGMA table_info(users)');
      const colNames = new Set(cols.map((c) => c.name));
      const migrations: Array<[string, string]> = [
        ['email', 'ALTER TABLE users ADD COLUMN email TEXT'],
        ['coins', `ALTER TABLE users ADD COLUMN coins REAL NOT NULL DEFAULT ${STARTING_COINS}`],
        ['last_star_at', 'ALTER TABLE users ADD COLUMN last_star_at INTEGER'],
        ['star_streak', 'ALTER TABLE users ADD COLUMN star_streak INTEGER NOT NULL DEFAULT 0'],
        ['signup_ip', 'ALTER TABLE users ADD COLUMN signup_ip TEXT'],
        ['signup_bonus_granted', 'ALTER TABLE users ADD COLUMN signup_bonus_granted INTEGER NOT NULL DEFAULT 1'],
      ];
      for (const [col, alterSql] of migrations) {
        if (!colNames.has(col)) {
          await d1Query(env, alterSql);
        }
      }

      await d1Query(
        env,
        'CREATE INDEX IF NOT EXISTS idx_star_history_user_time ON star_history(user_id, opened_at DESC)'
      );
      await d1Query(
        env,
        'CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users(signup_ip, created_at DESC)'
      );

      schemaReady = true;
    } finally {
      schemaPromise = null;
    }
  })();

  return schemaPromise;
}

async function tryDeductCoins(
  env: PagesEnv,
  userId: string,
  amount: number
): Promise<{ok: true; coins: number} | {ok: false; coins: number}> {
  const cost = roundCoins(amount);
  if (cost <= 0) {
    const rows = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
    return {ok: true, coins: rows[0] ? normalizeUserRow(rows[0]).coins : 0};
  }
  const rows = await d1Query<{coins: number}>(
    env,
    `UPDATE users
     SET coins = ROUND(coins - ?, 1)
     WHERE id = ? AND ROUND(coins, 1) >= ?
     RETURNING coins`,
    [cost, userId, cost]
  );
  if (rows.length > 0) {
    return {ok: true, coins: roundCoins(Number(rows[0].coins))};
  }
  const current = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
  return {ok: false, coins: current[0] ? normalizeUserRow(current[0]).coins : 0};
}

async function refundCoins(env: PagesEnv, userId: string, amount: number): Promise<number> {
  const credit = roundCoins(amount);
  if (credit <= 0) return 0;
  const rows = await d1Query<{coins: number}>(
    env,
    'UPDATE users SET coins = ROUND(coins + ?, 1) WHERE id = ? RETURNING coins',
    [credit, userId]
  );
  return rows[0] ? roundCoins(Number(rows[0].coins)) : 0;
}

const memProviderDailyUsage = new Map<string, number>();

async function getProviderDailyUsageCount(
  env: PagesEnv,
  provider: string,
  now = Date.now()
): Promise<{used: number; dayUtc: string}> {
  const dayUtc = getUtcDayKey(now);
  const key = `${provider}:${dayUtc}`;
  if (getD1Source(env) === 'missing') {
    return {used: memProviderDailyUsage.get(key) ?? 0, dayUtc};
  }
  await ensureSchema(env);
  const rows = await d1Query<{request_count: number}>(
    env,
    'SELECT request_count FROM provider_daily_usage WHERE provider = ? AND day_utc = ? LIMIT 1',
    [provider, dayUtc]
  );
  return {used: Number(rows[0]?.request_count ?? 0), dayUtc};
}

async function tryConsumeProviderDailyQuota(
  env: PagesEnv,
  provider: string,
  limit: number,
  now = Date.now()
): Promise<{allowed: boolean; used: number; limit: number; dayUtc: string}> {
  const safeLimit = Math.max(0, Math.floor(limit));
  const dayUtc = getUtcDayKey(now);
  const key = `${provider}:${dayUtc}`;
  if (safeLimit === 0) {
    const cur = await getProviderDailyUsageCount(env, provider, now);
    return {allowed: false, used: cur.used, limit: safeLimit, dayUtc};
  }
  if (getD1Source(env) === 'missing') {
    const current = memProviderDailyUsage.get(key) ?? 0;
    if (current >= safeLimit) return {allowed: false, used: current, limit: safeLimit, dayUtc};
    const next = current + 1;
    memProviderDailyUsage.set(key, next);
    return {allowed: true, used: next, limit: safeLimit, dayUtc};
  }
  await ensureSchema(env);
  const rows = await d1Query<{request_count: number}>(
    env,
    `INSERT INTO provider_daily_usage (provider, day_utc, request_count, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(provider, day_utc) DO UPDATE SET
       request_count = request_count + 1,
       updated_at = excluded.updated_at
     WHERE provider_daily_usage.request_count < ?
     RETURNING request_count`,
    [provider, dayUtc, now, safeLimit]
  );
  if (rows.length > 0) {
    return {allowed: true, used: Number(rows[0].request_count), limit: safeLimit, dayUtc};
  }
  const cur = await getProviderDailyUsageCount(env, provider, now);
  return {allowed: false, used: cur.used, limit: safeLimit, dayUtc};
}

async function loadDailyCaps(env: PagesEnv): Promise<DailyCapMap> {
  const limit = getOpenAiDailyLimit(env);
  const usage = await getProviderDailyUsageCount(env, 'openai').catch(() => ({
    used: 0,
    dayUtc: getUtcDayKey(),
  }));
  return {openai: {used: usage.used, limit, dayUtc: usage.dayUtc}};
}

async function listStarHistory(env: PagesEnv, userId: string, limit = 20): Promise<DbStarDrop[]> {
  const safeLimit = Math.max(1, Math.min(50, limit));
  const rows = await d1Query<DbStarDrop>(
    env,
    'SELECT * FROM star_history WHERE user_id = ? ORDER BY opened_at DESC LIMIT ?',
    [userId, safeLimit]
  );
  return rows.map((r) => ({
    ...r,
    coins: Number(r.coins),
    streak_bonus: Number(r.streak_bonus),
    opened_at: Number(r.opened_at),
  }));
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

function verifyCsrfOrigin(request: Request): boolean {
  const auth = request.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ') && auth.slice(7).trim().length > 0) {
    return true;
  }
  const cookieHeader = request.headers.get('cookie') || '';
  if (!cookieHeader.includes(`${SESSION_COOKIE_NAME}=`)) return true;

  const secFetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (secFetchSite === 'cross-site') return false;

  const originHeader = (request.headers.get('origin') || '').trim();
  if (!originHeader) {
    return secFetchSite !== 'cross-site';
  }
  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    const rawHost = (request.headers.get('x-forwarded-host') || new URL(request.url).host)
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(rawHost && originHost === rawHost);
  } catch {
    return false;
  }
}

function sanitizePublicUser(user: DbUser) {
  const normalized = normalizeUserRow(user);
  return {
    id: normalized.id,
    username: normalized.username,
    email: normalized.email,
    role: normalized.role,
    coins: normalized.coins,
    lastStarAt: normalized.last_star_at,
    starStreak: normalized.star_streak,
    signupBonusGranted: normalized.signup_bonus_granted === 1,
    createdAt: normalized.created_at,
    lastLoginAt: normalized.last_login_at,
    lastIp: normalized.last_ip,
    isBanned: normalized.is_banned === 1,
    banUntil: normalized.ban_until,
    banReason: normalized.ban_reason,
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
  const user = users[0] ? normalizeUserRow(users[0]) : undefined;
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
  const isRequestTooLarge =
    lower.includes('request too large') ||
    (lower.includes('tokens per minute') && lower.includes('requested'));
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
    cooldownMs: isRequestTooLarge
      ? 4_000
      : isRateLimit
        ? 30_000
        : isNotFound || isAuthError
          ? 60_000
          : 12_000,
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
  provider: OpenAiCompatProvider,
  systemInstruction: string,
  messages: IncomingMessage[],
  includeVision: boolean
) {
  const isGroq = provider === 'groq';
  const safeSystem = isGroq ? systemInstruction.slice(0, 1200) : systemInstruction;
  const maxTurns = isGroq ? 6 : 12;
  const maxTotalChars = isGroq ? 6500 : 32000;
  const maxSingleMsgChars = isGroq ? 4500 : 12000;

  const recent = messages.slice(-maxTurns);
  const picked: Array<Record<string, unknown>> = [];
  let usedChars = safeSystem.length;

  for (let i = recent.length - 1; i >= 0; i--) {
    const msg = recent[i];
    const isLatest = i === recent.length - 1;
    const rawText = msg.content || ' ';
    const budgetLeft = Math.max(0, maxTotalChars - usedChars);

    if (!isLatest && budgetLeft < 200) {
      break;
    }

    const allowedForMsg = isLatest
      ? Math.min(maxSingleMsgChars, Math.max(400, budgetLeft))
      : Math.min(maxSingleMsgChars, budgetLeft);
    const trimmedText =
      rawText.length > allowedForMsg
        ? `${rawText.slice(0, allowedForMsg)}\n...[kısaltıldı]`
        : rawText;

    const attachImages =
      includeVision &&
      msg.role === 'user' &&
      Array.isArray(msg.attachments) &&
      i >= recent.length - 4 &&
      msg.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'));
    if (attachImages) {
      const parts: Array<Record<string, unknown>> = [];
      if (trimmedText.trim()) parts.push({type: 'text', text: trimmedText});
      for (const att of msg.attachments ?? []) {
        if (!att?.data || !att?.mimeType?.startsWith('image/')) continue;
        const mime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        parts.push({type: 'image_url', image_url: {url: `data:${mime};base64,${att.data}`}});
      }
      picked.push({role: 'user', content: parts});
    } else {
      picked.push({role: msg.role === 'assistant' ? 'assistant' : 'user', content: trimmedText});
    }
    usedChars += trimmedText.length;
  }

  return [{role: 'system', content: safeSystem}, ...picked.reverse()];
}

function resolveOpenAiCompatEndpoint(
  env: PagesEnv,
  provider: OpenAiCompatProvider
): {url: string; key: string; extraHeaders?: Record<string, string>} {
  if (provider === 'groq') {
    const key = env.GROQ_API_KEY?.trim() || '';
    if (!key) throw new Error('401 GROQ_API_KEY tanımlı değil.');
    return {url: 'https://api.groq.com/openai/v1/chat/completions', key};
  }
  if (provider === 'cloudflare') {
    const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
    const key = env.CLOUDFLARE_API_TOKEN?.trim() || '';
    if (!accountId || !key) {
      throw new Error('401 CLOUDFLARE_ACCOUNT_ID veya CLOUDFLARE_API_TOKEN tanımlı değil.');
    }
    return {
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
      key,
    };
  }
  if (provider === 'cerebras') {
    const key = env.CEREBRAS_API_KEY?.trim() || '';
    if (!key) throw new Error('401 CEREBRAS_API_KEY tanımlı değil.');
    return {url: 'https://api.cerebras.ai/v1/chat/completions', key};
  }
  if (provider === 'openrouter') {
    const key = env.OPENROUTER_API_KEY?.trim() || '';
    if (!key) throw new Error('401 OPENROUTER_API_KEY tanımlı değil.');
    return {
      url: 'https://openrouter.ai/api/v1/chat/completions',
      key,
      extraHeaders: {
        'HTTP-Referer': 'https://burakai.pages.dev',
        'X-Title': 'burakai-rebuilded',
      },
    };
  }
  const key = env.OPENAI_API_KEY?.trim() || '';
  if (!key) throw new Error('401 OPENAI_API_KEY tanımlı değil.');
  return {url: 'https://api.openai.com/v1/chat/completions', key};
}

async function* streamOpenAiCompat(params: {
  env: PagesEnv;
  provider: OpenAiCompatProvider;
  model: string;
  systemInstruction: string;
  messages: IncomingMessage[];
  includeVision: boolean;
}): AsyncGenerator<string, void, unknown> {
  const {url, key, extraHeaders} = resolveOpenAiCompatEndpoint(params.env, params.provider);

  const timeoutMs =
    params.provider === 'groq' || params.provider === 'cerebras'
      ? 8000
      : params.provider === 'cloudflare' || params.provider === 'openrouter'
        ? 12000
        : 15000;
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
        ...(extraHeaders ?? {}),
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        messages: buildOpenAiMessages(
          params.provider,
          params.systemInstruction,
          params.messages,
          params.includeVision
        ),
        stream: true,
        temperature: 0.7,
        ...(params.provider === 'groq'
          ? {max_tokens: params.model === 'qwen/qwen3.8-27b' ? 900 : 1000}
          : {}),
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
  provider: OpenAiCompatProvider;
  model: string;
  systemInstruction: string;
  userPrompt: string;
}): Promise<string> {
  const {url, key, extraHeaders} = resolveOpenAiCompatEndpoint(params.env, params.provider);

  const timeoutMs =
    params.provider === 'groq' || params.provider === 'cerebras' ? 16000 : 25000;
  const isGroq = params.provider === 'groq';
  const safeSystem = isGroq ? params.systemInstruction.slice(0, 1500) : params.systemInstruction;
  const safePrompt = isGroq ? params.userPrompt.slice(0, 9000) : params.userPrompt;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(extraHeaders ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: params.model,
      messages: [
        {role: 'system', content: safeSystem},
        {role: 'user', content: safePrompt},
      ],
      stream: false,
      temperature: 0.65,
      ...(isGroq ? {max_tokens: params.model === 'qwen/qwen3.8-27b' ? 950 : 1500} : {}),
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
    const dailyCaps = await loadDailyCaps(env);
    return jsonResponse({
      ok: true,
      hasApiKey: hasAnyConfiguredProvider(providers),
      providers,
      dailyCaps,
      storageMode: d1Source === 'missing' ? 'memory' : 'd1',
      d1Source,
      backend: 'cloudflare-pages-function',
      models: getPoolSnapshot(env, dailyCaps),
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

  // Protect cookie-authenticated mutations against CSRF
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (!verifyCsrfOrigin(request)) {
      return jsonResponse({error: 'Geçersiz istek kaynağı (CSRF koruması).'}, 403);
    }
  }

  // From here on, verify D1 is actually configured on Cloudflare Pages
  if (
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/admin/') ||
    pathname === '/api/star-pop' ||
    pathname === '/api/star-pop/status' ||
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
      const rate = checkRateLimit(`register:${ip}`, 8, 15 * 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok fazla kayıt denemesi. Lütfen ${rate.retryAfterSec} saniye sonra tekrar deneyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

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

      const body = await readJsonBody<{username?: unknown; password?: unknown; email?: unknown}>(request);
      const username = normalizeUsername(body.username);
      const email =
        typeof body.email === 'string' && body.email.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
          ? body.email.trim().slice(0, 120).toLowerCase()
          : null;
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
      let bonusGranted = true;
      if (role !== 'admin') {
        if (ip === 'unknown') {
          bonusGranted = false;
        } else {
          const bonusRows = await d1Query<{cnt: number}>(
            env,
            `SELECT COUNT(*) as cnt FROM users
             WHERE (signup_ip = ? OR (signup_ip IS NULL AND last_ip = ?))
               AND signup_bonus_granted = 1
               AND created_at >= ?`,
            [ip, ip, now - SIGNUP_BONUS_WINDOW_MS]
          );
          bonusGranted = Number(bonusRows[0]?.cnt ?? 0) < SIGNUP_BONUS_MAX_PER_IP;
        }
      }

      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(body.password as string);

      const newUser: DbUser = {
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

      await d1Query(
        env,
        `INSERT INTO users (
          id, username, email, password_hash, role, coins, last_star_at, star_streak,
          signup_ip, signup_bonus_granted, created_at, last_login_at, last_ip, is_banned, ban_until, ban_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newUser.id,
          newUser.username,
          newUser.email,
          newUser.password_hash,
          newUser.role,
          newUser.coins,
          newUser.last_star_at,
          newUser.star_streak,
          newUser.signup_ip,
          newUser.signup_bonus_granted,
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
        {
          ok: true,
          token,
          user: sanitizePublicUser(newUser),
          signupBonusGranted: bonusGranted,
          storageMode: 'd1',
          d1Source,
        },
        201,
        {'Set-Cookie': buildSessionCookieHeader(token, request)}
      );
    }

    // POST /api/auth/login
    if (pathname === '/api/auth/login') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const ip = extractClientIp(request);
      const rate = checkRateLimit(`login:${ip}`, 20, 10 * 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok fazla giriş denemesi. Lütfen ${rate.retryAfterSec} saniye sonra tekrar deneyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }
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

    // GET /api/star-pop/status
    if (pathname === '/api/star-pop/status') {
      if (method !== 'GET') return methodNotAllowed(pathname, 'GET, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      const history = await listStarHistory(env, auth.user.id, 20);
      const serverNow = Date.now();
      const nextAvailableAt =
        auth.user.last_star_at !== null ? auth.user.last_star_at + STAR_COOLDOWN_MS : 0;

      return jsonResponse({
        ok: true,
        coins: auth.user.coins,
        lastStarAt: auth.user.last_star_at ?? 0,
        starStreak: auth.user.star_streak,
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
    }

    // POST /api/star-pop
    if (pathname === '/api/star-pop') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      const rate = checkRateLimit(`star:${auth.user.id}`, 10, 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok hızlı istek gönderildi. ${rate.retryAfterSec} saniye bekleyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

      const now = Date.now();
      const eligibleBefore = now - STAR_COOLDOWN_MS;
      if (auth.user.last_star_at !== null && auth.user.last_star_at > eligibleBefore) {
        return jsonResponse(
          {
            error: 'Bugünkü yıldız hakkını zaten kullandın. 24 saat dolunca tekrar dene.',
            code: 'STAR_COOLDOWN',
            coins: auth.user.coins,
            lastStarAt: auth.user.last_star_at,
            remainingMs: Math.max(0, auth.user.last_star_at + STAR_COOLDOWN_MS - now),
            serverNow: now,
          },
          429
        );
      }

      const loot = rollCosmicLootServer();
      const continuedStreak =
        auth.user.last_star_at !== null && now - auth.user.last_star_at <= STAR_STREAK_WINDOW_MS
          ? auth.user.star_streak + 1
          : 1;
      const streakBonus = Math.min(5, Math.floor(continuedStreak / 3));
      const totalAward = roundCoins(loot.coins + streakBonus);

      const updated = await d1Query<{coins: number; last_star_at: number; star_streak: number}>(
        env,
        `UPDATE users
         SET coins = ROUND(coins + ?, 1),
             last_star_at = ?,
             star_streak = ?
         WHERE id = ? AND (last_star_at IS NULL OR last_star_at <= ?)
         RETURNING coins, last_star_at, star_streak`,
        [totalAward, now, continuedStreak, auth.user.id, eligibleBefore]
      );

      if (updated.length === 0) {
        const freshRows = await d1Query<DbUser>(env, 'SELECT * FROM users WHERE id = ? LIMIT 1', [
          auth.user.id,
        ]);
        const fresh = freshRows[0] ? normalizeUserRow(freshRows[0]) : auth.user;
        const last = fresh.last_star_at ?? now;
        return jsonResponse(
          {
            error: 'Bugünkü yıldız hakkını zaten kullandın. 24 saat dolunca tekrar dene.',
            code: 'STAR_COOLDOWN',
            coins: fresh.coins,
            lastStarAt: fresh.last_star_at ?? 0,
            remainingMs: Math.max(0, last + STAR_COOLDOWN_MS - now),
            serverNow: now,
          },
          429
        );
      }

      const dropId = crypto.randomUUID();
      await d1Query(
        env,
        `INSERT INTO star_history (id, user_id, rarity, name, coins, streak_bonus, opened_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [dropId, auth.user.id, loot.rarity, loot.name, loot.coins, streakBonus, now]
      );
      const history = await listStarHistory(env, auth.user.id, 20);
      return jsonResponse({
        ok: true,
        coins: roundCoins(Number(updated[0].coins)),
        lastStarAt: Number(updated[0].last_star_at),
        starStreak: Number(updated[0].star_streak),
        streakBonus,
        totalCoinsAwarded: totalAward,
        serverNow: now,
        drop: {
          id: dropId,
          rarity: loot.rarity,
          name: loot.name,
          coins: loot.coins,
          streakBonus,
          openedAt: now,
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
        if (!isValidIpAddress(cleanIp)) {
          return jsonResponse({error: 'Geçersiz IP adresi formatı.'}, 400);
        }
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
      const dailyCaps = await loadDailyCaps(env);
      return jsonResponse({ok: true, providers, dailyCaps, models: getPoolSnapshot(env, dailyCaps)});
    }

    // POST /api/chat/stream & /api/chat
    if (pathname === '/api/chat/stream' || pathname === '/api/chat') {
      if (method !== 'POST') return methodNotAllowed(pathname, 'POST, OPTIONS', method);
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse({error: auth.error, banned: Boolean(auth.ban), ban: auth.ban}, auth.status);
      }
      if (!hasAnyConfiguredProvider(providers)) {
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

      const rate = checkRateLimit(`chat:${auth.user.id}`, 30, 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok sık mesaj gönderildi. Lütfen ${rate.retryAfterSec} saniye bekleyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

      const safeMessages: IncomingMessage[] = messages.slice(-30).map((m) => ({
        role: m?.role === 'assistant' ? 'assistant' : 'user',
        content: typeof m?.content === 'string' ? m.content.slice(0, 12_000) : '',
        attachments: Array.isArray(m?.attachments)
          ? m.attachments
              .slice(0, 4)
              .filter((a) => a && typeof a.data === 'string' && typeof a.mimeType === 'string')
          : undefined,
      }));
      const safeSystemInstruction =
        typeof body.systemInstruction === 'string' ? body.systemInstruction.slice(0, 2000) : undefined;

      const lastUserMsg = safeMessages[safeMessages.length - 1];
      const useWebSearch = Boolean(body.useWebSearch);
      const useUrlContext = extractUrls(lastUserMsg?.content || '').length > 0;
      const hasImageAttachment = safeMessages.some(
        (m) =>
          m.role === 'user' &&
          Array.isArray(m.attachments) &&
          m.attachments.some((a) => a?.data && a?.mimeType?.startsWith('image/'))
      );

      // Server-side atomic balance check & deduction BEFORE calling any AI API
      const chatCost = computeServerChatCost({
        preferredOrder: body.preferredOrder,
        pinnedModelId: body.pinnedModelId,
        strictOrder: body.strictOrder,
        useWebSearch,
        hasImageAttachment,
      });
      const deduction = await tryDeductCoins(env, auth.user.id, chatCost);
      if (!deduction.ok) {
        return jsonResponse(
          {
            error: `Yetersiz kredi! Bu işlem için ${chatCost} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin). Günlük Yıldız Patlat ile kredi kazanabilirsin.`,
            code: 'INSUFFICIENT_COINS',
            coins: deduction.coins,
            required: chatCost,
          },
          403
        );
      }
      let remainingCoins = deduction.coins;
      let refunded = false;
      const safeRefundOnce = async () => {
        if (refunded) return;
        refunded = true;
        remainingCoins = await refundCoins(env, auth.user.id, chatCost).catch(() => remainingCoins);
      };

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
      const effectiveSystem = safeSystemInstruction?.trim()
        ? `${DEFAULT_SYSTEM_INSTRUCTION}\n\nEk Kullanıcı Talimatı:\n${safeSystemInstruction.trim()}`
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
            if (candidate.provider === 'openai') {
              const cap = await tryConsumeProviderDailyQuota(
                env,
                'openai',
                getOpenAiDailyLimit(env)
              ).catch(() => ({
                allowed: false,
                used: getOpenAiDailyLimit(env),
                limit: getOpenAiDailyLimit(env),
                dayUtc: getUtcDayKey(),
              }));
              if (!cap.allowed) {
                lastError = new Error(
                  `OpenAI günlük istek limiti doldu (${cap.used}/${cap.limit}).`
                );
                if (i < candidates.length - 1) {
                  switchedFrom.push(candidate.label);
                  await sendEvent('model_switch', {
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
              urlContextEnabled:
                useUrlContext && candidate.provider === 'gemini' && candidate.supportsSearch,
              coins: remainingCoins,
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
                  messages: safeMessages,
                  useWebSearch: useWebSearch && candidate.supportsSearch,
                  useUrlContext: useUrlContext && candidate.supportsSearch,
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
                  messages: safeMessages,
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
                pool: getPoolSnapshot(env, await loadDailyCaps(env)),
                coins: remainingCoins,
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
                  pool: getPoolSnapshot(env, await loadDailyCaps(env)),
                  coins: remainingCoins,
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
            await safeRefundOnce();
            await sendEvent('error', {
              message: formatFriendlyError(lastError),
              pool: getPoolSnapshot(env, await loadDailyCaps(env)),
              coins: remainingCoins,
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
          'X-Burak-Remaining-Coins': String(remainingCoins),
          'Access-Control-Expose-Headers': 'X-Burak-Remaining-Coins',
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
      if (!hasAnyConfiguredProvider(providers)) {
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

      const rate = checkRateLimit(`builder:${auth.user.id}`, 10, 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok sık web sitesi üretimi isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

      const deduction = await tryDeductCoins(env, auth.user.id, COIN_COSTS.builder);
      if (!deduction.ok) {
        return jsonResponse(
          {
            error: `Yetersiz kredi! Web Oluşturucu için ${COIN_COSTS.builder} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin).`,
            code: 'INSUFFICIENT_COINS',
            coins: deduction.coins,
            required: COIN_COSTS.builder,
          },
          403
        );
      }
      const safePrompt = body.prompt.trim().slice(0, 4000);

      const builderSystem = `Sen dünya standartlarında bir kıdemli frontend tasarımcısı ve yazılım mühendisisin.
Görevin, kullanıcının isteğine göre TEK DOSYALIK, eksiksiz, responsive, çarpıcı ve hatasız bir HTML5 web sayfası üretmek.
Kurallar:
- Yalnızca ham HTML kodu döndür. Markdown kod çiti (\`\`\`html veya \`\`\`) veya açıklama metni KESİNLİKLE yazma.
- <!doctype html> ile başla ve </html> ile bitir.
- <script src="https://cdn.tailwindcss.com"></script> ve uygun Google Fonts kullan.
- Tüm metinleri kullanıcı hangi dilde istediyse o dilde (varsayılan Türkçe) yaz.`;

      const userInput = body.currentHtml?.trim()
        ? `Mevcut HTML kodunu şu kullanıcı talimatına göre geliştir ve eksiksiz güncel HTML'i döndür:\n\nTalimat: ${safePrompt}\n\nMevcut HTML:\n${body.currentHtml.slice(0, 32000)}`
        : `Şu web sitesini sıfırdan tasarla ve kodla:\n\n${safePrompt}`;

      const candidates = getOrderedCandidates(env, body.preferredOrder, null, true);
      let lastError: unknown = null;

      for (const candidate of candidates) {
        if (candidate.provider === 'openai') {
          const cap = await tryConsumeProviderDailyQuota(
            env,
            'openai',
            getOpenAiDailyLimit(env)
          ).catch(() => ({
            allowed: false,
            used: getOpenAiDailyLimit(env),
            limit: getOpenAiDailyLimit(env),
            dayUtc: getUtcDayKey(),
          }));
          if (!cap.allowed) {
            lastError = new Error(
              `OpenAI günlük istek limiti doldu (${cap.used}/${cap.limit}).`
            );
            continue;
          }
        }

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
              defaultThinkingLevel: candidate.defaultThinkingLevel,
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
            coins: deduction.coins,
            pool: getPoolSnapshot(env, await loadDailyCaps(env)),
          });
        } catch (err) {
          lastError = err;
          const info = classifyError(err);
          ensureStats(candidate.id).errors += 1;
          if (!info.retryable) break;
        }
      }

      const refundedCoins = await refundCoins(env, auth.user.id, COIN_COSTS.builder).catch(
        () => deduction.coins
      );
      return jsonResponse(
        {
          error: formatFriendlyError(lastError),
          coins: refundedCoins,
          pool: getPoolSnapshot(env, await loadDailyCaps(env)),
        },
        502
      );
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

      const rate = checkRateLimit(`image:${auth.user.id}`, 8, 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok sık görsel üretimi isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

      const cleanBase64 = (raw: string): string => {
        const idx = raw.indexOf('base64,');
        return (idx >= 0 ? raw.slice(idx + 7) : raw).replace(/\s+/g, '');
      };

      const hasSourceImage = Boolean(body.sourceImage?.data && body.sourceImage?.mimeType);
      if (hasSourceImage) {
        if (!isAllowedImageMime(body.sourceImage!.mimeType)) {
          return jsonResponse(
            {error: 'Desteklenmeyen kaynak görsel türü (JPEG, PNG veya WEBP olmalı).'},
            400
          );
        }
        if (cleanBase64(body.sourceImage!.data).length > 5_600_000) {
          return jsonResponse({error: 'Kaynak görsel boyutu çok büyük (maks. 4 MB).'}, 400);
        }
      }

      // Atomic balance check & deduction BEFORE calling any image generation provider
      const deduction = await tryDeductCoins(env, auth.user.id, COIN_COSTS.image);
      if (!deduction.ok) {
        return jsonResponse(
          {
            error: `Yetersiz kredi! Görsel üretimi için ${COIN_COSTS.image} Coin gerekiyor (mevcut: ${deduction.coins.toFixed(1)} Coin).`,
            code: 'INSUFFICIENT_COINS',
            coins: deduction.coins,
            required: COIN_COSTS.image,
          },
          403
        );
      }
      const refundAndJson = async (error: string, status: number): Promise<Response> => {
        const refundedCoins = await refundCoins(env, auth.user.id, COIN_COSTS.image).catch(
          () => deduction.coins
        );
        return jsonResponse({error, coins: refundedCoins}, status);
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
          'X-Burak-Remaining-Coins': String(deduction.coins),
          'Access-Control-Expose-Headers':
            'X-Burak-Image-Model, X-Burak-Image-Model-Label, X-Burak-Aspect-Ratio, X-Burak-Switched-From, X-Burak-Remaining-Coins',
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
      const safePrompt = body.prompt.trim().slice(0, 2000);
      const safeStyle = body.stylePreset?.trim().slice(0, 400);
      const finalPrompt = safeStyle
        ? `${safePrompt}. Style: ${safeStyle}. High quality, crisp details, professional composition.`
        : safePrompt;

      const switchedHistory: string[] = [];
      let lastErrMsg = '';

      // Optional reference-image editing attempts (fail silently into the 4-tier chain below)
      if (hasSourceImage) {
        const key = env.GEMINI_API_KEY?.trim();
        if (key) {
          try {
            const gRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': key,
                'User-Agent': 'aistudio-build',
              },
              body: JSON.stringify({
                model: 'gemini-3.1-flash-lite-image',
                input: [
                  {
                    type: 'image',
                    data: cleanBase64(body.sourceImage!.data),
                    mime_type:
                      body.sourceImage!.mimeType === 'image/jpg'
                        ? 'image/jpeg'
                        : body.sourceImage!.mimeType,
                  },
                  {type: 'text', text: finalPrompt},
                ],
                response_format: {type: 'image', aspect_ratio: safeRatio},
                store: false,
              }),
            });
            if (gRes.ok) {
              const data = (await gRes.json()) as {
                output_image?: {data?: string; mime_type?: string};
              };
              if (data.output_image?.data) {
                return binaryImageResponse(
                  base64ToBytes(data.output_image.data),
                  data.output_image.mime_type || 'image/png',
                  {
                    model: 'gemini-3.1-flash-lite-image',
                    modelLabel: 'Flash Lite · Gemini',
                    aspectRatio: safeRatio,
                  }
                );
              }
            }
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedHistory.push('Gemini Görsel');
            console.warn('[Image] Gemini img2img başarısız, CF img2img deneniyor:', err);
          }
        }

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
            if (
              output instanceof ReadableStream ||
              output instanceof ArrayBuffer ||
              output instanceof Uint8Array
            ) {
              return binaryImageResponse(output as BodyInit, 'image/png', {
                model: 'stable-diffusion-v1-5-img2img',
                modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                aspectRatio: safeRatio,
                switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
              });
            }
            if (
              output &&
              typeof output === 'object' &&
              typeof (output as {image?: string}).image === 'string'
            ) {
              return binaryImageResponse(
                base64ToBytes((output as {image: string}).image),
                'image/jpeg',
                {
                  model: 'stable-diffusion-v1-5-img2img',
                  modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                  aspectRatio: safeRatio,
                  switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
                }
              );
            }
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedHistory.push('CF Img2Img');
            console.warn('[Image] CF img2img başarısız, otomatik zincire geçiliyor:', err);
          }
        } else if (env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()) {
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
            if (cfRes.ok) {
              const ct = cfRes.headers.get('content-type') || '';
              if (ct.includes('application/json')) {
                const j = (await cfRes.json()) as {result?: {image?: string}; image?: string};
                const b64 = j.result?.image || j.image;
                if (b64) {
                  return binaryImageResponse(base64ToBytes(b64), 'image/jpeg', {
                    model: 'stable-diffusion-v1-5-img2img',
                    modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                    aspectRatio: safeRatio,
                    switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
                  });
                }
              } else if (cfRes.body) {
                return binaryImageResponse(
                  cfRes.body,
                  ct.startsWith('image/') ? ct.split(';')[0] : 'image/png',
                  {
                    model: 'stable-diffusion-v1-5-img2img',
                    modelLabel: 'SD v1.5 Img2Img · Cloudflare',
                    aspectRatio: safeRatio,
                    switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
                  }
                );
              }
            }
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedHistory.push('CF Img2Img');
            console.warn('[Image] CF img2img REST başarısız, otomatik zincire geçiliyor:', err);
          }
        }
      }

      // Suppress unused helper warning cleanly
      void ratioToDims;

      // Tier 1: NVIDIA NIM API (flux-3-image-klein -> flux.1-dev)
      const nvidiaKey = env.NVIDIA_API_KEY?.trim();
      if (nvidiaKey) {
        const nvidiaModels: Array<{id: string; label: string}> = [
          {id: 'black-forest-labs/flux-3-image-klein', label: 'FLUX 3 Image Klein · NVIDIA'},
          {id: 'black-forest-labs/flux.1-dev', label: 'FLUX.1 Dev · NVIDIA'},
        ];
        for (let i = 0; i < nvidiaModels.length; i++) {
          const nm = nvidiaModels[i];
          const isLast = i === nvidiaModels.length - 1;
          try {
            const nRes = await fetch(`https://ai.api.nvidia.com/v1/genai/${nm.id}`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${nvidiaKey}`,
                Accept: 'application/json',
                'Content-Type': 'application/json',
              },
              signal: AbortSignal.timeout(30000),
              body: JSON.stringify({
                prompt: finalPrompt,
                width: 1024,
                height: 1024,
                steps: 25,
                seed: 0,
              }),
            });
            if (
              nRes.status === 404 ||
              nRes.status === 402 ||
              nRes.status === 403 ||
              nRes.status === 429
            ) {
              switchedHistory.push(nm.label);
              const skipRemaining =
                nRes.status === 402 || nRes.status === 403 || nRes.status === 429 || isLast;
              if (skipRemaining) {
                console.info(
                  'NVIDIA NIM ücretsiz endpoint şu an aktif değil, Cloudflare motoruna geçiliyor'
                );
                break;
              }
              continue;
            }
            if (!nRes.ok) {
              const t = await nRes.text().catch(() => '');
              throw new Error(`NVIDIA NIM (${nm.id}) HTTP ${nRes.status}: ${t.slice(0, 120)}`);
            }
            const ct = (nRes.headers.get('content-type') || '').toLowerCase();
            if (ct.startsWith('image/') && nRes.body) {
              return binaryImageResponse(nRes.body, ct.split(';')[0], {
                model: nm.id,
                modelLabel: nm.label,
                aspectRatio: safeRatio,
                switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
              });
            }
            const data = (await nRes.json()) as {
              artifacts?: Array<{base64?: string}>;
              image?: string;
              result?: {image?: string};
            };
            const b64 = data.artifacts?.[0]?.base64 || data.image || data.result?.image;
            if (!b64) throw new Error(`NVIDIA NIM (${nm.id}) boş görsel verisi döndürdü`);
            return binaryImageResponse(base64ToBytes(b64), 'image/jpeg', {
              model: nm.id,
              modelLabel: nm.label,
              aspectRatio: safeRatio,
              switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
            });
          } catch (err) {
            lastErrMsg = err instanceof Error ? err.message : String(err);
            switchedHistory.push(nm.label);
            console.warn(`[Image] ${nm.label} başarısız, sonraki motora geçiliyor:`, err);
          }
        }
      } else {
        console.info('NVIDIA NIM ücretsiz endpoint şu an aktif değil, Cloudflare motoruna geçiliyor');
      }

      // Tier 2: Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell, steps: 4)
      if (env.AI && typeof env.AI.run === 'function') {
        try {
          const output = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', {
            prompt: finalPrompt,
            steps: 4,
          });
          if (
            output instanceof ReadableStream ||
            output instanceof ArrayBuffer ||
            output instanceof Uint8Array
          ) {
            return binaryImageResponse(output as BodyInit, 'image/png', {
              model: 'flux-1-schnell',
              modelLabel: 'FLUX.1 Schnell · Cloudflare',
              aspectRatio: safeRatio,
              switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
            });
          }
          if (output && typeof output === 'object') {
            const maybeImg = (output as {image?: string}).image;
            if (typeof maybeImg === 'string' && maybeImg.length > 0) {
              return binaryImageResponse(base64ToBytes(maybeImg), 'image/jpeg', {
                model: 'flux-1-schnell',
                modelLabel: 'FLUX.1 Schnell · Cloudflare',
                aspectRatio: safeRatio,
                switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
              });
            }
          }
          throw new Error('Workers AI binding boş yanıt döndürdü');
        } catch (err) {
          lastErrMsg = err instanceof Error ? err.message : String(err);
          switchedHistory.push('FLUX.1 Schnell · Cloudflare');
          console.warn('[Image] Cloudflare Workers AI binding başarısız, Hugging Face motoruna geçiliyor:', err);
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
              signal: AbortSignal.timeout(30000),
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
              switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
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
              switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
            }
          );
        } catch (err) {
          lastErrMsg = err instanceof Error ? err.message : String(err);
          switchedHistory.push('FLUX.1 Schnell · Cloudflare');
          console.warn('[Image] Cloudflare Workers AI REST başarısız, Hugging Face motoruna geçiliyor:', err);
        }
      } else {
        console.warn('[Image] Cloudflare Workers AI anahtarı eksik, Hugging Face motoruna geçiliyor.');
      }

      // Tier 3: Hugging Face Inference API (black-forest-labs/FLUX.1-schnell)
      const hfToken = env.HF_TOKEN?.trim();
      if (hfToken) {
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
              signal: AbortSignal.timeout(30000),
              body: JSON.stringify({inputs: finalPrompt}),
            }
          );
          if (!hfRes.ok || !hfRes.body) {
            const t = await hfRes.text().catch(() => '');
            throw new Error(`Hugging Face HTTP ${hfRes.status}: ${t.slice(0, 120)}`);
          }
          const hfMime = (hfRes.headers.get('content-type') || 'image/jpeg')
            .split(';')[0]
            .toLowerCase();
          if (!hfMime.startsWith('image/')) {
            throw new Error(`Hugging Face geçersiz içerik döndürdü (${hfMime})`);
          }
          return binaryImageResponse(hfRes.body, hfMime, {
            model: 'hf-flux-1-schnell',
            modelLabel: 'FLUX.1 Schnell · Hugging Face',
            aspectRatio: safeRatio,
            switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
          });
        } catch (err) {
          lastErrMsg = err instanceof Error ? err.message : String(err);
          switchedHistory.push('FLUX.1 Schnell · Hugging Face');
          console.warn('[Image] Hugging Face başarısız, Pollinations.ai motoruna geçiliyor:', err);
        }
      } else {
        console.warn('[Image] HF_TOKEN tanımlı değil, Pollinations.ai motoruna geçiliyor.');
      }

      // Tier 4: Pollinations.ai (no account, no API key — binary stream)
      try {
        const seed = Math.floor(Math.random() * 1_000_000);
        const pUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
          finalPrompt
        )}?width=768&height=768&nologo=true&seed=${seed}`;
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
          switchedFrom: switchedHistory.length ? switchedHistory.join(' → ') : undefined,
        });
      } catch (err) {
        const pMsg = err instanceof Error ? err.message : String(err);
        return refundAndJson(
          `Görsel üretilemedi: ${lastErrMsg ? `${lastErrMsg} · ` : ''}${pMsg}`.slice(0, 220),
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
      const rate = checkRateLimit(`voice:${auth.user.id}`, 20, 60_000);
      if (!rate.allowed) {
        return jsonResponse(
          {error: `Çok sık ses çözümleme isteği. Lütfen ${rate.retryAfterSec} saniye bekleyin.`},
          429,
          {'Retry-After': String(rate.retryAfterSec)}
        );
      }

      const groqKey = env.GROQ_API_KEY?.trim();
      if (!groqKey) {
        return jsonResponse({error: 'Groq Whisper için GROQ_API_KEY tanımlı değil.'}, 503);
      }

      const rawBytes = await request.arrayBuffer();
      if (rawBytes.byteLength < 64) {
        return jsonResponse({error: 'Ses kaydı çok kısa veya boş.'}, 400);
      }
      if (rawBytes.byteLength > 10 * 1024 * 1024) {
        return jsonResponse({error: 'Ses kaydı çok büyük (maks. 10 MB).'}, 413);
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
