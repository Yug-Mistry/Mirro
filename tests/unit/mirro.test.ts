import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CRDT_ORIGIN,
  LAYER_RANK,
  boardObjectSchema,
  canCommentBoard,
  canEditBoard,
  canManageBoard,
  createObjectSchema,
  patchObjectSchema,
  type BoardObject,
} from '../../packages/shared/src/index.js';
import { toLocalPoint } from '../../apps/web/src/canvas/types.js';
import { layoutClusters } from '../../apps/worker/src/layout/clusterGrid.js';
import { layoutDiagram } from '../../apps/worker/src/layout/dagLayout.js';

describe('4-role RBAC capability helpers', () => {
  it('enforces owner, editor, commenter, and viewer permissions', () => {
    expect(canManageBoard('owner')).toBe(true);
    expect(canManageBoard('editor')).toBe(false);
    expect(canManageBoard('commenter')).toBe(false);
    expect(canManageBoard('viewer')).toBe(false);

    expect(canEditBoard('owner')).toBe(true);
    expect(canEditBoard('editor')).toBe(true);
    expect(canEditBoard('commenter')).toBe(false);
    expect(canEditBoard('viewer')).toBe(false);

    expect(canCommentBoard('owner')).toBe(true);
    expect(canCommentBoard('editor')).toBe(true);
    expect(canCommentBoard('commenter')).toBe(true);
    expect(canCommentBoard('viewer')).toBe(false);
  });
});

describe('Eval hook Zod schemas', () => {
  it('requires exact eval keys on boardObjectSchema', () => {
    const parsed = boardObjectSchema.safeParse({
      id: 'obj-1',
      type: 'sticky',
      x: 10,
      y: 20,
      w: 200,
      h: 160,
      text: 'Hello',
    });
    expect(parsed.success).toBe(true);
  });

  it('provides defaults for createObjectSchema and rejects empty PATCH', () => {
    const created = createObjectSchema.parse({ type: 'sticky' });
    expect(created.x).toBe(0);
    expect(created.y).toBe(0);

    expect(patchObjectSchema.safeParse({}).success).toBe(false);
    expect(patchObjectSchema.safeParse({ text: 'Updated', rotation: 45 }).success).toBe(true);
  });
});

describe('Yjs CRDT merge & per-user UndoManager isolation', () => {
  it('merges concurrent edits to different fields cleanly', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const objsA = docA.getMap<Y.Map<unknown>>('objects');

    docA.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('id', 's1');
      m.set('x', 0);
      m.set('text', 'initial');
      objsA.set('s1', m);
    }, CRDT_ORIGIN.LOCAL);

    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    const objsB = docB.getMap<Y.Map<unknown>>('objects');

    // Concurrent edits: A moves x, B edits text
    docA.transact(() => objsA.get('s1')!.set('x', 250), 'user-a');
    docB.transact(() => objsB.get('s1')!.set('text', 'updated by B'), 'user-b');

    const updateA = Y.encodeStateAsUpdate(docA);
    const updateB = Y.encodeStateAsUpdate(docB);
    Y.applyUpdate(docA, updateB);
    Y.applyUpdate(docB, updateA);

    expect(objsA.get('s1')!.get('x')).toBe(250);
    expect(objsA.get('s1')!.get('text')).toBe('updated by B');
    expect(objsB.get('s1')!.get('x')).toBe(250);
    expect(objsB.get('s1')!.get('text')).toBe('updated by B');
  });

  it('excludes peer API and AI edits from local Y.UndoManager', () => {
    const doc = new Y.Doc();
    const objects = doc.getMap<Y.Map<unknown>>('objects');
    const undoManager = new Y.UndoManager([objects], {
      trackedOrigins: new Set([CRDT_ORIGIN.LOCAL]),
      captureTimeout: 0,
    });

    // Local edit
    doc.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('text', 'local note');
      objects.set('local-1', m);
    }, CRDT_ORIGIN.LOCAL);

    // Peer REST edit and AI edit (must NOT be tracked by local undo)
    doc.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('text', 'api note');
      objects.set('api-1', m);
    }, CRDT_ORIGIN.api('user-2'));

    doc.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('text', 'ai frame');
      objects.set('ai-1', m);
    }, CRDT_ORIGIN.ai('job-99'));

    undoManager.undo();

    expect(objects.has('local-1')).toBe(false);
    expect(objects.has('api-1')).toBe(true);
    expect(objects.has('ai-1')).toBe(true);
  });

  it('supports forward-diff restore without resurrecting deleted objects', () => {
    const liveDoc = new Y.Doc();
    const liveObjects = liveDoc.getMap<Y.Map<unknown>>('objects');

    liveDoc.transact(() => {
      const a = new Y.Map<unknown>();
      a.set('text', 'v1');
      liveObjects.set('a', a);
    }, CRDT_ORIGIN.LOCAL);

    const v1Snapshot = Y.encodeStateAsUpdate(liveDoc);

    // Later edits: modify 'a' and add 'b'
    liveDoc.transact(() => {
      liveObjects.get('a')!.set('text', 'v2');
      const b = new Y.Map<unknown>();
      b.set('text', 'added later');
      liveObjects.set('b', b);
    }, CRDT_ORIGIN.LOCAL);

    // Forward-diff restore to v1Snapshot
    const targetDoc = new Y.Doc();
    Y.applyUpdate(targetDoc, v1Snapshot);
    const targetObjects = targetDoc.getMap<Y.Map<unknown>>('objects');

    liveDoc.transact(() => {
      const toDelete: string[] = [];
      liveObjects.forEach((_v, id) => {
        if (!targetObjects.has(id)) toDelete.push(id);
      });
      for (const id of toDelete) liveObjects.delete(id);

      targetObjects.forEach((tMap, id) => {
        const lMap = liveObjects.get(id)!;
        tMap.forEach((val, k) => {
          if (lMap.get(k) !== val) lMap.set(k, val);
        });
      });
    }, CRDT_ORIGIN.restore('snap-v1'));

    expect(liveObjects.get('a')!.get('text')).toBe('v1');
    expect(liveObjects.has('b')).toBe(false);
  });
});

