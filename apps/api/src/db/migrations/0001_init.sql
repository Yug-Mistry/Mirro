-- Mirro initial PostgreSQL 16 schema

DO $$ BEGIN
  CREATE TYPE board_role AS ENUM ('owner', 'editor', 'commenter', 'viewer');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE ai_job_status AS ENUM ('QUEUED', 'RUNNING', 'COMMITTING', 'COMPLETED', 'FAILED', 'UNDONE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Workspaces are owner-scoped in v1 (sharing happens at the board level).
CREATE TABLE IF NOT EXISTS workspaces (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  owner_id   UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS boards (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  created_by   UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS board_members (
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       board_role NOT NULL,
  PRIMARY KEY (board_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_board_members_user ON board_members(user_id);

CREATE TABLE IF NOT EXISTS share_links (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  role       board_role NOT NULL CHECK (role <> 'owner'),
  expires_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CRDT Persistence: Snapshots + Incremental Updates (BIGSERIAL watermark prevents multi-node loss)
CREATE TABLE IF NOT EXISTS board_updates (
  id           BIGSERIAL PRIMARY KEY,
  board_id     UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  origin       TEXT NOT NULL,
  update_bytes BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_updates_board_id ON board_updates(board_id, id ASC);

CREATE TABLE IF NOT EXISTS board_snapshots (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id            UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  watermark_update_id BIGINT NOT NULL DEFAULT 0,
  label               TEXT,
  is_version          BOOLEAN NOT NULL DEFAULT false,
  state_bytes         BYTEA NOT NULL,
  created_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_snapshots_board_watermark ON board_snapshots(board_id, watermark_update_id DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_versions ON board_snapshots(board_id, is_version, created_at DESC);

-- Comments, Mentions, Notifications
CREATE TABLE IF NOT EXISTS comments (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  object_id  TEXT NOT NULL,
  parent_id  UUID REFERENCES comments(id) ON DELETE CASCADE,
  author_id  UUID NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL,
  resolved   BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_board_object ON comments(board_id, object_id, created_at ASC);

CREATE TABLE IF NOT EXISTS comment_mentions (
  comment_id        UUID NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  mentioned_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, mentioned_user_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);

-- Async AI Jobs & Commit-Time Collaborative Undo Manifests
CREATE TABLE IF NOT EXISTS ai_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id        UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  requested_by    UUID NOT NULL REFERENCES users(id),
  job_type        TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status          ai_job_status NOT NULL DEFAULT 'QUEUED',
  progress        INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  stage           TEXT NOT NULL DEFAULT 'queued',
  input_json      JSONB NOT NULL,
  result_json     JSONB,
  error_message   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (board_id, requested_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_board_created ON ai_jobs(board_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_batches (
  job_id        UUID PRIMARY KEY REFERENCES ai_jobs(id) ON DELETE CASCADE,
  board_id      UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  origin_tag    TEXT NOT NULL,
  undo_manifest JSONB NOT NULL,
  undone_by     UUID REFERENCES users(id),
  undone_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
