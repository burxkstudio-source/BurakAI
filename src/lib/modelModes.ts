export type ModelModeZone = 'deep' | 'standard' | 'fast';

export interface ModelModeConfig {
  zone: ModelModeZone;
  label: string;
  shortLabel: string;
  description: string;
  coinCost: number;
  isMax: boolean;
  maxLabel: string | null;
  preferredOrder: string[];
  strictOrder: boolean;
}

export const DEEP_MODEL_IDS = ['gemini-helium', 'gemini-4-hydrogen'] as const;

// Standart: Gemma 4 31B IT + Gemini 3.5 Flash Lite primary, Groq + Workers AI + optional fallbacks
export const STANDARD_MODEL_ORDER = [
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
];

// Ultra Hızlı: Gemma 4 26B MoE + fast Groq models
export const FAST_MODEL_ORDER = [
  'gemma-4-26b-a4b-it',
  'allam-2-7b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  'qwen-3-32b',
];

// Derin Düşünme: Gemini Helium & Hydrogen reserved strictly for deep mode / Web Builder
export const DEEP_MODEL_ORDER = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemma-4-31b-it',
  'gemini-3.5-flash-lite',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
];

export const GROQ_STANDARD_ORDER = STANDARD_MODEL_ORDER;
export const GROQ_FAST_ORDER = FAST_MODEL_ORDER;

export function resolveModelMode(rawValue: number): ModelModeConfig {
  const value = Math.max(0, Math.min(100, Number.isFinite(rawValue) ? rawValue : 50));

  if (value <= 33) {
    const isMax = value <= 12;
    return {
      zone: 'deep',
      label: isMax ? 'MAX Düşünme' : 'Derin Düşünme',
      shortLabel: isMax ? 'MAX Düşünme' : 'Derin Düşünme',
      description: 'Karmaşık analiz · Gemini Helium & Hydrogen öncelikli',
      coinCost: 2,
      isMax,
      maxLabel: isMax ? 'MAX DÜŞÜNME AKTİF' : null,
      preferredOrder: DEEP_MODEL_ORDER,
      strictOrder: false,
    };
  }

  if (value >= 67) {
    const isMax = value >= 88;
    return {
      zone: 'fast',
      label: isMax ? 'MAX Hız' : 'Ultra Hızlı',
      shortLabel: isMax ? 'MAX Hız' : 'Hızlı',
      description: 'Anında yanıt · Gemma 4 26B MoE & hızlı Groq',
      coinCost: 0.5,
      isMax,
      maxLabel: isMax ? 'MAX HIZ AKTİF' : null,
      preferredOrder: FAST_MODEL_ORDER,
      strictOrder: false,
    };
  }

  return {
    zone: 'standard',
    label: 'Standart',
    shortLabel: 'Standart',
    description: 'Geniş kota · Gemma 4 31B & Flash Lite (Groq yedekli)',
    coinCost: 0.5,
    isMax: false,
    maxLabel: null,
    preferredOrder: STANDARD_MODEL_ORDER,
    strictOrder: false,
  };
}
