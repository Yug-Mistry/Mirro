import crypto from 'node:crypto';
import type { BoardObject, CreateObjectInput, PatchObjectInput } from '@mirro/shared';

const CLUSTER_COLORS = ['#F0FDF4', '#EFF6FF', '#FEFCE8', '#FDF2F8', '#F5F3FF', '#ECFEFF'];

export interface ClusterLayoutGroup {
  label: string;
  stickies: BoardObject[];
}

export function layoutClusters(
  groups: ClusterLayoutGroup[],
  anchor: { x: number; y: number },
): {
  creates: CreateObjectInput[];
  updates: Array<{ id: string; patch: PatchObjectInput }>;
} {
  const creates: CreateObjectInput[] = [];
  const updates: Array<{ id: string; patch: PatchObjectInput }> = [];

  const stickyW = 200;
  const stickyH = 150;
  const gap = 20;
  const pad = 28;
  const headerH = 44;
  const colsPerFrame = 2;
  const frameGap = 60;

  let cursorX = anchor.x;

  groups.forEach((group, groupIndex) => {
    const cols = Math.min(colsPerFrame, Math.max(1, group.stickies.length));
    const rows = Math.ceil(group.stickies.length / cols);
    const frameW = pad * 2 + cols * stickyW + (cols - 1) * gap;
    const frameH = headerH + pad + rows * stickyH + (rows - 1) * gap;
    const frameId = crypto.randomUUID();

    creates.push({
      id: frameId,
      type: 'frame',
      x: cursorX,
      y: anchor.y,
      w: frameW,
      h: frameH,
      text: group.label,
      color: CLUSTER_COLORS[groupIndex % CLUSTER_COLORS.length],
    });

    group.stickies.forEach((sticky, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      updates.push({
        id: sticky.id,
        patch: {
          x: cursorX + pad + col * (stickyW + gap),
          y: anchor.y + headerH + row * (stickyH + gap),
          parentFrameId: frameId,
        },
      });
    });

    cursorX += frameW + frameGap;
  });

  return { creates, updates };
}
