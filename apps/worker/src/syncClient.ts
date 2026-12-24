import type {
  AppEventPayload,
  BoardObject,
  CreateObjectInput,
  PatchObjectInput,
} from '@mirro/shared';
import { env } from './env.js';

async function syncFetch<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${env.SYNC_INTERNAL_URL}${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-internal-secret': env.SYNC_INTERNAL_SECRET,
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Sync RPC ${pathname} failed (${res.status}): ${text}`);
  }
  return (await res.json()) as T;
}

export const syncClient = {
  async getBoardObjects(boardId: string): Promise<BoardObject[]> {
    const data = await syncFetch<{ objects: BoardObject[] }>(
      `/internal/docs/${encodeURIComponent(boardId)}/objects`,
    );
    return data.objects;
  },

  async commitAiBatch(
    boardId: string,
    payload: {
      jobId: string;
      actorId: string;
      creates: CreateObjectInput[];
      updates: Array<{ id: string; patch: PatchObjectInput }>;
    },
  ): Promise<{ created_ids: string[]; updated_ids: string[]; skipped_ids: string[] }> {
    return syncFetch(`/internal/docs/${encodeURIComponent(boardId)}/ai-commit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async emitEvent(boardId: string, event: AppEventPayload): Promise<void> {
    await syncFetch(`/internal/docs/${encodeURIComponent(boardId)}/events`, {
      method: 'POST',
      body: JSON.stringify(event),
    }).catch(() => {});
  },
};
