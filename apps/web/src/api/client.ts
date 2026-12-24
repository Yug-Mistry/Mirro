import type { EvalSessionResponse } from '@mirro/shared';

export const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4000';
export const SYNC_WS_URL = (import.meta.env.VITE_SYNC_WS_URL as string | undefined) ?? 'ws://localhost:4001';

const TOKEN_STORAGE_KEY = 'mirro_jwt_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

export interface ApiUser {
  id: string;
  email: string;
  name: string;
  isGuest?: boolean;
  guestBoardId?: string;
  guestRole?: 'editor' | 'commenter' | 'viewer';
}

export interface WorkspaceDto {
  id: string;
  name: string;
  ownerId: string;
}

export interface BoardDto {
  id: string;
  workspaceId: string;
  title: string;
}

async function request<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const authToken = token !== undefined ? token : getStoredToken();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  if (authToken) {
    headers.authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : {};

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export const api = {
  register(email: string, name: string, password: string) {
    return request<{ user: ApiUser; token: string }>(
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify({ email, name, password }) },
      null,
    );
  },
  login(email: string, password: string) {
    return request<{ user: ApiUser; token: string }>(
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      null,
    );
  },
  me(token?: string) {
    return request<{ user: ApiUser }>('/api/auth/me', {}, token);
  },
  listWorkspaces() {
    return request<{ workspaces: WorkspaceDto[] }>('/api/workspaces');
  },
  createWorkspace(name: string) {
    return request<{ workspace: WorkspaceDto }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },
  listBoards(workspaceId: string) {
    return request<{ boards: BoardDto[] }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards`);
  },
  createBoard(workspaceId: string, title: string) {
    return request<{ board: BoardDto }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
  },
  createShareLink(boardId: string, role: 'editor' | 'commenter' | 'viewer') {
    return request<{ token: string; role: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/share-links`,
      { method: 'POST', body: JSON.stringify({ role }) },
    );
  },
  exchangeShareLink(token: string) {
    return request<{ board_id: string; role: string; token: string }>(
      `/api/share/${encodeURIComponent(token)}`,
      {},
      null,
    );
  },
  createEvalSession() {
    return request<EvalSessionResponse>('/api/eval/session', { method: 'POST' }, null);
  },
};
