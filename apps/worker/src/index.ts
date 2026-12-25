import { Worker } from 'bullmq';
import Redis from 'ioredis';
import type { AiJobType } from '@mirro/shared';
import { pool, updateJobProgress } from './db.js';
import { env } from './env.js';
import { consumeFallbackNotice } from './llm/provider.js';
import { runClusterStickies } from './jobs/clusterStickies.js';
import { runCritiqueDesign } from './jobs/critiqueDesign.js';
import { runSummarizeBoard } from './jobs/summarizeBoard.js';
import { runTextToDiagram } from './jobs/textToDiagram.js';
import { syncClient } from './syncClient.js';

export interface AiQueuePayload {
  jobId: string;
  boardId: string;
  requestedBy: string;
  jobType: AiJobType;
  input: Record<string, unknown>;
}

const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

const worker = new Worker<AiQueuePayload>(
  'mirro-ai-jobs',
  async (bullJob) => {
    const { jobId, boardId, requestedBy, jobType, input } = bullJob.data;

    const report = async (progress: number, stage: string) => {
      const status = progress >= 90 ? 'COMMITTING' : 'RUNNING';
      await updateJobProgress(jobId, status, progress, stage);
      await syncClient.emitEvent(boardId, {
        type: 'ai_progress',
        boardId,
        jobId,
        status,
        progress,
        stage,
      });
    };

    try {
      await report(5, 'Starting job');

      const ctx = { jobId, boardId, actorId: requestedBy, input, report };
      let result: unknown;

      switch (jobType) {
        case 'cluster_stickies':
          result = await runClusterStickies(ctx);
          break;
        case 'text_to_diagram':
          result = await runTextToDiagram(ctx);
          break;
        case 'summarize_board':
          result = await runSummarizeBoard(ctx);
          break;
        case 'critique_design':
          result = await runCritiqueDesign(ctx);
          break;
      }

      const fallbackNotice = consumeFallbackNotice();
      const finalStage = fallbackNotice ?? 'Completed';
      if (fallbackNotice) {
        console.log(`[AI] Job ${jobId} (${jobType}) completed with mock fallback.`);
      } else {
        console.log(`[AI] Job ${jobId} (${jobType}) completed via ${env.LLM_PROVIDER}.`);
      }

      await updateJobProgress(jobId, 'COMPLETED', 100, finalStage, { resultJson: result });
      await syncClient.emitEvent(boardId, {
        type: 'ai_complete',
        boardId,
        jobId,
        status: 'COMPLETED',
        progress: 100,
        stage: finalStage,
      });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await updateJobProgress(jobId, 'FAILED', 100, 'Failed', { errorMessage: msg });
      await syncClient.emitEvent(boardId, {
        type: 'ai_progress',
        boardId,
        jobId,
        status: 'FAILED',
        progress: 100,
        stage: msg,
      });
      throw err;
    }
  },
  { connection, concurrency: 4 },
);

worker.on('ready', () => {
  console.log(`Mirro AI worker ready (LLM_PROVIDER=${env.LLM_PROVIDER})`);
});

worker.on('failed', (job, err) => {
  console.error(`AI job ${job?.data.jobId ?? 'unknown'} failed:`, err.message);
});

const shutdown = async () => {
  await worker.close();
  connection.disconnect();
  await pool.end();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
