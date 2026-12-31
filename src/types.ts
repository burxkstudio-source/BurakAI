export type NavSection =
  | 'chat'
  | 'game'
  | 'studio'
  | 'builder'
  | 'download'
  | 'admin'
  | 'settings';

export type ModelProvider =
  | 'gemini'
  | 'groq'
  | 'openai'
  | 'cloudflare'
  | 'cerebras'
  | 'openrouter';

export interface ProviderStatuses {
  gemini: boolean;
  groq: boolean;
  openai: boolean;
  cloudflare: boolean;
  cerebras: boolean;
  openrouter: boolean;
}

export interface AuthUser {
  id: string;
  username: string;
  email?: string | null;
  role: 'admin' | 'user';
  coins: number;
  lastStarAt: number | null;
  starStreak: number;
  signupBonusGranted?: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  lastIp: string | null;
  isBanned: boolean;
  banUntil: number | null;
  banReason: string | null;
}

export interface BanInfo {
  scope: 'ip' | 'user';
  username: string | null;
  ip: string | null;
  reason: string;
  banUntil: number | null;
  remainingMs: number | null;
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  data: string; // base64 without data: prefix
  previewUrl?: string;
}

export interface GroundingSource {
  url: string;
  title?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  attachments?: Attachment[];
  modelId?: string;
  modelLabel?: string;
  modelTier?: string;
  latencyMs?: number;
  switchedFrom?: string[];
  sources?: GroundingSource[];
  searchEnabled?: boolean;
  error?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface PoolModelSnapshot {
  id: string;
  label: string;
  provider?: ModelProvider;
  configured?: boolean;
  tier: 'Birincil' | 'Yedek' | 'Kota Kalkanı';
  description: string;
  qualityRank: number;
  limitLabel: string;
  supportsSearch: boolean;
  supportsThinking: boolean;
  supportsVision?: boolean;
  dailyUsed?: number;
  dailyLimit?: number;
  stats: {
    requests: number;
    successes: number;
    rateLimits: number;
    errors: number;
    cooldownUntil: number;
    lastLatencyMs: number | null;
    lastError: string | null;
    status: 'ready' | 'cooldown' | 'daily_cap' | 'unconfigured';
    remainingCooldownSec: number;
  };
}

export type StarDropRarity =
  | 'black_hole'
  | 'neutron'
  | 'supernova'
  | 'blue_giant'
  | 'yellow_dwarf';

export interface StarDropRecord {
  id: string;
  rarity: StarDropRarity;
  name: string;
  coins: number;
  streakBonus: number;
  openedAt: number;
}

export interface GeneratedImageItem {
  id: string;
  prompt: string;
  stylePreset: string;
  aspectRatio: string;
  model: string;
  switchedFrom?: string;
  imageUrl: string;
  createdAt: number;
}

export interface SavedWebProject {
  id: string;
  title: string;
  prompt: string;
  html: string;
  modelLabel?: string;
  createdAt: number;
  updatedAt: number;
}

export interface UserProfile {
  name: string;
  email: string;
}

export interface AppSettings {
  preferredModelOrder: string[];
  pinnedModelId: string | null;
  autoFailover: boolean;
  systemInstruction: string;
  ambientEffects: 'high' | 'balanced' | 'off';
  soundEnabled: boolean;
  modelSliderValue: number;
}

export const DEFAULT_MODEL_ORDER = [
  'gemma-4-31b-it',
  'gemini-3.5-flash-lite',
  'gemma-4-26b-a4b-it',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'allam-2-7b',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  'qwen-3-32b',
  'openrouter/free',
  'gpt-4o-mini',
  'gpt-4.1-mini',
  'gemini-helium',
  'gemini-4-hydrogen',
];

export const DEFAULT_SETTINGS: AppSettings = {
  preferredModelOrder: DEFAULT_MODEL_ORDER,
  pinnedModelId: null,
  autoFailover: true,
  systemInstruction: '',
  ambientEffects: 'high',
  soundEnabled: true,
  modelSliderValue: 50,
};

export const DEFAULT_PROFILE: UserProfile = {
  name: 'Burak Eren Kısa',
  email: 'burak@burakai.studio',
};

// API kota dengesine göre kalibre edilmiş başlangıç bakiyesi ve işlem ücretleri
export const STARTING_COINS = 15;

export const COIN_COSTS = {
  chat: 0.5,    // Neural Chat (Standart ve Ultra Hızlı) ve Görsel Analiz
  chatDeep: 2,  // Derin Düşünme (Gemini Helium / Hydrogen)
  voice: 1,     // Canlı Küre oturumu / sesli tur
  builder: 3,   // Web Oluşturucu (HTML/Tailwind üretimi)
  image: 5,     // Resim Stüdyosu (yüksek maliyetli görsel üretim)
} as const;
