import type {ModelProvider} from './modelPool.ts';

export interface OpenAiIncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    mimeType: string;
    data: string;
    name?: string;
  }>;
}

export type OpenAiCompatProvider =
  | 'groq'
  | 'openai'
  | 'cloudflare'
  | 'cerebras'
  | 'openrouter';

function getEndpointAndKey(provider: ModelProvider): {
  url: string;
  key: string;
  extraHeaders?: Record<string, string>;
} {
  if (provider === 'groq') {
    const key = process.env.GROQ_API_KEY?.trim() || '';
    if (!key) throw new Error('401 GROQ_API_KEY tanımlı değil.');
    return {url: 'https://api.groq.com/openai/v1/chat/completions', key};
  }
  if (provider === 'cloudflare') {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
    const key = process.env.CLOUDFLARE_API_TOKEN?.trim() || '';
    if (!accountId || !key) {
      throw new Error('401 CLOUDFLARE_ACCOUNT_ID veya CLOUDFLARE_API_TOKEN tanımlı değil.');
    }
    return {
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
      key,
    };
  }
  if (provider === 'cerebras') {
    const key = process.env.CEREBRAS_API_KEY?.trim() || '';
    if (!key) throw new Error('401 CEREBRAS_API_KEY tanımlı değil.');
    return {url: 'https://api.cerebras.ai/v1/chat/completions', key};
  }
  if (provider === 'openrouter') {
    const key = process.env.OPENROUTER_API_KEY?.trim() || '';
    if (!key) throw new Error('401 OPENROUTER_API_KEY tanımlı değil.');
    return {
      url: 'https://openrouter.ai/api/v1/chat/completions',
      key,
      extraHeaders: {
        'HTTP-Referer': process.env.APP_URL?.trim() || 'https://burakai.pages.dev',
        'X-Title': 'burakai-rebuilded',
      },
    };
  }
  const key = process.env.OPENAI_API_KEY?.trim() || '';
  if (!key) throw new Error('401 OPENAI_API_KEY tanımlı değil.');
  return {url: 'https://api.openai.com/v1/chat/completions', key};
}

function buildMessages(
  provider: OpenAiCompatProvider,
  systemInstruction: string,
  messages: OpenAiIncomingMessage[],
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
      if (trimmedText.trim()) {
        parts.push({type: 'text', text: trimmedText});
      }
      for (const att of msg.attachments ?? []) {
        if (!att?.data || !att?.mimeType?.startsWith('image/')) continue;
        const mime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        parts.push({
          type: 'image_url',
          image_url: {url: `data:${mime};base64,${att.data}`},
        });
      }
      picked.push({role: 'user', content: parts});
    } else {
      picked.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: trimmedText,
      });
    }
    usedChars += trimmedText.length;
  }

  return [{role: 'system', content: safeSystem}, ...picked.reverse()];
}

export async function* streamOpenAiCompat(params: {
  provider: OpenAiCompatProvider;
  model: string;
  systemInstruction: string;
  messages: OpenAiIncomingMessage[];
  includeVision: boolean;
  signal?: AbortSignal;
}): AsyncGenerator<string, void, unknown> {
  const {url, key, extraHeaders} = getEndpointAndKey(params.provider);
  const controller = new AbortController();
  const timeoutMs =
    params.provider === 'groq' || params.provider === 'cerebras'
      ? 8000
      : params.provider === 'cloudflare' || params.provider === 'openrouter'
        ? 12000
        : 15000;
  const connectTimer = setTimeout(() => {
    controller.abort(new Error(`408 ${params.provider.toUpperCase()} zaman aşımı (${timeoutMs}ms)`));
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(params.signal?.reason);
  if (params.signal) {
    if (params.signal.aborted) {
      clearTimeout(connectTimer);
      controller.abort(params.signal.reason);
    } else {
      params.signal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  const requestBody: Record<string, unknown> = {
    model: params.model,
    messages: buildMessages(
      params.provider,
      params.systemInstruction,
      params.messages,
      params.includeVision
    ),
    stream: true,
    temperature: 0.7,
  };
  if (params.provider === 'groq') {
    requestBody.max_tokens = params.model === 'qwen/qwen3.8-27b' ? 900 : 1000;
  }

  let res: globalThis.Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(extraHeaders ?? {}),
      },
      signal: controller.signal,
      body: JSON.stringify(requestBody),
    });
  } finally {
    clearTimeout(connectTimer);
    if (params.signal) {
      params.signal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (!res.ok || !res.body) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(`${res.status} ${params.provider.toUpperCase()} hatası: ${bodyText.slice(0, 200)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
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
          const parsed = JSON.parse(payload) as {
            choices?: Array<{delta?: {content?: string}}>;
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            yield delta;
          }
        } catch {
          // Ignore partial/malformed SSE chunk
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function generateOpenAiCompatText(params: {
  provider: OpenAiCompatProvider;
  model: string;
  systemInstruction: string;
  userPrompt: string;
}): Promise<string> {
  const {url, key, extraHeaders} = getEndpointAndKey(params.provider);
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

  const data = (await res.json()) as {
    choices?: Array<{message?: {content?: string}}>;
  };
  return (data.choices?.[0]?.message?.content ?? '').trim();
}
