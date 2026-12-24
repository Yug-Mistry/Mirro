import { pool } from '../db.js';
import { generateStructuredJson } from '../llm/provider.js';
import { critiqueOutputSchema } from '../llm/schemas.js';
import { syncClient } from '../syncClient.js';
import type { ClusterJobContext } from './clusterStickies.js';

/**
 * Bonus feature: AI "critique my system design" that leaves anchored comments
 * directly in the comments table and notifies the requester.
 */
export async function runCritiqueDesign(ctx: ClusterJobContext): Promise<unknown> {
  await ctx.report(20, 'Inspecting system design');
  const objects = await syncClient.getBoardObjects(ctx.boardId);
  const candidates = objects.filter((o) => o.type !== 'connector').slice(0, 60);

  if (candidates.length === 0) {
    throw new Error('Board has no objects to critique.');
  }

  const validIds = new Set(candidates.map((c) => c.id));

  await ctx.report(55, 'Reviewing bottlenecks & failure modes');
  const critique = await generateStructuredJson({
    systemPrompt:
      'Review this system architecture diagram for single points of failure, caching, rate limiting, and observability. Return ONLY JSON: { "comments": [{ "objectId": string, "severity": "info"|"warning"|"critical", "body": string }] }.',
    userPrompt: JSON.stringify(
      candidates.map((o) => ({ id: o.id, type: o.type, text: o.text.slice(0, 120) })),
    ),
    schema: critiqueOutputSchema,
    mockFactory: () => ({
      comments: candidates.slice(0, 2).map((o, i) => ({
        objectId: o.id,
        severity: (i === 0 ? 'warning' : 'info') as 'warning' | 'info',
        body:
          i === 0
            ? `[AI Critique] Consider adding rate limiting and circuit breaking in front of "${o.text || o.type}" to prevent cascading failures.`
            : `[AI Critique] Add structured latency/error metrics and alerting for "${o.text || o.type}".`,
      })),
    }),
  });

  await ctx.report(85, 'Posting critique comments');
  let createdComments = 0;
  for (const item of critique.comments) {
    if (!validIds.has(item.objectId)) continue;
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO comments (board_id, object_id, author_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [ctx.boardId, item.objectId, ctx.actorId, item.body],
    );
    if (ins.rows[0]) {
      createdComments += 1;
      await pool.query(
        `INSERT INTO notifications (user_id, board_id, comment_id, type)
         VALUES ($1, $2, $3, 'ai_complete')`,
        [ctx.actorId, ctx.boardId, ins.rows[0].id],
      );
    }
  }

  return { createdComments };
}
