import { layoutDiagram } from '../layout/dagLayout.js';
import { findOpenRightAnchor } from '../layout/placement.js';
import { generateStructuredJson } from '../llm/provider.js';
import { diagramOutputSchema } from '../llm/schemas.js';
import { syncClient } from '../syncClient.js';
import type { ClusterJobContext } from './clusterStickies.js';

export async function runTextToDiagram(ctx: ClusterJobContext): Promise<unknown> {
  const prompt =
    typeof ctx.input.prompt === 'string' && ctx.input.prompt.trim().length > 0
      ? ctx.input.prompt.trim()
      : 'Architecture of a URL shortener';

  await ctx.report(20, 'Reading board bounds');
  const objects = await syncClient.getBoardObjects(ctx.boardId);

  const anchor =
    typeof ctx.input.anchorX === 'number' && typeof ctx.input.anchorY === 'number'
      ? { x: ctx.input.anchorX, y: ctx.input.anchorY }
      : findOpenRightAnchor(objects);

  await ctx.report(45, 'Generating architecture diagram');
  const diagram = await generateStructuredJson({
    systemPrompt:
      'Convert the user request into a clean system diagram. Return ONLY JSON: { "nodes": [{ "key": string, "type": "rect"|"ellipse"|"text", "label": string }], "edges": [{ "fromKey": string, "toKey": string, "label"?: string }] }.',
    userPrompt: prompt,
    schema: diagramOutputSchema,
    mockFactory: () => ({
      nodes: [
        { key: 'client', type: 'ellipse' as const, label: 'Client Browser' },
        { key: 'api', type: 'rect' as const, label: 'API Gateway' },
        { key: 'service', type: 'rect' as const, label: 'Shortener Service' },
        { key: 'cache', type: 'ellipse' as const, label: 'Redis Cache' },
        { key: 'db', type: 'rect' as const, label: 'Postgres DB' },
      ],
      edges: [
        { fromKey: 'client', toKey: 'api', label: 'HTTPS' },
        { fromKey: 'api', toKey: 'service', label: 'Route' },
        { fromKey: 'service', toKey: 'cache', label: 'Lookup' },
        { fromKey: 'service', toKey: 'db', label: 'Persist' },
      ],
    }),
  });

  await ctx.report(75, 'Computing layered layout');
  const creates = layoutDiagram(diagram, anchor);

  await ctx.report(90, 'Committing diagram to board');
  const commit = await syncClient.commitAiBatch(ctx.boardId, {
    jobId: ctx.jobId,
    actorId: ctx.actorId,
    creates,
    updates: [],
  });

  return {
    nodeCount: diagram.nodes.length,
    edgeCount: diagram.edges.length,
    ...commit,
  };
}
