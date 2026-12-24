import RBush from 'rbush';
import type { BoardObject } from '@mirro/shared';
import type { Rect } from './types';

interface SpatialItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

const PAD = 16;

function toSpatialItem(obj: BoardObject): SpatialItem {
  const x1 = obj.x;
  const y1 = obj.y;
  const x2 = obj.x + obj.w;
  const y2 = obj.y + obj.h;
  return {
    minX: Math.min(x1, x2) - PAD,
    minY: Math.min(y1, y2) - PAD,
    maxX: Math.max(x1, x2) + PAD,
    maxY: Math.max(y1, y2) + PAD,
    id: obj.id,
  };
}

export class SpatialIndex {
  private readonly tree = new RBush<SpatialItem>();
  private readonly itemsById = new Map<string, SpatialItem>();

  /** Bulk-loads all objects in one pass on initial sync (critical for 2,000-object load). */
  public loadAll(objects: BoardObject[]): void {
    this.tree.clear();
    this.itemsById.clear();
    const items = objects.map(toSpatialItem);
    for (const item of items) {
      this.itemsById.set(item.id, item);
    }
    this.tree.load(items);
  }

  public upsert(obj: BoardObject): void {
    const prev = this.itemsById.get(obj.id);
    if (prev) {
      this.tree.remove(prev);
    }
    const next = toSpatialItem(obj);
    this.itemsById.set(obj.id, next);
    this.tree.insert(next);
  }

  public remove(id: string): void {
    const prev = this.itemsById.get(id);
    if (prev) {
      this.tree.remove(prev);
      this.itemsById.delete(id);
    }
  }

  public queryRect(rect: Rect): string[] {
    const hits = this.tree.search({
      minX: rect.x,
      minY: rect.y,
      maxX: rect.x + rect.w,
      maxY: rect.y + rect.h,
    });
    return hits.map((h) => h.id);
  }

  public clear(): void {
    this.tree.clear();
    this.itemsById.clear();
  }
}
