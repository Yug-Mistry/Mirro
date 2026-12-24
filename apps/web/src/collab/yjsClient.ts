import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  CRDT_ORIGIN,
  DEFAULT_OBJECT_COLOR,
  DEFAULT_OBJECT_SIZE,
  WS_MESSAGE_TYPE,
  type AppEventPayload,
  type BoardObject,
  type BoardObjectType,
  type CreateObjectInput,
} from '@mirro/shared';
import { SYNC_WS_URL } from '../api/client';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface AwarenessUserState {
  user?: {
    id: string;
    name: string;
    color: string;
  };
  cursor?: {
    x: number;
    y: number;
  } | null;
  selection?: string[];
}

const CURSOR_PALETTE = [
  '#2563eb',
  '#db2777',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#dc2626',
  '#4f46e5',
];

function pickUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return CURSOR_PALETTE[Math.abs(hash) % CURSOR_PALETTE.length]!;
}

function isObjectType(v: unknown): v is BoardObjectType {
  return (
    v === 'sticky' ||
    v === 'rect' ||
    v === 'ellipse' ||
    v === 'text' ||
    v === 'connector' ||
    v === 'frame'
  );
}

export function mapToBoardObject(id: string, m: Y.Map<unknown>): BoardObject | null {
  const rawType = m.get('type');
  if (!isObjectType(rawType)) return null;

  const def = DEFAULT_OBJECT_SIZE[rawType];
  const obj: BoardObject = {
    id,
    type: rawType,
    x: typeof m.get('x') === 'number' ? (m.get('x') as number) : 0,
    y: typeof m.get('y') === 'number' ? (m.get('y') as number) : 0,
    w: typeof m.get('w') === 'number' ? (m.get('w') as number) : def.w,
    h: typeof m.get('h') === 'number' ? (m.get('h') as number) : def.h,
    text: typeof m.get('text') === 'string' ? (m.get('text') as string) : '',
  };

  const color = m.get('color');
  if (typeof color === 'string') obj.color = color;
  const zIndex = m.get('zIndex');
  if (typeof zIndex === 'number') obj.zIndex = zIndex;
  const rotation = m.get('rotation');
  if (typeof rotation === 'number') obj.rotation = rotation;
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
  const def = DEFAULT_OBJECT_SIZE[input.type];
  const m = new Y.Map<unknown>();
  m.set('id', id);
  m.set('type', input.type);
  m.set('x', input.x);
  m.set('y', input.y);
  m.set('w', input.w ?? def.w);
  m.set('h', input.h ?? def.h);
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

export interface MirroCollabCallbacks {
  onStatusChange: (status: ConnectionStatus) => void;
  onInitialSync: (objects: BoardObject[]) => void;
  onObjectsChanged: (upserted: BoardObject[], deletedIds: string[]) => void;
  onAwarenessChange: (states: Map<number, AwarenessUserState>) => void;
  onAppEvent?: (event: AppEventPayload) => void;
  onUndoStateChange: (canUndo: boolean, canRedo: boolean) => void;
}

export class MirroCollabClient {
  public readonly doc = new Y.Doc();
  public readonly objects = this.doc.getMap<Y.Map<unknown>>('objects');
  public readonly awareness = new Awareness(this.doc);
  public readonly undoManager: Y.UndoManager;
  public readonly userColor: string;

  private readonly persistence: IndexeddbPersistence;
  private ws: WebSocket | null = null;
  private destroyed = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private hasInitialSynced = false;
  private lastCursorEmit = 0;

  constructor(
    public readonly boardId: string,
    private readonly token: string,
    public readonly user: { id: string; name: string },
    private readonly callbacks: MirroCollabCallbacks,
  ) {
    this.userColor = pickUserColor(user.id);
    this.undoManager = new Y.UndoManager([this.objects], {
      trackedOrigins: new Set([CRDT_ORIGIN.LOCAL]),
      captureTimeout: 400,
    });

    const emitUndoState = () => {
      this.callbacks.onUndoStateChange(
        this.undoManager.undoStack.length > 0,
        this.undoManager.redoStack.length > 0,
      );
    };
    this.undoManager.on('stack-item-added', emitUndoState);
    this.undoManager.on('stack-item-popped', emitUndoState);
    this.undoManager.on('stack-cleared', emitUndoState);

    this.awareness.setLocalStateField('user', {
      id: user.id,
      name: user.name,
      color: this.userColor,
    });

    // Observe deep changes for incremental rbush + canvas updates
    this.objects.observeDeep((events) => {
      if (!this.hasInitialSynced) return;
      const upsertedIds = new Set<string>();
      const deletedIds = new Set<string>();

      for (const evt of events) {
        if (evt.target === this.objects) {
          evt.changes.keys.forEach((change, key) => {
            if (change.action === 'delete') {
              deletedIds.add(key);
              upsertedIds.delete(key);
            } else {
              upsertedIds.add(key);
            }
          });
        } else if (evt.path.length > 0 && typeof evt.path[0] === 'string') {
          upsertedIds.add(evt.path[0]);
        }
      }

      const upserted: BoardObject[] = [];
      for (const id of upsertedIds) {
        const m = this.objects.get(id);
        if (m) {
          const obj = mapToBoardObject(id, m);
          if (obj) upserted.push(obj);
        }
      }

      if (upserted.length > 0 || deletedIds.size > 0) {
        this.callbacks.onObjectsChanged(upserted, Array.from(deletedIds));
      }
    });

    // Outbound Yjs updates to WS
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'ws_remote' || origin === this.persistence) return;
      this.sendSyncUpdate(update);
    });

    // Outbound awareness updates to WS
    this.awareness.on(
      'update',
      (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        this.callbacks.onAwarenessChange(this.awareness.getStates() as Map<number, AwarenessUserState>);
        if (origin === 'ws_remote') return;
        const changed = [...changes.added, ...changes.updated, ...changes.removed];
        if (changed.length === 0) return;
        const encoded = encodeAwarenessUpdate(this.awareness, changed);
        this.sendAwareness(encoded);
      },
    );

    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);

    // Offline ordering: wait for IndexedDB sync BEFORE opening WebSocket
    this.persistence = new IndexeddbPersistence(`mirro-board-${boardId}`, this.doc);
    void this.persistence.whenSynced.then(() => {
      if (this.destroyed) return;
      this.flushInitialObjects();
      if (!navigator.onLine) {
        this.callbacks.onStatusChange('offline');
      } else {
        this.connectWs();
      }
    });
  }

  private flushInitialObjects(): void {
    const all: BoardObject[] = [];
    this.objects.forEach((m, id) => {
      const obj = mapToBoardObject(id, m);
      if (obj) all.push(obj);
    });
    this.hasInitialSynced = true;
    this.callbacks.onInitialSync(all);
  }

  private handleOnline = (): void => {
    if (this.destroyed) return;
    this.reconnectAttempts = 0;
    this.connectWs();
  };

  private handleOffline = (): void => {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('offline');
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  };

  private connectWs(): void {
    if (this.destroyed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.callbacks.onStatusChange(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const url = `${SYNC_WS_URL}/ws/${encodeURIComponent(this.boardId)}?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed || this.ws !== ws) return;
      this.reconnectAttempts = 0;
      this.callbacks.onStatusChange('connected');

      // Send SyncStep1 with our IndexedDB-hydrated state vector
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      ws.send(encoding.toUint8Array(encoder));

      // Send local awareness state
      const awareEncoded = encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
      this.sendAwareness(awareEncoded);
    };

    ws.onmessage = (event) => {
      if (this.destroyed || !(event.data instanceof ArrayBuffer)) return;
      const raw = new Uint8Array(event.data);
      const decoder = decoding.createDecoder(raw);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === WS_MESSAGE_TYPE.SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, this.doc, 'ws_remote');
        if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(encoder));
        }
        return;
      }

      if (messageType === WS_MESSAGE_TYPE.AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        applyAwarenessUpdate(this.awareness, update, 'ws_remote');
        return;
      }

      if (messageType === WS_MESSAGE_TYPE.APP_EVENT) {
        const bytes = decoding.readVarUint8Array(decoder);
        try {
          const text = new TextDecoder().decode(bytes);
          const payload = JSON.parse(text) as AppEventPayload;
          this.callbacks.onAppEvent?.(payload);
        } catch {
          // ignore malformed app event
        }
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.destroyed) return;
      if (!navigator.onLine) {
        this.callbacks.onStatusChange('offline');
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.callbacks.onStatusChange('reconnecting');
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 10_000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWs();
    }, delay);
  }

  private sendSyncUpdate(update: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.ws.send(encoding.toUint8Array(encoder));
  }

  private sendAwareness(update: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.AWARENESS);
    encoding.writeVarUint8Array(encoder, update);
    this.ws.send(encoding.toUint8Array(encoder));
  }

  public setCursor(worldX: number, worldY: number): void {
    const now = performance.now();
    if (now - this.lastCursorEmit < 33) return; // 30 Hz throttle
    this.lastCursorEmit = now;
    this.awareness.setLocalStateField('cursor', { x: worldX, y: worldY });
  }

  public setSelection(ids: string[]): void {
    this.awareness.setLocalStateField('selection', ids);
  }

  public getAllObjects(): BoardObject[] {
    const list: BoardObject[] = [];
    this.objects.forEach((m, id) => {
      const obj = mapToBoardObject(id, m);
      if (obj) list.push(obj);
    });
    return list;
  }

  public createObject(input: CreateObjectInput): string {
    const id = input.id ?? crypto.randomUUID();
    const zIndex = input.zIndex ?? Date.now();
    this.doc.transact(() => {
      this.objects.set(id, buildObjectMap(input, id, zIndex));
    }, CRDT_ORIGIN.LOCAL);
    this.undoManager.stopCapturing();
    return id;
  }

  public insertObjectsBatch(inputs: CreateObjectInput[]): string[] {
    const ids: string[] = [];
    this.doc.transact(() => {
      let baseZ = Date.now();
      for (const input of inputs) {
        const id = input.id ?? crypto.randomUUID();
        this.objects.set(id, buildObjectMap(input, id, baseZ++));
        ids.push(id);
      }
    }, CRDT_ORIGIN.LOCAL);
    this.undoManager.stopCapturing();
    return ids;
  }

  public updateObjectFields(id: string, fields: Record<string, string | number | null>): void {
    const target = this.objects.get(id);
    if (!target) return;
    const now = new Date().toISOString();
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(fields)) {
        if (v === null) {
          target.delete(k);
        } else {
          target.set(k, v);
        }
      }
      target.set('updatedAt', now);
    }, CRDT_ORIGIN.LOCAL);
  }

  /** Moves objects by (dx, dy) in one local tx; moving a frame also drags its children. */
  public moveObjects(ids: string[], startPositions: Map<string, { x: number; y: number }>, dx: number, dy: number): void {
    const now = new Date().toISOString();
    this.doc.transact(() => {
      for (const id of ids) {
        const start = startPositions.get(id);
        const m = this.objects.get(id);
        if (!start || !m) continue;
        m.set('x', Math.round((start.x + dx) * 10) / 10);
        m.set('y', Math.round((start.y + dy) * 10) / 10);
        m.set('updatedAt', now);
      }
    }, CRDT_ORIGIN.LOCAL);
  }

  public deleteObjects(ids: string[]): void {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    this.doc.transact(() => {
      for (const id of ids) {
        this.objects.delete(id);
      }
      // Clear orphaned parentFrameId references
      this.objects.forEach((m) => {
        const pf = m.get('parentFrameId');
        if (typeof pf === 'string' && idSet.has(pf)) {
          m.delete('parentFrameId');
        }
      });
    }, CRDT_ORIGIN.LOCAL);
    this.undoManager.stopCapturing();
  }

  public stopCapturing(): void {
    this.undoManager.stopCapturing();
  }

  public undo(): void {
    this.undoManager.undo();
  }

  public redo(): void {
    this.undoManager.redo();
  }

  public destroy(): void {
    this.destroyed = true;
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    void this.persistence.destroy();
    this.awareness.destroy();
    this.doc.destroy();
  }
}
