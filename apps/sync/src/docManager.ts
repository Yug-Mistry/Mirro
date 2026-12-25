import crypto from 'node:crypto';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { WebSocket } from 'ws';
import {
  CRDT_ORIGIN,
  DEFAULT_OBJECT_COLOR,
  DEFAULT_OBJECT_SIZE,
  LAYER_RANK,
  WS_MESSAGE_TYPE,
  type AppEventPayload,
  type BoardObject,
  type BoardObjectType,
  type BoardRole,
  type CreateObjectInput,
  type PatchObjectInput,
} from '@mirro/shared';
import { pool } from './db.js';
import { env } from './env.js';
import type { RedisBridge } from './redisBridge.js';

export interface ClientConnection {
  socket: WebSocket;
  userId: string;
  role: BoardRole;
  controlledClientIds: Set<number>;
}

export interface ManagedBoard {
  boardId: string;
  doc: Y.Doc;
  objects: Y.Map<Y.Map<unknown>>;
  awareness: Awareness;
  connections: Set<ClientConnection>;
  updatesSinceCompact: number;
  compacting: boolean;
  pendingPersist: Promise<void>[];
}

export interface UndoManifestMutatedEntry {
  id: string;
  prev_fields: Record<string, unknown>; // null sentinel means key was absent
  post_fields: Record<string, unknown>;
}

export interface UndoManifest {
  created_ids: string[];
  mutated: UndoManifestMutatedEntry[];
}

export interface AiCommitInput {
  jobId: string;
  actorId: string;
  creates: CreateObjectInput[];
  updates: Array<{ id: string; patch: PatchObjectInput }>;
}

const ABSENT_KEY = '__MIRRO_ABSENT__';

function isValidObjectType(val: unknown): val is BoardObjectType {
  return (
    val === 'sticky' ||
    val === 'rect' ||
    val === 'ellipse' ||
    val === 'text' ||
    val === 'connector' ||
    val === 'frame'
  );
}

function readObjectMap(id: string, m: Y.Map<unknown>): BoardObject | null {
  const rawType = m.get('type');
  if (!isValidObjectType(rawType)) return null;

  const size = DEFAULT_OBJECT_SIZE[rawType];
  const x = typeof m.get('x') === 'number' && Number.isFinite(m.get('x')) ? (m.get('x') as number) : 0;
  const y = typeof m.get('y') === 'number' && Number.isFinite(m.get('y')) ? (m.get('y') as number) : 0;
  const w = typeof m.get('w') === 'number' && Number.isFinite(m.get('w')) ? (m.get('w') as number) : size.w;
  const h = typeof m.get('h') === 'number' && Number.isFinite(m.get('h')) ? (m.get('h') as number) : size.h;
  const text = typeof m.get('text') === 'string' ? (m.get('text') as string) : '';

  const obj: BoardObject = { id, type: rawType, x, y, w, h, text };

  const color = m.get('color');
  if (typeof color === 'string') obj.color = color;
  const zIndex = m.get('zIndex');
  if (typeof zIndex === 'number' && Number.isFinite(zIndex)) obj.zIndex = zIndex;
  const rotation = m.get('rotation');
  if (typeof rotation === 'number' && Number.isFinite(rotation)) obj.rotation = rotation;
  const parentFrameId = m.get('parentFrameId');
  if (typeof parentFrameId === 'string') obj.parentFrameId = parentFrameId;
  const fromId = m.get('fromId');
  if (typeof fromId === 'string') obj.fromId = fromId;
  const toId = m.get('toId');
  if (typeof toId === 'string') obj.toId = toId;
  const createdAt = m.get('createdAt');
  if (typeof createdAt === 'string') obj.createdAt = createdAt;
  const updatedAt = m.get('updatedAt');
  if (typeof updatedAt === 'string') obj.updatedAt = updatedAt;

  return obj;
}

