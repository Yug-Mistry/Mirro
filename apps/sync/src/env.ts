import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SYNC_PORT: z.coerce.number().int().positive().default(4001),
  DATABASE_URL: z.string().min(1).default('postgresql://mirro:mirro@localhost:5432/mirro'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16).default('dev-only-jwt-secret-change-in-production'),
  SYNC_INTERNAL_SECRET: z.string().min(8).default('dev-only-sync-internal-secret'),
  COMPACT_AFTER_UPDATES: z.coerce.number().int().positive().default(200),
});

export const env = envSchema.parse(process.env);
