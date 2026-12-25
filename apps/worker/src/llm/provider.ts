import type { z } from 'zod';
import { env } from '../env.js';

export interface LlmJsonRequest<T> {
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  mockFactory: () => T;
}

/** Optional per-async-context fallback hook so job cards show when mock was used. */
let activeFallbackNotice: string | null = null;
export function consumeFallbackNotice(): string | null {
  const msg = activeFallbackNotice;
  activeFallbackNotice = null;
  return msg;
}

async function callOpenAi(systemPrompt: string, userPrompt: string): Promise<string> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? '{}';
}

async function callGroq(systemPrompt: string, userPrompt: string): Promise<string> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.LLM_MODEL,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
    }),
  });
  if (!res.ok) {
    throw new Error(`Groq API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? '{}';
}

async function callGemini(systemPrompt: string, userPrompt: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(env.LLM_API_KEY)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
}

function isRateLimitOrUnavailable(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('404') ||
    msg.includes('model_not_found') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('tokens per minute') ||
    msg.includes('requests per day') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('overloaded')
  );
}

function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Generates and Zod-validates structured JSON from the configured LLM provider.
 * Retries schema errors once, and automatically falls back to deterministic mock
 * output if the provider hits rate limits, quota exhaustion, or temporary outage.
 */
export async function generateStructuredJson<T>(req: LlmJsonRequest<T>): Promise<T> {
  if (env.LLM_PROVIDER === 'mock') {
    return req.schema.parse(req.mockFactory());
  }
  if (!env.LLM_API_KEY) {
    console.warn(`[LLM] LLM_API_KEY missing for ${env.LLM_PROVIDER}; falling back to mock.`);
    return req.schema.parse(req.mockFactory());
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const prompt =
        attempt === 0
          ? req.userPrompt
          : `${req.userPrompt}\n\nPrevious response failed schema validation (${String(lastError)}). Return ONLY valid JSON matching the exact schema.`;
      const raw =
        env.LLM_PROVIDER === 'openai'
          ? await callOpenAi(req.systemPrompt, prompt)
          : env.LLM_PROVIDER === 'groq'
            ? await callGroq(req.systemPrompt, prompt)
            : await callGemini(req.systemPrompt, prompt);
      const parsedJson = JSON.parse(extractJsonString(raw)) as unknown;
      return req.schema.parse(parsedJson);
    } catch (err) {
      lastError = err;
      if (isRateLimitOrUnavailable(err)) {
        const shortReason = String(err).split('\n')[0]?.slice(0, 180) ?? 'rate limit';
        activeFallbackNotice = `Used mock fallback (${env.LLM_PROVIDER} limit/unavailable)`;
        console.warn(`[LLM] ${env.LLM_PROVIDER} rate-limited or unavailable (${shortReason}). Falling back to mock.`);
        return req.schema.parse(req.mockFactory());
      }
    }
  }

  throw new Error(`LLM structured output failed after retry: ${String(lastError)}`);
}
