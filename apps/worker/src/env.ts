import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1).default('postgresql://mirro:mirro@localhost:5432/mirro'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  SYNC_INTERNAL_URL: z.string().url().default('http://localhost:4001'),
  SYNC_INTERNAL_SECRET: z.string().min(8).default('dev-only-sync-internal-secret'),
  LLM_PROVIDER: z.enum(['mock', 'openai', 'gemini']).default('mock'),
  LLM_API_KEY: z.string().default(''),
});

export const env = envSchema.parse(process.env);
