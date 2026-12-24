import type { BoardObject } from '@mirro/shared';

/** Finds a clean non-overlapping anchor to the right of existing board bounds (maxX + 120). */
export function findOpenRightAnchor(
  objects: BoardObject[],
  excludeIds?: Set<string>,
  defaultAnchor = { x: 100, y: 100 },
): { x: number; y: number } {
  let maxX = -Infinity;
  let minY = Infinity;

  for (const obj of objects) {
    if (excludeIds?.has(obj.id)) continue;
    maxX = Math.max(maxX, obj.x + obj.w);
    minY = Math.min(minY, obj.y);
  }

  if (!Number.isFinite(maxX)) return defaultAnchor;
  return {
    x: Math.round(maxX + 120),
    y: Number.isFinite(minY) ? Math.round(minY) : defaultAnchor.y,
  };
}
