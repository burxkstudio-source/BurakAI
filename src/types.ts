export type NavSection =
  | 'chat'
  | 'game'
  | 'studio'
  | 'builder'
  | 'download'
  | 'settings';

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
  tier: 'Birincil' | 'Yedek' | 'Kota Kalkanı';
  description: string;
  qualityRank: number;
  limitLabel: string;
  supportsSearch: boolean;
  supportsThinking: boolean;
  stats: {
    requests: number;
    successes: number;
    rateLimits: number;
    errors: number;
    cooldownUntil: number;
    lastLatencyMs: number | null;
    lastError: string | null;
    status: 'ready' | 'cooldown';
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
}

export const DEFAULT_MODEL_ORDER = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
];

export const DEFAULT_SETTINGS: AppSettings = {
  preferredModelOrder: DEFAULT_MODEL_ORDER,
  pinnedModelId: null,
  autoFailover: true,
  systemInstruction: '',
  ambientEffects: 'high',
  soundEnabled: true,
};

export const DEFAULT_PROFILE: UserProfile = {
  name: 'Burak Eren Kısa',
  email: 'burak@burakai.studio',
};

// API kota dengesine göre kalibre edilmiş başlangıç bakiyesi ve işlem ücretleri
export const STARTING_COINS = 15;

export const COIN_COSTS = {
  chat: 1,      // Neural Chat ve Görsel Analiz
  voice: 1,     // Canlı Küre oturumu / sesli tur
  builder: 3,   // Web Oluşturucu (HTML/Tailwind üretimi)
  image: 5,     // Resim Stüdyosu (yüksek maliyetli görsel üretim)
} as const;
