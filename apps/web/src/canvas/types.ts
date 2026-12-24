import type { BoardObject, BoardObjectType } from '@mirro/shared';

export type Tool = 'select' | 'hand' | BoardObjectType;

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function screenToWorld(sx: number, sy: number, camera: Camera): { x: number; y: number } {
  return {
    x: (sx - camera.x) / camera.zoom,
    y: (sy - camera.y) / camera.zoom,
  };
}

export function worldToScreen(wx: number, wy: number, camera: Camera): { x: number; y: number } {
  return {
    x: wx * camera.zoom + camera.x,
    y: wy * camera.zoom + camera.y,
  };
}

export function getConnectorEndpoints(
  conn: BoardObject,
  objectsById: Map<string, BoardObject>,
): { x1: number; y1: number; x2: number; y2: number } {
  const from = conn.fromId ? objectsById.get(conn.fromId) : undefined;
  const to = conn.toId ? objectsById.get(conn.toId) : undefined;

  if (from && to) {
    return {
      x1: from.x + from.w / 2,
      y1: from.y + from.h / 2,
      x2: to.x + to.w / 2,
      y2: to.y + to.h / 2,
    };
  }
  return {
    x1: conn.x,
    y1: conn.y,
    x2: conn.x + conn.w,
    y2: conn.y + conn.h,
  };
}

export function getHandlePositions(rect: Rect): Array<{ handle: ResizeHandle; x: number; y: number }> {
  const mx = rect.x + rect.w / 2;
  const my = rect.y + rect.h / 2;
  return [
    { handle: 'nw', x: rect.x, y: rect.y },
    { handle: 'n', x: mx, y: rect.y },
    { handle: 'ne', x: rect.x + rect.w, y: rect.y },
    { handle: 'e', x: rect.x + rect.w, y: my },
    { handle: 'se', x: rect.x + rect.w, y: rect.y + rect.h },
    { handle: 's', x: mx, y: rect.y + rect.h },
    { handle: 'sw', x: rect.x, y: rect.y + rect.h },
    { handle: 'w', x: rect.x, y: my },
  ];
}
