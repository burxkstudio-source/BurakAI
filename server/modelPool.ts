export type ModelProvider = 'gemini' | 'groq' | 'openai';

export interface PoolModelMeta {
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

export interface PoolModelStats {
  requests: number;
  successes: number;
  rateLimits: number;
  errors: number;
  cooldownUntil: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export const DEFAULT_POOL_MODELS: PoolModelMeta[] = [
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

export function isProviderConfigured(provider: ModelProvider): boolean {
  if (provider === 'gemini') return Boolean(process.env.GEMINI_API_KEY?.trim());
  if (provider === 'groq') return Boolean(process.env.GROQ_API_KEY?.trim());
  if (provider === 'openai') return Boolean(process.env.OPENAI_API_KEY?.trim());
  return false;
}

export function getProviderStatuses() {
  return {
    gemini: isProviderConfigured('gemini'),
    groq: isProviderConfigured('groq'),
    openai: isProviderConfigured('openai'),
  };
}

const statsMap = new Map<string, PoolModelStats>();

function ensureStats(modelId: string): PoolModelStats {
  let stats = statsMap.get(modelId);
  if (!stats) {
    stats = {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
    };
    statsMap.set(modelId, stats);
  }
  return stats;
}

for (const model of DEFAULT_POOL_MODELS) {
  ensureStats(model.id);
}

export function getPoolSnapshot() {
  const now = Date.now();
  return DEFAULT_POOL_MODELS.map((model) => {
    const s = ensureStats(model.id);
    const configured = isProviderConfigured(model.provider);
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

export function resetPoolStats() {
  for (const model of DEFAULT_POOL_MODELS) {
    statsMap.set(model.id, {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
    });
  }
}

export function getOrderedCandidates(
  preferredOrder?: string[],
  pinnedModelId?: string | null,
  autoFailover = true,
  options?: {requireVision?: boolean; strictOrder?: boolean}
): PoolModelMeta[] {
  const byId = new Map(DEFAULT_POOL_MODELS.map((m) => [m.id, m]));
  const needVision = Boolean(options?.requireVision);
  const strictOrder = Boolean(options?.strictOrder);

  let ordered: PoolModelMeta[] = [];
  if (pinnedModelId && byId.has(pinnedModelId)) {
    const pinned = byId.get(pinnedModelId)!;
    ordered.push(pinned);
    if (autoFailover) {
      for (const id of preferredOrder ?? DEFAULT_POOL_MODELS.map((m) => m.id)) {
        const m = byId.get(id);
        if (m && m.id !== pinnedModelId && !ordered.some((o) => o.id === m.id)) {
          ordered.push(m);
        }
      }
      for (const m of DEFAULT_POOL_MODELS) {
        if (!ordered.some((o) => o.id === m.id)) {
          ordered.push(m);
        }
      }
    }
  } else {
    if (preferredOrder && Array.isArray(preferredOrder) && preferredOrder.length > 0) {
      for (const id of preferredOrder) {
        const m = byId.get(id);
        if (m && !ordered.some((o) => o.id === m.id)) {
          ordered.push(m);
        }
      }
    }
    // Only append extra models outside preferredOrder when NOT strict (or when vision requires a vision model)
    if (!strictOrder || needVision || ordered.length === 0) {
      for (const m of DEFAULT_POOL_MODELS) {
        if (!ordered.some((o) => o.id === m.id)) {
          ordered.push(m);
        }
      }
    }
    if (!autoFailover) {
      ordered = ordered.slice(0, 1);
    }
  }

  // Only attempt configured providers; fall back to full list if none configured so caller gets clear error
  const configured = ordered.filter((m) => isProviderConfigured(m.provider));
  const pool =
    configured.length > 0
      ? configured
      : DEFAULT_POOL_MODELS.filter((m) => isProviderConfigured(m.provider)).length > 0
        ? DEFAULT_POOL_MODELS.filter((m) => isProviderConfigured(m.provider))
        : ordered;

  // If image attachment is present, prioritize vision-capable models first
  const capabilityFiltered = needVision
    ? [...pool.filter((m) => m.supportsVision), ...pool.filter((m) => !m.supportsVision)]
    : pool;

  const now = Date.now();
  const ready = capabilityFiltered.filter((m) => ensureStats(m.id).cooldownUntil <= now);
  const cooling = capabilityFiltered
    .filter((m) => ensureStats(m.id).cooldownUntil > now)
    .sort((a, b) => ensureStats(a.id).cooldownUntil - ensureStats(b.id).cooldownUntil);

  return [...ready, ...cooling];
}

export function recordAttempt(modelId: string) {
  const s = ensureStats(modelId);
  s.requests += 1;
}

export function recordSuccess(modelId: string, latencyMs: number) {
  const s = ensureStats(modelId);
  s.successes += 1;
  s.cooldownUntil = 0;
  s.lastLatencyMs = latencyMs;
  s.lastError = null;
}

export function classifyError(err: unknown): {
  status: number;
  message: string;
  retryable: boolean;
  isRateLimit: boolean;
  isAuthError: boolean;
  cooldownMs: number;
} {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch = raw.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
  const errObj = err as {status?: number; code?: number};
  const status =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.code === 'number'
        ? errObj.code
        : statusMatch
          ? Number(statusMatch[1])
          : 500;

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
    status === 400 ||
    lower.includes('empty response') ||
    lower.includes('boş yanıt');
  const isOverloaded =
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('overloaded') ||
    lower.includes('unavailable') ||
    lower.includes('timeout') ||
    lower.includes('fetch failed');

  // Fail over across all configured models (Gemini, Groq, OpenAI) before giving up
  const retryable = isRateLimit || isOverloaded || isNotFound || isAuthError || isModelBadRequest;
  const cooldownMs = isRateLimit
    ? 30_000
    : isNotFound || isAuthError
      ? 60_000
      : isOverloaded || isModelBadRequest
        ? 12_000
        : 0;

  return {
    status,
    message: raw,
    retryable,
    isRateLimit,
    isAuthError,
    cooldownMs,
  };
}

export function recordFailure(modelId: string, err: unknown) {
  const s = ensureStats(modelId);
  const info = classifyError(err);
  s.errors += 1;
  if (info.isRateLimit) {
    s.rateLimits += 1;
  }
  if (info.cooldownMs > 0) {
    s.cooldownUntil = Date.now() + info.cooldownMs;
  }
  s.lastError = info.message.slice(0, 220);
  return info;
}
