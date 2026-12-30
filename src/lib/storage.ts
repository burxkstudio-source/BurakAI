import type {
  AppSettings,
  AuthUser,
  Conversation,
  GeneratedImageItem,
  SavedWebProject,
  StarDropRecord,
  UserProfile,
} from '../types';
import {DEFAULT_PROFILE, DEFAULT_SETTINGS, STARTING_COINS} from '../types';

const AUTH_SESSION_KEY = 'burakai_v3_auth_session';

const KEYS = {
  conversations: 'burakai_v2_conversations',
  coins: 'burakai_v3_coins',
  lastStarDrop: 'burakai_v3_last_star_drop',
  starHistory: 'burakai_v3_star_history',
  starStreak: 'burakai_v3_star_streak',
  dailyBonus: 'burakai_v2_daily_bonus_ts',
  settings: 'burakai_v2_settings',
  profile: 'burakai_v2_profile',
  gallery: 'burakai_v2_gallery',
  webProjects: 'burakai_v2_web_projects',
};

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWrite(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function loadConversations(): Conversation[] {
  return safeRead<Conversation[]>(KEYS.conversations, []);
}

export function saveConversations(items: Conversation[]) {
  const compact = items.slice(0, 40).map((c) => ({
    ...c,
    messages: c.messages.map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({
        id: a.id,
        name: a.name,
        mimeType: a.mimeType,
        data: '',
      })),
    })),
  }));
  safeWrite(KEYS.conversations, compact);
}

export function loadCoins(): number {
  const val = safeRead<number>(KEYS.coins, STARTING_COINS);
  return Number.isFinite(val) && val >= 0 ? val : STARTING_COINS;
}

export function saveCoins(coins: number) {
  safeWrite(KEYS.coins, Math.max(0, Math.round(coins * 10) / 10));
}

export function loadLastStarDrop(): number {
  return safeRead<number>(KEYS.lastStarDrop, 0);
}

export function saveLastStarDrop(ts: number) {
  safeWrite(KEYS.lastStarDrop, ts);
}

export function loadStarHistory(): StarDropRecord[] {
  return safeRead<StarDropRecord[]>(KEYS.starHistory, []);
}

export function saveStarHistory(records: StarDropRecord[]) {
  safeWrite(KEYS.starHistory, records.slice(0, 20));
}

export function loadStarStreak(): number {
  return safeRead<number>(KEYS.starStreak, 0);
}

export function saveStarStreak(streak: number) {
  safeWrite(KEYS.starStreak, streak);
}

export function loadLastDailyBonus(): number {
  return safeRead<number>(KEYS.dailyBonus, 0);
}

export function saveLastDailyBonus(ts: number) {
  safeWrite(KEYS.dailyBonus, ts);
}

export function loadSettings(): AppSettings {
  const stored = safeRead<Partial<AppSettings>>(KEYS.settings, {});
  const allowedIds = new Set(DEFAULT_SETTINGS.preferredModelOrder);
  const savedOrder = Array.isArray(stored.preferredModelOrder)
    ? stored.preferredModelOrder.filter((id) => allowedIds.has(id))
    : [];
  const isLegacyGeminiFirst =
    Array.isArray(stored.preferredModelOrder) &&
    (stored.preferredModelOrder[0] === 'gemini-helium' ||
      stored.preferredModelOrder[0] === 'gemini-4-hydrogen');

  const mergedOrder = isLegacyGeminiFirst
    ? [...DEFAULT_SETTINGS.preferredModelOrder]
    : [
        ...savedOrder,
        ...DEFAULT_SETTINGS.preferredModelOrder.filter((id) => !savedOrder.includes(id)),
      ];
  const pinnedModelId =
    stored.pinnedModelId && allowedIds.has(stored.pinnedModelId)
      ? stored.pinnedModelId
      : null;

  const rawSlider = stored.modelSliderValue;
  const modelSliderValue =
    typeof rawSlider === 'number' && Number.isFinite(rawSlider)
      ? Math.max(0, Math.min(100, rawSlider))
      : DEFAULT_SETTINGS.modelSliderValue;

  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    preferredModelOrder: mergedOrder,
    pinnedModelId,
    modelSliderValue,
  };
}

export function saveSettings(settings: AppSettings) {
  safeWrite(KEYS.settings, settings);
}

export function loadProfile(): UserProfile {
  return {...DEFAULT_PROFILE, ...safeRead<Partial<UserProfile>>(KEYS.profile, {})};
}

export function saveProfile(profile: UserProfile) {
  safeWrite(KEYS.profile, profile);
}

export function loadGallery(): GeneratedImageItem[] {
  return safeRead<GeneratedImageItem[]>(KEYS.gallery, []);
}

export function saveGallery(items: GeneratedImageItem[]) {
  safeWrite(KEYS.gallery, items.slice(0, 10));
}

export function loadWebProjects(): SavedWebProject[] {
  return safeRead<SavedWebProject[]>(KEYS.webProjects, []);
}

export function saveWebProjects(items: SavedWebProject[]) {
  safeWrite(KEYS.webProjects, items.slice(0, 12));
}

export function loadAuthSession(): {token: string; user: AuthUser} | null {
  const raw = safeRead<{token?: unknown; user?: unknown} | null>(AUTH_SESSION_KEY, null);
  if (
    raw &&
    typeof raw.token === 'string' &&
    raw.token.length > 0 &&
    raw.user &&
    typeof raw.user === 'object' &&
    typeof (raw.user as AuthUser).id === 'string'
  ) {
    return {token: raw.token, user: raw.user as AuthUser};
  }
  return null;
}

export function saveAuthSession(token: string, user: AuthUser) {
  safeWrite(AUTH_SESSION_KEY, {token, user, savedAt: Date.now()});
}

export function clearAuthSession() {
  try {
    localStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function clearAllLocalData() {
  Object.values(KEYS).forEach((k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // ignore
    }
  });
}
