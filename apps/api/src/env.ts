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
    API_PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1).default('postgresql://mirro:mirro@localhost:5432/mirro'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    JWT_SECRET: z.string().min(16).default('dev-only-jwt-secret-change-in-production'),
    SYNC_INTERNAL_URL: z.string().url().default('http://localhost:4001'),
    SYNC_INTERNAL_SECRET: z.string().min(8).default('dev-only-sync-internal-secret'),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),
    ENABLE_EVAL_HOOKS: z.string().default('false'),
    APP_URL: z.string().url().default('http://localhost:5173'),
    EMAIL_FROM: z.string().default('Mirro <noreply@mirro.local>'),
    SMTP_HOST: z.string().default(''),
    SMTP_PORT: z.coerce.number().int().positive().default(465),
    SMTP_USER: z.string().default(''),
    SMTP_PASS: z.string().default(''),
    RESEND_API_KEY: z.string().default(''),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (data.JWT_SECRET.startsWith('dev-only-')) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'JWT_SECRET must be set in production' });
      }
      if (data.SYNC_INTERNAL_SECRET.startsWith('dev-only-')) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SYNC_INTERNAL_SECRET must be set in production' });
      }
    }
  });

export const env = envSchema.parse(process.env);
export const isEvalHooksEnabled = (): boolean => process.env.ENABLE_EVAL_HOOKS === 'true';
