import crypto from 'node:crypto';
import dagre from '@dagrejs/dagre';
import type { CreateObjectInput } from '@mirro/shared';
import type { DiagramOutput } from '../llm/schemas.js';

export function layoutDiagram(
  diagram: DiagramOutput,
  anchor: { x: number; y: number },
): CreateObjectInput[] {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 60, ranksep: 100 });
  g.setDefaultEdgeLabel(() => ({}));

  const nodeDims = (type: 'rect' | 'ellipse' | 'text') =>
    type === 'ellipse'
      ? { w: 150, h: 90 }
      : type === 'text'
        ? { w: 180, h: 48 }
        : { w: 180, h: 86 };

  for (const node of diagram.nodes) {
    const dim = nodeDims(node.type);
    g.setNode(node.key, { width: dim.w, height: dim.h });
  }
  for (const edge of diagram.edges) {
    g.setEdge(edge.fromKey, edge.toKey);
  }

  dagre.layout(g);

  const keyToId = new Map<string, string>();
  const creates: CreateObjectInput[] = [];

  for (const node of diagram.nodes) {
    const pos = g.node(node.key) as { x: number; y: number; width: number; height: number };
    const id = crypto.randomUUID();
    keyToId.set(node.key, id);

    creates.push({
      id,
      type: node.type,
      x: Math.round(anchor.x + pos.x - pos.width / 2),
      y: Math.round(anchor.y + pos.y - pos.height / 2),
      w: pos.width,
      h: pos.height,
      text: node.label,
      color:
        node.color ??
        (node.type === 'ellipse' ? '#DBEAFE' : node.type === 'text' ? 'transparent' : '#FFFFFF'),
    });
  }

  for (const edge of diagram.edges) {
    const fromId = keyToId.get(edge.fromKey);
    const toId = keyToId.get(edge.toKey);
    if (!fromId || !toId) continue;

    creates.push({
      type: 'connector',
      x: anchor.x,
      y: anchor.y,
      w: 120,
      h: 2,
      text: edge.label ?? '',
      fromId,
      toId,
    });
  }

  return creates;
}
