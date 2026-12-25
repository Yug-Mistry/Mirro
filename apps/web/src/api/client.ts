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

export interface CommentDto {
  id: string;
  board_id: string;
  object_id: string;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  body: string;
  resolved: boolean;
  created_at: string;
}

export interface NotificationDto {
  id: string;
  boardId: string;
  commentId: string | null;
  type: string;
  readAt: string | null;
  createdAt: string;
}

export interface VersionDto {
  id: string;
  label: string | null;
  is_version: boolean;
  created_at: string;
}

export interface AiJobDto {
  id: string;
  jobType: string;
  status: string;
  progress: number;
  stage: string;
  errorMessage: string | null;
  createdAt: string;
}

async function request<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const authToken = token !== undefined ? token : getStoredToken();
  const headers: Record<string, string> = {
    ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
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
  inviteMemberByEmail(boardId: string, email: string, role: 'editor' | 'commenter' | 'viewer') {
    return request<{
      status: 'added' | 'invited_by_link';
      board_id: string;
      user?: { id: string; name: string; email: string };
      email?: string;
      role: string;
      invite_url?: string;
      share_url?: string;
      email_sent: boolean;
      email_provider: 'smtp' | 'resend' | 'console';
    }>(`/api/boards/${encodeURIComponent(boardId)}/invite`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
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
  listComments(boardId: string) {
    return request<{ comments: CommentDto[] }>(`/api/boards/${encodeURIComponent(boardId)}/comments`);
  },
  createComment(boardId: string, object_id: string, body: string, parent_id?: string) {
    return request<{ comment: CommentDto }>(`/api/boards/${encodeURIComponent(boardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ object_id, body, parent_id }),
    });
  },
  resolveComment(commentId: string, resolved: boolean) {
    return request<{ comment: CommentDto }>(`/api/comments/${encodeURIComponent(commentId)}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved }),
    });
  },
  listNotifications() {
    return request<{ notifications: NotificationDto[] }>('/api/notifications');
  },
  markNotificationRead(id: string) {
    return request<{ notification: NotificationDto }>(
      `/api/notifications/${encodeURIComponent(id)}/read`,
      { method: 'POST' },
    );
  },
  listVersions(boardId: string) {
    return request<{ versions: VersionDto[] }>(`/api/boards/${encodeURIComponent(boardId)}/versions`);
  },
  createVersion(boardId: string, label: string) {
    return request<{ version: VersionDto }>(`/api/boards/${encodeURIComponent(boardId)}/versions`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
  },
  restoreVersion(boardId: string, snapshotId: string) {
    return request<{ restored: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(snapshotId)}/restore`,
      { method: 'POST' },
    );
  },
  shareVersionAsTemplate(boardId: string, snapshotId: string) {
    return request<{ token: string; label: string; template_url: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(snapshotId)}/share-template`,
      { method: 'POST' },
    );
  },
  getTemplateByToken(token: string) {
    return request<{ label: string; objects: Array<Record<string, unknown>> }>(
      '/api/templates/import',
      {
        method: 'POST',
        body: JSON.stringify({ token }),
      },
    );
  },
  listAiJobs(boardId: string) {
    return request<{ jobs: AiJobDto[] }>(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`);
  },
  createAiJob(
    boardId: string,
    job_type: 'cluster_stickies' | 'text_to_diagram' | 'summarize_board' | 'critique_design',
    input: Record<string, unknown>,
  ) {
    return request<{ job: AiJobDto }>(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`, {
      method: 'POST',
      body: JSON.stringify({
        job_type,
        idempotency_key: crypto.randomUUID(),
        input,
      }),
    });
  },
  undoAiJob(boardId: string, jobId: string) {
    return request<{ undone: boolean; already_undone?: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/undo`,
      { method: 'POST' },
    );
  },
  getMyBoardRole(boardId: string) {
    return request<{ role: 'owner' | 'editor' | 'commenter' | 'viewer' }>(
      `/api/boards/${encodeURIComponent(boardId)}/role`,
    );
  },
  clearBoard(boardId: string) {
    return request<{ cleared: number }>(
      `/api/boards/${encodeURIComponent(boardId)}/clear`,
      { method: 'POST' },
    );
  },
};
