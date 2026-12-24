export const BOARD_ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];

export const OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
] as const;
export type BoardObjectType = (typeof OBJECT_TYPES)[number];

export const AI_JOB_TYPES = [
  'cluster_stickies',
  'text_to_diagram',
  'summarize_board',
  'critique_design',
] as const;
export type AiJobType = (typeof AI_JOB_TYPES)[number];

export const AI_JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'COMMITTING',
  'COMPLETED',
  'FAILED',
  'UNDONE',
] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

/** WebSocket wire protocol message type IDs */
export const WS_MESSAGE_TYPE = {
  SYNC: 0,
  AWARENESS: 1,
  APP_EVENT: 2,
} as const;
export type WsMessageType = (typeof WS_MESSAGE_TYPE)[keyof typeof WS_MESSAGE_TYPE];

/** Yjs transaction origin helpers */
export const CRDT_ORIGIN = {
  LOCAL: 'local',
  REDIS: 'redis',
  api: (userId: string) => `api:${userId}`,
  ai: (jobId: string) => `ai:${jobId}`,
  aiUndo: (jobId: string) => `ai_undo:${jobId}`,
  restore: (snapshotId: string) => `restore:${snapshotId}`,
} as const;

/** Deterministic render layer order (replaces Y.Array zOrder) */
export const LAYER_RANK: Record<BoardObjectType, number> = {
  frame: 0,
  connector: 1,
  rect: 2,
  ellipse: 2,
  sticky: 2,
  text: 2,
};

/** Default dimensions & colors when omitted by REST callers */
export const DEFAULT_OBJECT_SIZE: Record<BoardObjectType, { w: number; h: number }> = {
  sticky: { w: 200, h: 160 },
  rect: { w: 180, h: 100 },
  ellipse: { w: 140, h: 100 },
  text: { w: 200, h: 48 },
  connector: { w: 120, h: 2 },
  frame: { w: 480, h: 320 },
};

export const DEFAULT_OBJECT_COLOR: Record<BoardObjectType, string> = {
  sticky: '#FEF08A',
  rect: '#FFFFFF',
  ellipse: '#DBEAFE',
  text: 'transparent',
  connector: '#475569',
  frame: '#F1F5F9',
};

/** Role capability helpers */
export function canEditBoard(role: BoardRole): boolean {
  return role === 'owner' || role === 'editor';
}

export function canCommentBoard(role: BoardRole): boolean {
  return role === 'owner' || role === 'editor' || role === 'commenter';
}

export function canManageBoard(role: BoardRole): boolean {
  return role === 'owner';
}