function buildObjectMap(input: CreateObjectInput, id: string, zIndex: number): Y.Map<unknown> {
  const now = new Date().toISOString();
  const size = DEFAULT_OBJECT_SIZE[input.type];
  const m = new Y.Map<unknown>();
  m.set('id', id);
  m.set('type', input.type);
  m.set('x', input.x);
  m.set('y', input.y);
  m.set('w', input.w ?? size.w);
  m.set('h', input.h ?? size.h);
  m.set('text', input.text ?? '');
  m.set('color', input.color ?? DEFAULT_OBJECT_COLOR[input.type]);
  m.set('zIndex', input.zIndex ?? zIndex);
  if (typeof input.rotation === 'number') m.set('rotation', input.rotation);
  if (input.parentFrameId) m.set('parentFrameId', input.parentFrameId);
  if (input.fromId) m.set('fromId', input.fromId);
  if (input.toId) m.set('toId', input.toId);
  m.set('createdAt', now);
  m.set('updatedAt', now);
  return m;
}

export class DocManager {
  private readonly boards = new Map<string, ManagedBoard>();
  private readonly loadingPromises = new Map<string, Promise<ManagedBoard>>();
  private readonly coldLoadBuffers = new Map<string, Uint8Array[]>();

  constructor(private readonly redis: RedisBridge) {
    this.redis.setHandlers({
      onDoc: (boardId, update) => this.handleRemoteDocUpdate(boardId, update),
      onAwareness: (boardId, update) => this.handleRemoteAwarenessUpdate(boardId, update),
      onEvent: (boardId, event) => this.broadcastAppEventLocal(boardId, event),
      onRoleChange: (boardId, userId, role) => this.applyRoleChangeLocal(boardId, userId, role),
    });
  }

  public async getOrLoadBoard(boardId: string): Promise<ManagedBoard> {
    const existing = this.boards.get(boardId);
    if (existing) return existing;

    const inflight = this.loadingPromises.get(boardId);
    if (inflight) return inflight;

    const promise = this.loadBoardInternal(boardId).finally(() => {
      this.loadingPromises.delete(boardId);
      this.coldLoadBuffers.delete(boardId);
    });
    this.loadingPromises.set(boardId, promise);
    return promise;
  }

  private async loadBoardInternal(boardId: string): Promise<ManagedBoard> {
    // Cold-load race guard: subscribe BEFORE querying Postgres and buffer incoming deltas.
    const buffer: Uint8Array[] = [];
    this.coldLoadBuffers.set(boardId, buffer);
    await this.redis.subscribeBoard(boardId);

    const doc = new Y.Doc();
    const objects = doc.getMap<Y.Map<unknown>>('objects');

    // Load latest snapshot
    const snapRes = await pool.query<{ watermark_update_id: string; state_bytes: Buffer }>(
      `SELECT watermark_update_id::text, state_bytes
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY watermark_update_id DESC, created_at DESC
       LIMIT 1`,
      [boardId],
    );

    let watermark = 0n;
    if (snapRes.rows[0]) {
      watermark = BigInt(snapRes.rows[0].watermark_update_id);
      Y.applyUpdate(doc, new Uint8Array(snapRes.rows[0].state_bytes), 'db_load');
    }

    // Load incremental updates newer than the snapshot watermark
    const updRes = await pool.query<{ update_bytes: Buffer }>(
      `SELECT update_bytes
       FROM board_updates
       WHERE board_id = $1 AND id > $2
       ORDER BY id ASC`,
      [boardId, watermark.toString()],
    );

    if (updRes.rows.length > 0) {
      const merged = Y.mergeUpdates(updRes.rows.map((r) => new Uint8Array(r.update_bytes)));
      Y.applyUpdate(doc, merged, 'db_load');
    }

    // Drain any Redis deltas that arrived mid-load (idempotent in Yjs)
    // and clear buffer synchronously BEFORE registering in this.boards to avoid microtask drops.
    for (const remoteUpdate of buffer) {
      Y.applyUpdate(doc, remoteUpdate, CRDT_ORIGIN.REDIS);
    }
    this.coldLoadBuffers.delete(boardId);

    const awareness = new Awareness(doc);
    const board: ManagedBoard = {
      boardId,
      doc,
      objects,
      awareness,
      connections: new Set(),
      updatesSinceCompact: updRes.rows.length,
      compacting: false,
      pendingPersist: [],
    };

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'db_load') return;

