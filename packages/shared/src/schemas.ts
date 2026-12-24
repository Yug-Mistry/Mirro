import { z } from 'zod';
import {
  AI_JOB_TYPES,
  BOARD_ROLES,
  OBJECT_TYPES,
} from './constants.js';

export const boardRoleSchema = z.enum(BOARD_ROLES);
export const objectTypeSchema = z.enum(OBJECT_TYPES);
export const aiJobTypeSchema = z.enum(AI_JOB_TYPES);

/** Auth */
export const registerSchema = z.object({
  email: z.string().email().max(255),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(6).max(128),
});

export const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

/** Workspaces & Boards */
export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const createBoardSchema = z.object({
  title: z.string().trim().min(1).max(160),
});

export const createShareLinkSchema = z.object({
  role: z.enum(['editor', 'commenter', 'viewer']),
  expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
});

export const updateMemberRoleSchema = z.object({
  role: boardRoleSchema,
});

/** Board Objects (Eval hook contract: exact keys id, type, x, y, w, h, text) */
export const boardObjectSchema = z.object({
  id: z.string().min(1),
  type: objectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite(),
  h: z.number().finite(),
  text: z.string(),
  color: z.string().optional(),
  zIndex: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  parentFrameId: z.string().optional(),
  fromId: z.string().optional(),
  toId: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type BoardObject = z.infer<typeof boardObjectSchema>;

export const createObjectSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  type: objectTypeSchema,
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  w: z.number().finite().positive().optional(),
  h: z.number().finite().positive().optional(),
  text: z.string().max(10_000).optional(),
  color: z.string().max(64).optional(),
  zIndex: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  parentFrameId: z.string().max(128).optional(),
  fromId: z.string().max(128).optional(),
  toId: z.string().max(128).optional(),
});
export type CreateObjectInput = z.infer<typeof createObjectSchema>;

export const patchObjectSchema = z
  .object({
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().positive().optional(),
    h: z.number().finite().positive().optional(),
    text: z.string().max(10_000).optional(),
    color: z.string().max(64).optional(),
    zIndex: z.number().finite().optional(),
    rotation: z.number().finite().optional(),
    parentFrameId: z.string().max(128).nullable().optional(),
    fromId: z.string().max(128).nullable().optional(),
    toId: z.string().max(128).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for PATCH',
  });
export type PatchObjectInput = z.infer<typeof patchObjectSchema>;

/** Eval session response */
export interface EvalSessionResponse {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

/** Comments & AI jobs */
export const createCommentSchema = z.object({
  object_id: z.string().min(1).max(128),
  parent_id: z.string().uuid().optional(),
  body: z.string().trim().min(1).max(4000),
});

export const resolveCommentSchema = z.object({
  resolved: z.boolean().default(true),
});

export const createVersionSchema = z.object({
  label: z.string().trim().min(1).max(120),
});

export const createAiJobSchema = z.object({
  job_type: aiJobTypeSchema,
  idempotency_key: z.string().min(1).max(128),
  input: z.record(z.unknown()).default({}),
});

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  isGuest?: boolean;
  guestBoardId?: string;
  guestRole?: 'editor' | 'commenter' | 'viewer';
}

export interface AppEventPayload {
  type: 'ai_progress' | 'ai_complete' | 'ai_undone' | 'notification';
  boardId: string;
  jobId?: string;
  status?: string;
  progress?: number;
  stage?: string;
  userId?: string;
  notificationId?: string;
}
