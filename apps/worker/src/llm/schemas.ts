import { z } from 'zod';

export const clusterOutputSchema = z.object({
  clusters: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        stickyIds: z.array(z.string().min(1)).min(1),
      }),
    )
    .min(1),
});
export type ClusterOutput = z.infer<typeof clusterOutputSchema>;

function normalizeNodeType(raw: unknown): 'rect' | 'ellipse' | 'text' {
  const s = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
  if (s === 'ellipse' || s === 'circle' || s === 'oval' || s === 'client' || s === 'user' || s === 'cache' || s === 'actor') {
    return 'ellipse';
  }
  if (s === 'text' || s === 'label' || s === 'title' || s === 'note') {
    return 'text';
  }
  return 'rect';
}

function normalizeDiagramPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];

  const seenKeys = new Set<string>();
  const nodes: Array<{ key: string; type: 'rect' | 'ellipse' | 'text'; label: string; color?: string }> = [];

  rawNodes.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const n = entry as Record<string, unknown>;
    const rawKey = n.key ?? n.id ?? `node_${idx + 1}`;
    const key = String(rawKey).trim().slice(0, 64);
    if (!key || seenKeys.has(key)) return;
    const rawLabel = n.label ?? n.title ?? n.name ?? n.text ?? key;
    const label = String(rawLabel).trim().slice(0, 120);
    if (!label) return;
    seenKeys.add(key);
    nodes.push({
      key,
      type: normalizeNodeType(n.type),
      label,
      color: typeof n.color === 'string' ? n.color.slice(0, 32) : undefined,
    });
  });

  const edges: Array<{ fromKey: string; toKey: string; label?: string }> = [];
  for (const entry of rawEdges) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const fromKey = String(e.fromKey ?? e.from ?? e.source ?? e.fromId ?? '').trim();
    const toKey = String(e.toKey ?? e.to ?? e.target ?? e.toId ?? '').trim();
    // Drop dangling or self-loop edges so dagre layout & connectors stay valid
    if (!fromKey || !toKey || fromKey === toKey) continue;
    if (!seenKeys.has(fromKey) || !seenKeys.has(toKey)) continue;
    const labelVal = e.label ?? e.text;
    edges.push({
      fromKey,
      toKey,
      label: typeof labelVal === 'string' ? labelVal.trim().slice(0, 60) : undefined,
    });
  }

  return { nodes: nodes.slice(0, 30), edges: edges.slice(0, 60) };
}

export const diagramOutputSchema = z.preprocess(
  normalizeDiagramPayload,
  z
    .object({
      nodes: z
        .array(
          z.object({
            key: z.string().trim().min(1).max(64),
            type: z.enum(['rect', 'ellipse', 'text']).default('rect'),
            label: z.string().trim().min(1).max(120),
            color: z.string().optional(),
          }),
        )
        .min(1)
        .max(30),
      edges: z
        .array(
          z.object({
            fromKey: z.string().min(1),
            toKey: z.string().min(1),
            label: z.string().max(60).optional(),
          }),
        )
        .default([]),
    })
    .superRefine((data, ctx) => {
      const keys = new Set(data.nodes.map((n) => n.key));
      for (const edge of data.edges) {
        if (!keys.has(edge.fromKey) || !keys.has(edge.toKey)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Edge references unknown node key: ${edge.fromKey} -> ${edge.toKey}`,
          });
        }
      }
    }),
);
export type DiagramOutput = z.infer<typeof diagramOutputSchema>;

export const summaryOutputSchema = z.object({
  title: z.string().trim().min(1).max(100),
  summary: z.string().trim().min(1).max(1500),
  actionItems: z.array(z.string().trim().min(1).max(240)).max(12),
});
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;

export const critiqueOutputSchema = z.object({
  comments: z
    .array(
      z.object({
        objectId: z.string().min(1),
        severity: z.enum(['info', 'warning', 'critical']).default('warning'),
        body: z.string().trim().min(1).max(1000),
      }),
    )
    .min(1)
    .max(8),
});
export type CritiqueOutput = z.infer<typeof critiqueOutputSchema>;
