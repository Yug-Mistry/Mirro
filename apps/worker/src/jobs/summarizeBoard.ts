import crypto from 'node:crypto';
import type { CreateObjectInput } from '@mirro/shared';
import { findOpenRightAnchor } from '../layout/placement.js';
import { generateStructuredJson } from '../llm/provider.js';
import { summaryOutputSchema } from '../llm/schemas.js';
import { syncClient } from '../syncClient.js';
import type { ClusterJobContext } from './clusterStickies.js';

const MAX_ITEMS_IN_PROMPT = 100;

export async function runSummarizeBoard(ctx: ClusterJobContext): Promise<unknown> {
  await ctx.report(20, 'Reading board content');
  const objects = await syncClient.getBoardObjects(ctx.boardId);

  // Deduplicate & cap content so a 2,000-object board never blows LLM context limits
  const seen = new Set<string>();
  const snippets: string[] = [];
  for (const obj of objects) {
    const clean = obj.text.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    snippets.push(`[${obj.type}] ${clean.slice(0, 180)}`);
    if (snippets.length >= MAX_ITEMS_IN_PROMPT) break;
  }

  await ctx.report(50, 'Synthesizing summary & action items');
  const result = await generateStructuredJson({
    systemPrompt:
      'Summarize the whiteboard and extract concrete action items. Return ONLY JSON: { "title": string, "summary": string, "actionItems": string[] }.',
    userPrompt: snippets.join('\n') || 'Empty board',
    schema: summaryOutputSchema,
    mockFactory: () => ({
      title: 'Board Summary',
      summary: `Reviewed ${objects.length} board objects (${snippets.length} unique text entries). Key themes center on alignment, delivery speed, and clear ownership.`,
      actionItems: [
        'Confirm owners for top priority sticky clusters',
        'Convert open architecture questions into follow-up tickets',
        'Schedule next checkpoint review',
      ],
    }),
  });

  await ctx.report(80, 'Placing summary frame');
  const anchor = findOpenRightAnchor(objects);
  const frameId = crypto.randomUUID();
  const cardH = 68;
  const gap = 14;
  const actionRows = result.actionItems.length;
  const frameW = 460;
  const frameH = 210 + actionRows * (cardH + gap);

  const creates: CreateObjectInput[] = [
    {
      id: frameId,
      type: 'frame',
      x: anchor.x,
      y: anchor.y,
      w: frameW,
      h: frameH,
      text: result.title,
      color: '#EEF2FF',
    },
    {
      type: 'sticky',
      x: anchor.x + 24,
      y: anchor.y + 48,
      w: frameW - 48,
      h: 130,
      text: result.summary,
      color: '#FFFFFF',
      parentFrameId: frameId,
    },
    ...result.actionItems.map((item, i): CreateObjectInput => ({
      type: 'sticky',
      x: anchor.x + 24,
      y: anchor.y + 194 + i * (cardH + gap),
      w: frameW - 48,
      h: cardH,
      text: `☐ ${item}`,
      color: '#FEF08A',
      parentFrameId: frameId,
    })),
  ];

  await ctx.report(92, 'Committing summary to board');
  const commit = await syncClient.commitAiBatch(ctx.boardId, {
    jobId: ctx.jobId,
    actorId: ctx.actorId,
    creates,
    updates: [],
  });

  return {
    title: result.title,
    actionItemCount: result.actionItems.length,
    ...commit,
  };
}
