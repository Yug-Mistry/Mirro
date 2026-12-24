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

export const diagramOutputSchema = z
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
  });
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