      // Always broadcast local & remote updates to local WS clients
      this.broadcastSyncUpdateLocal(board, update);

      // Echo-loop guard: do NOT re-persist or re-publish updates received from Redis
      if (origin === CRDT_ORIGIN.REDIS) return;

      const originStr = typeof origin === 'string' ? origin : 'ws';
      const persistTask = this.persistAndPublishUpdate(board, update, originStr);
      board.pendingPersist.push(persistTask);
      void persistTask.finally(() => {
        const idx = board.pendingPersist.indexOf(persistTask);
        if (idx >= 0) board.pendingPersist.splice(idx, 1);
      });
    });

    awareness.on(
      'update',
      (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changed = [...changes.added, ...changes.updated, ...changes.removed];
        if (changed.length === 0) return;
        const encoded = encodeAwarenessUpdate(awareness, changed);
        this.broadcastAwarenessLocal(board, encoded);

        if (origin !== CRDT_ORIGIN.REDIS) {
          void this.redis.publishAwareness(board.boardId, encoded).catch((err) => {
            console.error('Failed to publish awareness:', err);
          });
        }
      },
    );

    this.boards.set(boardId, board);
    return board;
  }

  private async persistAndPublishUpdate(
    board: ManagedBoard,
    update: Uint8Array,
    origin: string,
  ): Promise<void> {
    try {
      await pool.query(
        'INSERT INTO board_updates (board_id, origin, update_bytes) VALUES ($1, $2, $3)',
        [board.boardId, origin, Buffer.from(update)],
      );
      await this.redis.publishDocUpdate(board.boardId, update);
      board.updatesSinceCompact += 1;

      if (board.updatesSinceCompact >= env.COMPACT_AFTER_UPDATES && !board.compacting) {
        void this.compactBoard(board.boardId);
      }
    } catch (err) {
      console.error(`Failed to persist/publish update for board ${board.boardId}:`, err);
    }
  }

  private handleRemoteDocUpdate(boardId: string, update: Uint8Array): void {
    const buffer = this.coldLoadBuffers.get(boardId);
    if (buffer) {
      buffer.push(update);
      return;
    }
    const board = this.boards.get(boardId);
    if (!board) return;
    Y.applyUpdate(board.doc, update, CRDT_ORIGIN.REDIS);
  }

  private handleRemoteAwarenessUpdate(boardId: string, update: Uint8Array): void {
    const board = this.boards.get(boardId);
    if (!board) return;
    applyAwarenessUpdate(board.awareness, update, CRDT_ORIGIN.REDIS);
  }

  private broadcastSyncUpdateLocal(board: ManagedBoard, update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const frame = encoding.toUint8Array(encoder);

    for (const conn of board.connections) {
      if (conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.send(frame);
      }
    }
  }

  private broadcastAwarenessLocal(board: ManagedBoard, update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.AWARENESS);
    encoding.writeVarUint8Array(encoder, update);
    const frame = encoding.toUint8Array(encoder);

    for (const conn of board.connections) {
      if (conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.send(frame);
      }
    }
  }

  public broadcastAppEventLocal(boardId: string, event: AppEventPayload): void {
    const board = this.boards.get(boardId);
    if (!board) return;

    const jsonBytes = Buffer.from(JSON.stringify(event), 'utf8');
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.APP_EVENT);
    encoding.writeVarUint8Array(encoder, new Uint8Array(jsonBytes));
    const frame = encoding.toUint8Array(encoder);

    for (const conn of board.connections) {
      if (conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.send(frame);
      }
    }
  }

  public async emitAppEvent(boardId: string, event: AppEventPayload): Promise<void> {
    this.broadcastAppEventLocal(boardId, event);
    await this.redis.publishAppEvent(boardId, event);
  }

  /** Serializes live objects sorted deterministically by (layerRank, zIndex, id). */
  public async getObjects(boardId: string): Promise<BoardObject[]> {
    const board = await this.getOrLoadBoard(boardId);
    const list: BoardObject[] = [];

    board.objects.forEach((value, key) => {
      const obj = readObjectMap(key, value);
      if (obj) list.push(obj);
    });

    list.sort((a, b) => {
      const layerDiff = LAYER_RANK[a.type] - LAYER_RANK[b.type];
      if (layerDiff !== 0) return layerDiff;
      const zDiff = (a.zIndex ?? 0) - (b.zIndex ?? 0);
      if (zDiff !== 0) return zDiff;
      return a.id.localeCompare(b.id);
    });

    return list;
  }

  public async createObject(
    boardId: string,
    input: CreateObjectInput,
    origin: string,
  ): Promise<{ id: string }> {
    const board = await this.getOrLoadBoard(boardId);
    const id = input.id ?? crypto.randomUUID();
    const zIndex = input.zIndex ?? Date.now();

    board.doc.transact(() => {
      board.objects.set(id, buildObjectMap(input, id, zIndex));
    }, origin);

    return { id };
  }

  public async patchObject(
    boardId: string,
    objectId: string,
    patch: PatchObjectInput,
    origin: string,
  ): Promise<boolean> {
    const board = await this.getOrLoadBoard(boardId);
    const target = board.objects.get(objectId);
    if (!target) return false;

    const now = new Date().toISOString();
    board.doc.transact(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (v === null) {
          target.delete(k);
        } else {
          target.set(k, v);
        }
      }
      target.set('updatedAt', now);
    }, origin);

    return true;
  }

  public async deleteObject(
    boardId: string,
    objectId: string,
    origin: string,
  ): Promise<boolean> {
    const board = await this.getOrLoadBoard(boardId);
    if (!board.objects.has(objectId)) return false;

    board.doc.transact(() => {
      board.objects.delete(objectId);
      // Clean up orphaned parentFrameId references
      board.objects.forEach((m) => {
        if (m.get('parentFrameId') === objectId) {
          m.delete('parentFrameId');
        }
      });
    }, origin);

    return true;
  }

  public async clearBoard(boardId: string, origin: string): Promise<{ cleared: number }> {
    const board = await this.getOrLoadBoard(boardId);
    const keys: string[] = [];
    board.objects.forEach((_val, key) => keys.push(key));
    if (keys.length === 0) return { cleared: 0 };

    board.doc.transact(() => {
      for (const key of keys) {
        board.objects.delete(key);
      }
    }, origin);

    return { cleared: keys.length };
  }

  /**
   * Commit-time AI batch writer:
   * - Skips updates to objects deleted while the LLM ran
   * - Records live prev_fields + post_fields into ai_batches.undo_manifest
   * - Applies all creates and updates in ONE atomic Yjs transaction tagged ai:<jobId>
   */
  public async commitAiBatch(
    boardId: string,
    input: AiCommitInput,
  ): Promise<{ created_ids: string[]; updated_ids: string[]; skipped_ids: string[] }> {
    // Idempotency guard: if this jobId already committed, do not duplicate CRDT objects on retry.
    const existingBatch = await pool.query<{ undo_manifest: UndoManifest }>(
      'SELECT undo_manifest FROM ai_batches WHERE job_id = $1 AND board_id = $2 LIMIT 1',
      [input.jobId, boardId],
    );
    if (existingBatch.rows[0]) {
      const m = existingBatch.rows[0].undo_manifest;
      return {
        created_ids: m.created_ids,
        updated_ids: m.mutated.map((e) => e.id),
        skipped_ids: [],
      };
    }

    const board = await this.getOrLoadBoard(boardId);
    const createdIds: string[] = [];
    const updatedIds: string[] = [];
    const skippedIds: string[] = [];
    const mutated: UndoManifestMutatedEntry[] = [];
    const originTag = CRDT_ORIGIN.ai(input.jobId);
    const now = new Date().toISOString();

    board.doc.transact(() => {
      let baseZ = Date.now();
      for (const create of input.creates) {
        const id = create.id ?? crypto.randomUUID();
        board.objects.set(id, buildObjectMap(create, id, baseZ++));
        createdIds.push(id);
      }

      for (const upd of input.updates) {
        const target = board.objects.get(upd.id);
        if (!target) {
          skippedIds.push(upd.id);
          continue;
        }

        const prevFields: Record<string, unknown> = {};
        const postFields: Record<string, unknown> = {};

        for (const [k, v] of Object.entries(upd.patch)) {
          if (v === undefined) continue;
          const hadKey = target.has(k);
          prevFields[k] = hadKey ? target.get(k) : ABSENT_KEY;
          if (v === null) {
            target.delete(k);
            postFields[k] = ABSENT_KEY;
          } else {
            target.set(k, v);
            postFields[k] = v;
          }
        }

        if (Object.keys(postFields).length > 0) {
          target.set('updatedAt', now);
          mutated.push({ id: upd.id, prev_fields: prevFields, post_fields: postFields });
          updatedIds.push(upd.id);
        }
      }
    }, originTag);

    const manifest: UndoManifest = { created_ids: createdIds, mutated };
    await pool.query(
      `INSERT INTO ai_batches (job_id, board_id, origin_tag, undo_manifest)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [input.jobId, boardId, originTag, JSON.stringify(manifest)],
    );

    return { created_ids: createdIds, updated_ids: updatedIds, skipped_ids: skippedIds };
  }

  /**
   * Idempotent collaborative AI undo:
   * - Guarded by WHERE undone_at IS NULL
   * - Reverts each mutated field ONLY if current live value still equals post_fields
   */
  public async undoAiBatch(
    boardId: string,
    jobId: string,
    actorId: string,
  ): Promise<{ undone: boolean; alreadyUndone?: boolean; notFound?: boolean }> {
    const claim = await pool.query<{ undo_manifest: UndoManifest }>(
      `UPDATE ai_batches
       SET undone_at = now(), undone_by = $3
       WHERE job_id = $1 AND board_id = $2 AND undone_at IS NULL
       RETURNING undo_manifest`,
      [jobId, boardId, actorId],
    );

    if (claim.rows.length === 0) {
      const exists = await pool.query(
        'SELECT 1 FROM ai_batches WHERE job_id = $1 AND board_id = $2 LIMIT 1',
        [jobId, boardId],
      );
      if (exists.rows.length === 0) return { undone: false, notFound: true };
      return { undone: false, alreadyUndone: true };
    }

    const manifest = claim.rows[0]!.undo_manifest;
    const board = await this.getOrLoadBoard(boardId);
    const originTag = CRDT_ORIGIN.aiUndo(jobId);

    board.doc.transact(() => {
      const deletedSet = new Set(manifest.created_ids);
      for (const id of manifest.created_ids) {
        board.objects.delete(id);
      }
      if (deletedSet.size > 0) {
        board.objects.forEach((m) => {
          const pf = m.get('parentFrameId');
          if (typeof pf === 'string' && deletedSet.has(pf)) {
            m.delete('parentFrameId');
          }
        });
      }

      for (const entry of manifest.mutated) {
        const target = board.objects.get(entry.id);
        if (!target) continue;

        let revertedCount = 0;
        for (const [k, postVal] of Object.entries(entry.post_fields)) {
          const currentVal = target.has(k) ? target.get(k) : ABSENT_KEY;
          // Preserve subsequent manual edits made after the AI run
          if (currentVal !== postVal) continue;

          const prevVal = entry.prev_fields[k];
          if (prevVal === ABSENT_KEY || prevVal === undefined) {
            target.delete(k);
          } else {
            target.set(k, prevVal);
          }
          revertedCount += 1;
        }
        if (revertedCount > 0) {
          target.set('updatedAt', new Date().toISOString());
        }
      }
    }, originTag);

    await pool.query(
      `UPDATE ai_jobs SET status = 'UNDONE', updated_at = now() WHERE id = $1 AND board_id = $2`,
      [jobId, boardId],
    );

    await this.emitAppEvent(boardId, {
      type: 'ai_undone',
      boardId,
      jobId,
      status: 'UNDONE',
    });

    return { undone: true };
  }

  public async getSnapshotObjects(snapshotId: string): Promise<BoardObject[] | null> {
    const snapRes = await pool.query<{ state_bytes: Buffer }>(
      'SELECT state_bytes FROM board_snapshots WHERE id = $1 LIMIT 1',
      [snapshotId],
    );
    if (!snapRes.rows[0]) return null;

    const tempDoc = new Y.Doc();
    Y.applyUpdate(tempDoc, new Uint8Array(snapRes.rows[0].state_bytes));
    const tempObjects = tempDoc.getMap<Y.Map<unknown>>('objects');

    const list: BoardObject[] = [];
    tempObjects.forEach((value, key) => {
      const obj = readObjectMap(key, value);
      if (obj) list.push(obj);
    });
    return list;
  }

  /**
   * Forward-diff snapshot restore (never re-applies raw old snapshot bytes).
   */
  public async restoreSnapshot(
    boardId: string,
    snapshotId: string,
    origin: string,
  ): Promise<{ restored: boolean; notFound?: boolean }> {
    const snapRes = await pool.query<{ state_bytes: Buffer }>(
      'SELECT state_bytes FROM board_snapshots WHERE id = $1 AND board_id = $2 LIMIT 1',
      [snapshotId, boardId],
    );
    if (!snapRes.rows[0]) return { restored: false, notFound: true };

    const targetDoc = new Y.Doc();
    Y.applyUpdate(targetDoc, new Uint8Array(snapRes.rows[0].state_bytes));
    const targetObjects = targetDoc.getMap<Y.Map<unknown>>('objects');

    const board = await this.getOrLoadBoard(boardId);
    board.doc.transact(() => {
      // 1. Delete objects added after the target snapshot
      const toDelete: string[] = [];
      board.objects.forEach((_val, id) => {
        if (!targetObjects.has(id)) toDelete.push(id);
      });
      for (const id of toDelete) {
        board.objects.delete(id);
      }

      // 2. Recreate missing objects or diff fields on existing objects
      targetObjects.forEach((targetMap, id) => {
        const liveMap = board.objects.get(id);
        if (!liveMap) {
          const clone = new Y.Map<unknown>();
          targetMap.forEach((val, key) => clone.set(key, val));
          board.objects.set(id, clone);
          return;
        }

        // Remove keys absent in target
        const keysToRemove: string[] = [];
        liveMap.forEach((_val, key) => {
          if (!targetMap.has(key)) keysToRemove.push(key);
        });
        for (const key of keysToRemove) {
          liveMap.delete(key);
        }

        // Set keys that changed
        targetMap.forEach((val, key) => {
          if (liveMap.get(key) !== val) {
            liveMap.set(key, val);
          }
        });
      });
    }, origin);

    return { restored: true };
  }

  /**
   * Manual named version checkpoint shown in Version History UI.
   */
  public async createNamedSnapshot(
    boardId: string,
    label: string,
    createdBy: string,
  ): Promise<{ id: string; label: string; created_at: string }> {
    const board = await this.getOrLoadBoard(boardId);
    await Promise.allSettled(board.pendingPersist);

    const maxRes = await pool.query<{ max_id: string }>(
      `SELECT GREATEST(
         COALESCE((SELECT MAX(id) FROM board_updates WHERE board_id = $1), 0),
         COALESCE((SELECT MAX(watermark_update_id) FROM board_snapshots WHERE board_id = $1), 0)
       )::text AS max_id`,
      [boardId],
    );
    const watermark = BigInt(maxRes.rows[0]?.max_id ?? '0');
    const stateBytes = Buffer.from(Y.encodeStateAsUpdate(board.doc));

    const ins = await pool.query<{ id: string; label: string; created_at: string }>(
      `INSERT INTO board_snapshots (board_id, watermark_update_id, label, is_version, state_bytes, created_by)
       VALUES ($1, $2, $3, true, $4, $5)
       RETURNING id, label, created_at`,
      [boardId, watermark.toString(), label, stateBytes, createdBy],
    );
    return ins.rows[0]!;
  }

  /**
   * Multi-node safe compaction using BIGSERIAL watermark under Redis distributed lock.
   * Only deletes rows with id <= maxId merged into the new snapshot.
   */
  public async compactBoard(boardId: string): Promise<boolean> {
    const board = this.boards.get(boardId);
    if (!board || board.compacting) return false;

    board.compacting = true;
    try {
      const result = await this.redis.withLock(`lock:compact:${boardId}`, 15_000, async () => {
        const snapRes = await pool.query<{ watermark_update_id: string; state_bytes: Buffer }>(
          `SELECT watermark_update_id::text, state_bytes
           FROM board_snapshots
           WHERE board_id = $1
           ORDER BY watermark_update_id DESC, created_at DESC
           LIMIT 1`,
          [boardId],
        );

        let watermark = 0n;
        const tempDoc = new Y.Doc();
        if (snapRes.rows[0]) {
          watermark = BigInt(snapRes.rows[0].watermark_update_id);
          Y.applyUpdate(tempDoc, new Uint8Array(snapRes.rows[0].state_bytes));
        }

        // Settlement window protects against BIGSERIAL MVCC out-of-order commits
        const updRes = await pool.query<{ id: string; update_bytes: Buffer }>(
          `SELECT id::text, update_bytes
           FROM board_updates
           WHERE board_id = $1 AND id > $2 AND created_at < now() - interval '5 seconds'
           ORDER BY id ASC`,
          [boardId, watermark.toString()],
        );

        if (updRes.rows.length === 0) return false;

        const maxId = BigInt(updRes.rows[updRes.rows.length - 1]!.id);
        const merged = Y.mergeUpdates(updRes.rows.map((r) => new Uint8Array(r.update_bytes)));
        Y.applyUpdate(tempDoc, merged);

        const stateBytes = Buffer.from(Y.encodeStateAsUpdate(tempDoc));
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(
            `INSERT INTO board_snapshots (board_id, watermark_update_id, is_version, state_bytes)
             VALUES ($1, $2, false, $3)`,
            [boardId, maxId.toString(), stateBytes],
          );
          await client.query(
            'DELETE FROM board_updates WHERE board_id = $1 AND id <= $2',
            [boardId, maxId.toString()],
          );
          // Prune superseded auto-compaction snapshots while keeping manual named versions
          await client.query(
            `DELETE FROM board_snapshots
             WHERE board_id = $1 AND is_version = false AND watermark_update_id < $2`,
            [boardId, maxId.toString()],
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }

        board.updatesSinceCompact = 0;
        return true;
      });
      return result === true;
    } catch (err) {
      console.error(`Compaction failed for board ${boardId}:`, err);
      return false;
    } finally {
      board.compacting = false;
    }
  }

  private applyRoleChangeLocal(
    boardId: string,
    userId: string,
    newRole: BoardRole | null,
  ): void {
    const board = this.boards.get(boardId);
    if (!board) return;
    for (const conn of board.connections) {
      if (conn.userId !== userId) continue;
      if (newRole === null) {
        conn.socket.close(1008, 'Access revoked');
      } else {
        conn.role = newRole;
      }
    }
  }

  public async applyRoleChange(
    boardId: string,
    userId: string,
    newRole: BoardRole | null,
  ): Promise<void> {
    this.applyRoleChangeLocal(boardId, userId, newRole);
    await this.redis.publishRoleChange(boardId, userId, newRole);
  }

  public async flushAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const board of this.boards.values()) {
      tasks.push(...board.pendingPersist);
      for (const conn of board.connections) {
        conn.socket.close(1001, 'Server shutting down');
      }
      board.connections.clear();
    }
    await Promise.allSettled(tasks);
  }
}
