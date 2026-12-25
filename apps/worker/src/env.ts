import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1).default('postgresql://mirro:mirro@localhost:5432/mirro'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    SYNC_INTERNAL_URL: z.string().url().default('http://localhost:4001'),
    SYNC_INTERNAL_SECRET: z.string().min(8).default('dev-only-sync-internal-secret'),
    LLM_PROVIDER: z.enum(['mock', 'openai', 'gemini', 'groq']).default('mock'),
    LLM_API_KEY: z.string().default(''),
    LLM_MODEL: z.string().default('llama-3.3-70b-versatile'),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && data.SYNC_INTERNAL_SECRET.startsWith('dev-only-')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SYNC_INTERNAL_SECRET must be set in production',
      });
    }
  });

export const env = envSchema.parse(process.env);
