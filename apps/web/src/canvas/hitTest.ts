import { LAYER_RANK, type BoardObject } from '@mirro/shared';
import type { SpatialIndex } from './spatialIndex';
import { getConnectorEndpoints, getHandlePositions, toLocalPoint, type ResizeHandle } from './types';

export function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestObjectAt(
  wx: number,
  wy: number,
  zoom: number,
  spatialIndex: SpatialIndex,
  objectsById: Map<string, BoardObject>,
): BoardObject | null {
  const tol = 8 / Math.max(zoom, 0.25);
  const candidates = spatialIndex.queryRect({
    x: wx - tol,
    y: wy - tol,
    w: tol * 2,
    h: tol * 2,
  });

  const hits: BoardObject[] = [];
  for (const id of candidates) {
    const obj = objectsById.get(id);
    if (!obj) continue;
    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
      if (distToSegment(wx, wy, x1, y1, x2, y2) <= tol) {
        hits.push(obj);
      }
    } else {
      const local = toLocalPoint(wx, wy, obj);
      if (
        local.x >= obj.x &&
        local.x <= obj.x + obj.w &&
        local.y >= obj.y &&
        local.y <= obj.y + obj.h
      ) {
        hits.push(obj);
      }
    }
  }

  if (hits.length === 0) return null;
  hits.sort((a, b) => {
    const layerDiff = LAYER_RANK[b.type] - LAYER_RANK[a.type];
    if (layerDiff !== 0) return layerDiff;
    const zDiff = (b.zIndex ?? 0) - (a.zIndex ?? 0);
    if (zDiff !== 0) return zDiff;
    return b.id.localeCompare(a.id);
  });
  return hits[0]!;
}

export function hitTestResizeHandleAt(
  wx: number,
  wy: number,
  zoom: number,
  selectedIds: Set<string>,
  objectsById: Map<string, BoardObject>,
): { id: string; handle: ResizeHandle } | null {
  if (selectedIds.size !== 1) return null;
  const onlyId = Array.from(selectedIds)[0]!;
  const obj = objectsById.get(onlyId);
  if (!obj || obj.type === 'connector') return null;

  const local = toLocalPoint(wx, wy, obj);
  const tol = 8 / Math.max(zoom, 0.25);
  for (const h of getHandlePositions(obj)) {
    if (Math.abs(local.x - h.x) <= tol && Math.abs(local.y - h.y) <= tol) {
      return { id: obj.id, handle: h.handle };
    }
  }
  return null;
}
