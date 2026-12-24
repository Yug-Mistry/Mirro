import pg from 'pg';
import type { AiJobStatus } from '@mirro/shared';
import { env } from './env.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
});

export async function updateJobProgress(
  jobId: string,
  status: AiJobStatus,
  progress: number,
  stage: string,
  extra?: { resultJson?: unknown; errorMessage?: string },
): Promise<void> {
  await pool.query(
    `UPDATE ai_jobs
     SET status = $2,
         progress = $3,
         stage = $4,
         result_json = COALESCE($5::jsonb, result_json),
         error_message = COALESCE($6, error_message),
         updated_at = now()
     WHERE id = $1`,
    [
      jobId,
      status,
      Math.max(0, Math.min(100, Math.round(progress))),
      stage,
      extra?.resultJson !== undefined ? JSON.stringify(extra.resultJson) : null,
      extra?.errorMessage ?? null,
    ],
  );
}
