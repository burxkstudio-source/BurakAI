export interface PoolModelMeta {
  id: string;
  label: string;
  tier: 'Birincil' | 'Yedek' | 'Kota Kalkanı';
  description: string;
  qualityRank: number;
  limitLabel: string;
  supportsSearch: boolean;
  supportsThinking: boolean;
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
    id: 'gemini-helium',
    label: 'Gemini Helium',
    tier: 'Birincil',
    description: 'En dengeli kalite, hızlı yanıt ve yüksek günlük kullanım limiti.',
    qualityRank: 1,
    limitLabel: 'Yüksek Limit',
    supportsSearch: true,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tier: 'Yedek',
    description: 'Güçlü akıl yürütme, kodlama ve karmaşık analizler için akıllı yedek.',
    qualityRank: 2,
    limitLabel: 'Geniş Limit',
    supportsSearch: true,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    tier: 'Kota Kalkanı',
    description: 'Kesintisiz sohbet için ultra hızlı ve en yüksek kota kapasiteli model.',
    qualityRank: 3,
    limitLabel: 'Maksimum Limit',
    supportsSearch: true,
    supportsThinking: true,
    defaultThinkingLevel: 'minimal',
  },
];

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
    const remainingCooldownSec = Math.max(0, Math.ceil((s.cooldownUntil - now) / 1000));
    return {
      ...model,
      stats: {
        ...s,
        status: remainingCooldownSec > 0 ? 'cooldown' : 'ready',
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
  autoFailover = true
): PoolModelMeta[] {
  const byId = new Map(DEFAULT_POOL_MODELS.map((m) => [m.id, m]));

  if (pinnedModelId && byId.has(pinnedModelId)) {
    const pinned = byId.get(pinnedModelId)!;
    if (!autoFailover) {
      return [pinned];
    }
    const rest = (preferredOrder ?? DEFAULT_POOL_MODELS.map((m) => m.id))
      .filter((id) => id !== pinnedModelId && byId.has(id))
      .map((id) => byId.get(id)!);
    for (const m of DEFAULT_POOL_MODELS) {
      if (m.id !== pinnedModelId && !rest.some((r) => r.id === m.id)) {
        rest.push(m);
      }
    }
    return [pinned, ...rest];
  }

  const ordered: PoolModelMeta[] = [];
  if (preferredOrder && Array.isArray(preferredOrder)) {
    for (const id of preferredOrder) {
      const m = byId.get(id);
      if (m && !ordered.some((o) => o.id === m.id)) {
        ordered.push(m);
      }
    }
  }
  for (const m of DEFAULT_POOL_MODELS) {
    if (!ordered.some((o) => o.id === m.id)) {
      ordered.push(m);
    }
  }

  if (!autoFailover) {
    return ordered.slice(0, 1);
  }

  const now = Date.now();
  const ready = ordered.filter((m) => ensureStats(m.id).cooldownUntil <= now);
  const cooling = ordered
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
  const errObj = err as { status?: number; code?: number };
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
    lower.includes('rate limit');
  const isAuthError =
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('api key not valid');
  const isNotFound = status === 404 || lower.includes('not_found');
  const isOverloaded =
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('overloaded') ||
    lower.includes('unavailable') ||
    lower.includes('timeout') ||
    lower.includes('fetch failed');

  const retryable = !isAuthError && (isRateLimit || isOverloaded || isNotFound);
  const cooldownMs = isRateLimit ? 30_000 : isNotFound ? 60_000 : isOverloaded ? 12_000 : 0;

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
