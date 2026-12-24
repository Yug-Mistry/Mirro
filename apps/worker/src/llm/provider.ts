import type { z } from 'zod';
import { env } from '../env.js';

export interface LlmJsonRequest<T> {
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  mockFactory: () => T;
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

/**
 * Generates and Zod-validates structured JSON from the configured LLM provider.
 * Retries schema errors once before failing cleanly with zero CRDT writes.
 */
export async function generateStructuredJson<T>(req: LlmJsonRequest<T>): Promise<T> {
  if (env.LLM_PROVIDER === 'mock') {
    return req.schema.parse(req.mockFactory());
  }
  if (!env.LLM_API_KEY) {
    throw new Error(`LLM_API_KEY is required when LLM_PROVIDER=${env.LLM_PROVIDER}`);
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const prompt =
        attempt === 0
          ? req.userPrompt
          : `${req.userPrompt}\n\nPrevious response failed schema validation (${String(lastError)}). Return ONLY valid JSON matching the schema.`;
      const raw =
        env.LLM_PROVIDER === 'openai'
          ? await callOpenAi(req.systemPrompt, prompt)
          : await callGemini(req.systemPrompt, prompt);
      const parsedJson = JSON.parse(raw) as unknown;
      return req.schema.parse(parsedJson);
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(`LLM structured output failed after retry: ${String(lastError)}`);
}
