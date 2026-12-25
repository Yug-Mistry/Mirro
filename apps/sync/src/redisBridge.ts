import crypto from 'node:crypto';
import Redis from 'ioredis';
import type { AppEventPayload, BoardRole } from '@mirro/shared';
import { env } from './env.js';

export interface RedisDocMessage {
  originNodeId: string;
  boardId: string;
  updateBase64: string;
}

export interface RedisAwarenessMessage {
  originNodeId: string;
  boardId: string;
  updateBase64: string;
}

export interface RedisAppEventMessage {
  originNodeId: string;
  boardId: string;
  event: AppEventPayload;
}

export interface RedisRoleChangeMessage {
  originNodeId: string;
  boardId: string;
  userId: string;
  role: BoardRole | null;
}

export type DocMessageHandler = (boardId: string, update: Uint8Array) => void;
export type AwarenessMessageHandler = (boardId: string, update: Uint8Array) => void;
export type AppEventHandler = (boardId: string, event: AppEventPayload) => void;
export type RoleChangeHandler = (boardId: string, userId: string, role: BoardRole | null) => void;

export const docChannel = (boardId: string) => `board:${boardId}:doc`;
export const awarenessChannel = (boardId: string) => `board:${boardId}:awareness`;
export const eventsChannel = (boardId: string) => `board:${boardId}:events`;
export const roleChannel = (boardId: string) => `board:${boardId}:roles`;

export class RedisBridge {
  public readonly originNodeId = crypto.randomUUID();
  public readonly pub: Redis;
  public readonly sub: Redis;
  private readonly subscribedBoards = new Set<string>();
  private onDoc?: DocMessageHandler;
  private onAwareness?: AwarenessMessageHandler;
  private onEvent?: AppEventHandler;
  private onRoleChange?: RoleChangeHandler;

  constructor() {
    this.pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
    this.sub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

    this.sub.on('message', (channel: string, raw: string) => {
      try {
        if (channel.endsWith(':doc')) {
          const msg = JSON.parse(raw) as RedisDocMessage;
          if (msg.originNodeId === this.originNodeId) return;
          const bytes = new Uint8Array(Buffer.from(msg.updateBase64, 'base64'));
          this.onDoc?.(msg.boardId, bytes);
        } else if (channel.endsWith(':awareness')) {
          const msg = JSON.parse(raw) as RedisAwarenessMessage;
          if (msg.originNodeId === this.originNodeId) return;
          const bytes = new Uint8Array(Buffer.from(msg.updateBase64, 'base64'));
          this.onAwareness?.(msg.boardId, bytes);
        } else if (channel.endsWith(':events')) {
          const msg = JSON.parse(raw) as RedisAppEventMessage;
          if (msg.originNodeId === this.originNodeId) return;
          this.onEvent?.(msg.boardId, msg.event);
        } else if (channel.endsWith(':roles')) {
          const msg = JSON.parse(raw) as RedisRoleChangeMessage;
          if (msg.originNodeId === this.originNodeId) return;
          this.onRoleChange?.(msg.boardId, msg.userId, msg.role);
        }
      } catch (err) {
        console.error('RedisBridge failed to parse pub/sub message:', err);
      }
    });
  }

  public setHandlers(handlers: {
    onDoc: DocMessageHandler;
    onAwareness: AwarenessMessageHandler;
    onEvent: AppEventHandler;
    onRoleChange: RoleChangeHandler;
  }): void {
    this.onDoc = handlers.onDoc;
    this.onAwareness = handlers.onAwareness;
    this.onEvent = handlers.onEvent;
    this.onRoleChange = handlers.onRoleChange;
  }

  public async subscribeBoard(boardId: string): Promise<void> {
    if (this.subscribedBoards.has(boardId)) return;
    await this.sub.subscribe(
      docChannel(boardId),
      awarenessChannel(boardId),
      eventsChannel(boardId),
      roleChannel(boardId),
    );
    this.subscribedBoards.add(boardId);
  }

  public async unsubscribeBoard(boardId: string): Promise<void> {
    if (!this.subscribedBoards.has(boardId)) return;
    await this.sub.unsubscribe(
      docChannel(boardId),
      awarenessChannel(boardId),
      eventsChannel(boardId),
      roleChannel(boardId),
    );
    this.subscribedBoards.delete(boardId);
  }

  public async publishDocUpdate(boardId: string, update: Uint8Array): Promise<void> {
    const payload: RedisDocMessage = {
      originNodeId: this.originNodeId,
      boardId,
      updateBase64: Buffer.from(update).toString('base64'),
    };
    await this.pub.publish(docChannel(boardId), JSON.stringify(payload));
  }

  public async publishAwareness(boardId: string, update: Uint8Array): Promise<void> {
    const payload: RedisAwarenessMessage = {
      originNodeId: this.originNodeId,
      boardId,
      updateBase64: Buffer.from(update).toString('base64'),
    };
    await this.pub.publish(awarenessChannel(boardId), JSON.stringify(payload));
  }

  public async publishAppEvent(boardId: string, event: AppEventPayload): Promise<void> {
    const payload: RedisAppEventMessage = {
      originNodeId: this.originNodeId,
      boardId,
      event,
    };
    await this.pub.publish(eventsChannel(boardId), JSON.stringify(payload));
  }

  public async publishRoleChange(
    boardId: string,
    userId: string,
    role: BoardRole | null,
  ): Promise<void> {
    const payload: RedisRoleChangeMessage = {
      originNodeId: this.originNodeId,
      boardId,
      userId,
      role,
    };
    await this.pub.publish(roleChannel(boardId), JSON.stringify(payload));
  }

  /** Simple Redis distributed lock using SET NX PX */
  public async withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T | null> {
    const token = crypto.randomUUID();
    const acquired = await this.pub.set(key, token, 'PX', ttlMs, 'NX');
    if (acquired !== 'OK') return null;

    try {
      return await fn();
    } finally {
      const lua = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        else
          return 0
        end
      `;
      await this.pub.eval(lua, 1, key, token).catch(() => {});
    }
  }

  public async ping(): Promise<boolean> {
    try {
      return (await this.pub.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  public async close(): Promise<void> {
    await Promise.allSettled([this.sub.quit(), this.pub.quit()]);
  }
}
