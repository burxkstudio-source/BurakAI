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

// Strictly Groq-only default orders so Gemini Helium / Hydrogen quota is never spent automatically
export const GROQ_STANDARD_ORDER = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'allam-2-7b',
];

export const GROQ_FAST_ORDER = [
  'allam-2-7b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
];

// Only used when the user explicitly drags the slider left into Derin Düşünme
export const DEEP_MODEL_ORDER = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'allam-2-7b',
];

export const STANDARD_MODEL_ORDER = GROQ_STANDARD_ORDER;
export const FAST_MODEL_ORDER = GROQ_FAST_ORDER;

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
      description: 'Basit işler · Sadece hızlı Groq (ALLaM & OSS-20B)',
      coinCost: 0.5,
      isMax,
      maxLabel: isMax ? 'MAX HIZ AKTİF' : null,
      preferredOrder: FAST_MODEL_ORDER,
      strictOrder: true,
    };
  }

  return {
    zone: 'standard',
    label: 'Standart',
    shortLabel: 'Standart',
    description: 'Günlük sohbet & kod · Sadece Groq (Qwen 27B & OSS-120B)',
    coinCost: 1,
    isMax: false,
    maxLabel: null,
    preferredOrder: STANDARD_MODEL_ORDER,
    strictOrder: true,
  };
}
