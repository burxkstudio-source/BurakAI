import crypto from 'crypto';

export const STARTING_COINS = 15;
export const SIGNUP_BONUS_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
export const SIGNUP_BONUS_MAX_PER_IP = 1;

export const STAR_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const STAR_STREAK_WINDOW_MS = 48 * 60 * 60 * 1000; // 48 hours

export const COIN_COSTS = {
  chatFast: 0.5,
  chat: 0.5,
  chatDeep: 2,
  voice: 1,
  builder: 3,
  image: 5,
} as const;

export const DEEP_MODEL_IDS = new Set(['gemini-helium', 'gemini-4-hydrogen']);

export const DEFAULT_OPENAI_DAILY_MAX_REQUESTS = 100;

export function getUtcDayKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function getOpenAiDailyLimit(raw?: string): number {
  const source = raw ?? process.env.OPENAI_DAILY_MAX_REQUESTS;
  if (source === undefined || source.trim() === '') return DEFAULT_OPENAI_DAILY_MAX_REQUESTS;
  const parsed = Number.parseInt(source.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_OPENAI_DAILY_MAX_REQUESTS;
  return Math.min(100_000, parsed);
}

export type StarDropRarity =
  | 'black_hole'
  | 'neutron'
  | 'supernova'
  | 'blue_giant'
  | 'yellow_dwarf';

export interface ServerLootEntry {
  rarity: StarDropRarity;
  name: string;
  tierLabel: string;
  chance: number; // integer percent summing to 100
  coins: number;
}

export const COSMIC_LOOT_TABLE: ServerLootEntry[] = [
  {rarity: 'black_hole', name: 'Kara Delik', tierLabel: 'Efsanevi', chance: 4, coins: 50},
  {rarity: 'neutron', name: 'Nötron Yıldızı', tierLabel: 'Çok Nadir', chance: 11, coins: 25},
  {rarity: 'supernova', name: 'Süpernova', tierLabel: 'Nadir', chance: 20, coins: 14},
  {rarity: 'blue_giant', name: 'Mavi Dev', tierLabel: 'Sıradışı', chance: 30, coins: 8},
  {rarity: 'yellow_dwarf', name: 'Sarı Cüce', tierLabel: 'Yaygın', chance: 35, coins: 4},
];

export function rollCosmicLootServer(): ServerLootEntry {
  // Cryptographically strong uniform roll in [0, 99]
  const roll = crypto.randomInt(0, 100);
  let acc = 0;
  for (const item of COSMIC_LOOT_TABLE) {
    acc += item.chance;
    if (roll < acc) return item;
  }
  return COSMIC_LOOT_TABLE[COSMIC_LOOT_TABLE.length - 1];
}

export function roundCoins(value: number): number {
  return Math.max(0, Math.round(value * 10) / 10);
}

/**
 * Derives exact chat coin cost strictly on the server from model routing parameters.
 * Never trusts any cost or coin value submitted by the client.
 */
export function computeServerChatCost(params: {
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

// Lightweight in-memory sliding-window rate limiter
const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): {allowed: boolean; retryAfterSec: number} {
  const now = Date.now();
  const cutoff = now - windowMs;
  const existing = rateBuckets.get(key) ?? [];
  const fresh = existing.filter((ts) => ts > cutoff);

  if (fresh.length >= limit) {
    const oldest = fresh[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateBuckets.set(key, fresh);
    return {allowed: false, retryAfterSec};
  }

  fresh.push(now);
  rateBuckets.set(key, fresh);

  // Opportunistic cleanup so memory stays bounded
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, timestamps] of rateBuckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) rateBuckets.delete(bucketKey);
      else rateBuckets.set(bucketKey, active);
    }
  }

  return {allowed: true, retryAfterSec: 0};
}

export function isValidIpAddress(ip: string): boolean {
  const clean = ip.trim();
  if (!clean || clean === 'unknown' || clean.length > 45) return false;
  // IPv4 strict check
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  if (ipv4.test(clean)) return true;
  // IPv6 check (standard or compressed)
  const ipv6 = /^[0-9a-fA-F:]+$/;
  return clean.includes(':') && ipv6.test(clean);
}

export function isAllowedImageMime(mime: string): boolean {
  const clean = mime.trim().toLowerCase().split(';')[0];
  return (
    clean === 'image/jpeg' ||
    clean === 'image/jpg' ||
    clean === 'image/png' ||
    clean === 'image/webp'
  );
}
