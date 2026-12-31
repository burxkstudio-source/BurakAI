import type {
  AppSettings,
  Conversation,
  GeneratedImageItem,
  SavedWebProject,
  UserProfile,
} from '../types';
import {DEFAULT_PROFILE, DEFAULT_SETTINGS} from '../types';

const LEGACY_KEYS = [
  'burakai_v3_auth_session',
  'burakai_v3_coins',
  'burakai_v3_last_star_drop',
  'burakai_v3_star_history',
  'burakai_v3_star_streak',
];

const KEYS = {
  conversations: 'burakai_v2_conversations',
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

export function purgeLegacyKeys() {
  for (const key of LEGACY_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }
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
  const isLegacyOrder =
    Array.isArray(stored.preferredModelOrder) &&
    (stored.preferredModelOrder[0] === 'gemini-helium' ||
      stored.preferredModelOrder[0] === 'gemini-4-hydrogen' ||
      stored.preferredModelOrder[0] === 'qwen/qwen3.8-27b');

  const mergedOrder = isLegacyOrder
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

export function clearAuthSession() {
  purgeLegacyKeys();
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