describe('Geometry & layout helpers', () => {
  it('transforms rotated world coordinates into unrotated local space', () => {
    const obj: BoardObject = {
      id: 'r1',
      type: 'rect',
      x: 100,
      y: 100,
      w: 200,
      h: 100,
      text: '',
      rotation: 90,
    };
    // Center (200, 150) remains invariant
    const center = toLocalPoint(200, 150, obj);
    expect(center.x).toBeCloseTo(200);
    expect(center.y).toBeCloseTo(150);

    // Point 80px above center in world space maps to left side inside unrotated rect
    const topWorld = toLocalPoint(200, 70, obj);
    expect(topWorld.x).toBeCloseTo(120);
    expect(topWorld.y).toBeCloseTo(150);
  });

  it('orders layers frames < connectors < shapes', () => {
    expect(LAYER_RANK.frame).toBeLessThan(LAYER_RANK.connector);
    expect(LAYER_RANK.connector).toBeLessThan(LAYER_RANK.sticky);
  });

  it('lays out cluster frames side-by-side without overlap', () => {
    const stickies: BoardObject[] = [
      { id: '1', type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'A' },
      { id: '2', type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'B' },
    ];
    const { creates, updates } = layoutClusters(
      [
        { label: 'Theme 1', stickies: [stickies[0]!] },
        { label: 'Theme 2', stickies: [stickies[1]!] },
      ],
      { x: 500, y: 100 },
    );

    expect(creates).toHaveLength(2);
    expect(updates).toHaveLength(2);
    expect(creates[1]!.x).toBeGreaterThan(creates[0]!.x + (creates[0]!.w ?? 0));
  });

  it('lays out text-to-diagram DAG nodes without missing connectors', () => {
    const creates = layoutDiagram(
      {
        nodes: [
          { key: 'a', type: 'ellipse', label: 'Client' },
          { key: 'b', type: 'rect', label: 'API' },
        ],
        edges: [{ fromKey: 'a', toKey: 'b', label: 'HTTPS' }],
      },
      { x: 100, y: 100 },
    );

    const nodes = creates.filter((c) => c.type !== 'connector');
    const edges = creates.filter((c) => c.type === 'connector');
    expect(nodes).toHaveLength(2);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.fromId).toBe(nodes[0]!.id);
    expect(edges[0]!.toId).toBe(nodes[1]!.id);
  });
});
