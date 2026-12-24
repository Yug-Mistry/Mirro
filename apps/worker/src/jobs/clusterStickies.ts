import type { BoardObject } from '@mirro/shared';
import { layoutClusters } from '../layout/clusterGrid.js';
import { findOpenRightAnchor } from '../layout/placement.js';
import { generateStructuredJson } from '../llm/provider.js';
import { clusterOutputSchema } from '../llm/schemas.js';
import { syncClient } from '../syncClient.js';

export interface ClusterJobContext {
  jobId: string;
  boardId: string;
  actorId: string;
  input: Record<string, unknown>;
  report: (progress: number, stage: string) => Promise<void>;
}

export async function runClusterStickies(ctx: ClusterJobContext): Promise<unknown> {
  await ctx.report(15, 'Fetching board stickies');
  const objects = await syncClient.getBoardObjects(ctx.boardId);
  const selectedIds = Array.isArray(ctx.input.selectedIds)
    ? new Set(ctx.input.selectedIds.filter((x): x is string => typeof x === 'string'))
    : null;

  const stickies = objects.filter(
    (o): o is BoardObject =>
      o.type === 'sticky' && (!selectedIds || selectedIds.size === 0 || selectedIds.has(o.id)),
  );

  if (stickies.length < 2) {
    throw new Error('Select or add at least 2 sticky notes to cluster.');
  }

  const stickyById = new Map(stickies.map((s) => [s.id, s]));

  await ctx.report(40, 'Grouping themes with AI');
  const llmResult = await generateStructuredJson({
    systemPrompt:
      'You group whiteboard sticky notes into concise, meaningful theme clusters. Return ONLY JSON: { "clusters": [{ "label": string, "stickyIds": string[] }] }.',
    userPrompt: JSON.stringify(
      stickies.slice(0, 120).map((s) => ({ id: s.id, text: s.text.slice(0, 200) })),
    ),
    schema: clusterOutputSchema,
    mockFactory: () => {
      const half = Math.ceil(stickies.length / 2);
      const groupA = stickies.slice(0, half).map((s) => s.id);
      const groupB = stickies.slice(half).map((s) => s.id);
      return {
        clusters: [
          { label: 'Core Themes', stickyIds: groupA },
          ...(groupB.length > 0 ? [{ label: 'Next Actions', stickyIds: groupB }] : []),
        ],
      };
    },
  });

  // Intersect LLM IDs against requested stickies (drop hallucinated IDs, keep missed stickies in "Other")
  const assigned = new Set<string>();
  const groups = llmResult.clusters
    .map((cluster) => {
      const matched: BoardObject[] = [];
      for (const id of cluster.stickyIds) {
        if (assigned.has(id)) continue;
        const sticky = stickyById.get(id);
        if (sticky) {
          assigned.add(id);
          matched.push(sticky);
        }
      }
      return { label: cluster.label, stickies: matched };
    })
    .filter((g) => g.stickies.length > 0);

  const missed = stickies.filter((s) => !assigned.has(s.id));
  if (missed.length > 0) {
    groups.push({ label: 'Other', stickies: missed });
  }

  await ctx.report(75, 'Laying out frames');
  const anchor = findOpenRightAnchor(objects, assigned);
  const { creates, updates } = layoutClusters(groups, anchor);

  await ctx.report(90, 'Committing CRDT edit');
  const commit = await syncClient.commitAiBatch(ctx.boardId, {
    jobId: ctx.jobId,
    actorId: ctx.actorId,
    creates,
    updates,
  });

  return {
    clusterCount: groups.length,
    ...commit,
  };
}
