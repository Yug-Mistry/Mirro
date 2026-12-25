import { useEffect, useState } from 'react';
import {
  api,
  type AiJobDto,
  type CommentDto,
  type NotificationDto,
  type VersionDto,
} from '../api/client';

export type DrawerTab = 'ai' | 'comments' | 'history' | null;

interface SideDrawersProps {
  boardId: string;
  activeTab: DrawerTab;
  onClose: () => void;
  selectedIds: string[];
  existingObjectIds: Set<string>;
  lastAiEventTick: number;
}

export function SideDrawers({
  boardId,
  activeTab,
  onClose,
  selectedIds,
  existingObjectIds,
  lastAiEventTick,
}: SideDrawersProps) {
  const [aiPrompt, setAiPrompt] = useState('Architecture of a URL shortener');
  const [aiJobs, setAiJobs] = useState<AiJobDto[]>([]);
  const [aiError, setAiError] = useState<string | null>(null);

  const [comments, setComments] = useState<CommentDto[]>([]);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);

  const [versions, setVersions] = useState<VersionDto[]>([]);
  const [versionLabel, setVersionLabel] = useState('');
  const [confirmRestore, setConfirmRestore] = useState<VersionDto | null>(null);
  const [historyMsg, setHistoryMsg] = useState<string | null>(null);

  const loadAiJobs = () => {
    api
      .listAiJobs(boardId)
      .then((r) => setAiJobs(r.jobs))
      .catch(() => {});
  };

  const loadComments = () => {
    api
      .listComments(boardId)
      .then((r) => setComments(r.comments))
      .catch(() => {});
    api
      .listNotifications()
      .then((r) => setNotifications(r.notifications.filter((n) => !n.readAt)))
      .catch(() => {});
  };

  const loadVersions = () => {
    api
      .listVersions(boardId)
      .then((r) => setVersions(r.versions))
      .catch(() => {});
  };

  useEffect(() => {
    if (activeTab === 'ai') loadAiJobs();
    if (activeTab === 'comments') loadComments();
    if (activeTab === 'history') loadVersions();
  }, [activeTab, boardId, lastAiEventTick]);

  // Lightweight polling fallback while any AI job is active
  useEffect(() => {
    if (activeTab !== 'ai') return;
    const hasActive = aiJobs.some((j) =>
      j.status === 'QUEUED' || j.status === 'RUNNING' || j.status === 'COMMITTING',
    );
    if (!hasActive) return;
    const timer = window.setInterval(loadAiJobs, 1500);
    return () => window.clearInterval(timer);
  }, [activeTab, aiJobs]);

  if (!activeTab) return null;

  const runAi = async (
    type: 'cluster_stickies' | 'text_to_diagram' | 'summarize_board' | 'critique_design',
    input: Record<string, unknown>,
  ) => {
    setAiError(null);
    try {
      await api.createAiJob(boardId, type, input);
      loadAiJobs();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to start AI job');
    }
  };

  const handleUndoAi = async (jobId: string) => {
    setAiError(null);
    try {
      await api.undoAiJob(boardId, jobId);
      loadAiJobs();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Undo failed');
    }
  };

  const handlePostComment = async () => {
    setCommentError(null);
    const targetId = selectedIds[0] ?? 'board';
    if (!commentBody.trim()) return;
    try {
      await api.createComment(boardId, targetId, commentBody.trim());
      setCommentBody('');
      loadComments();
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Could not post comment');
    }
  };

  const handleSaveVersion = async () => {
    if (!versionLabel.trim()) return;
    setHistoryMsg(null);
    try {
      await api.createVersion(boardId, versionLabel.trim());
      setVersionLabel('');
      setHistoryMsg('Checkpoint saved!');
      loadVersions();
    } catch (err) {
      setHistoryMsg(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleRestore = async (id: string) => {
    setHistoryMsg(null);
    setConfirmRestore(null);
    try {
      await api.restoreVersion(boardId, id);
      setHistoryMsg('Board restored!');
    } catch (err) {
      setHistoryMsg(err instanceof Error ? err.message : 'Restore failed');
    }
  };

  const handleShareTemplate = async (version: VersionDto) => {
    setHistoryMsg(null);
    try {
      const res = await api.shareVersionAsTemplate(boardId, version.id);
      await navigator.clipboard?.writeText(res.template_url).catch(() => {});
      setHistoryMsg(`Template link copied for "${version.label ?? 'Checkpoint'}"`);
    } catch (err) {
      setHistoryMsg(err instanceof Error ? err.message : 'Share template failed');
    }
  };

  return (
    <div
      className="floating-panel"
      style={{
        position: 'fixed',
        top: 68,
        right: 12,
        bottom: 12,
        width: 320,
        display: 'flex',
        flexDirection: 'column',
        zIndex: 30,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontWeight: 600,
          fontSize: 13,
        }}
      >
        <span>
          {activeTab === 'ai'
            ? 'AI Facilitator'
            : activeTab === 'comments'
              ? `Comments (${comments.length})`
              : 'Version History'}
        </span>
        <button className="icon-btn" style={{ height: 26, padding: '0 6px' }} onClick={onClose}>
          ✕
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {activeTab === 'ai' && (
          <>
            <button
              className="secondary-btn"
              onClick={() => void runAi('cluster_stickies', { selectedIds })}
            >
              Cluster {selectedIds.length > 0 ? `Selected (${selectedIds.length})` : 'All'} Stickies
            </button>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                Diagram prompt
              </label>
              <textarea
                rows={3}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="e.g. Architecture of a URL shortener with cache and DB"
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  fontSize: 12,
                  resize: 'vertical',
                }}
              />
              <button
                className="primary-btn"
                disabled={!aiPrompt.trim()}
                onClick={() => void runAi('text_to_diagram', { prompt: aiPrompt.trim() })}
              >
                Text to Diagram
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="secondary-btn"
                style={{ flex: 1 }}
                onClick={() => void runAi('summarize_board', {})}
              >
                Summarize
              </button>
              <button
                className="secondary-btn"
                style={{ flex: 1 }}
                onClick={() => void runAi('critique_design', {})}
              >
                Critique
              </button>
            </div>

            {aiError && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{aiError}</div>}

            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginTop: 6 }}>
              Recent AI Jobs
            </div>
            {aiJobs.map((job) => (
              <div
                key={job.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 8,
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                  <span>{job.jobType.replace(/_/g, ' ')}</span>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>{job.status}</span>
                </div>
                <div style={{ height: 5, borderRadius: 99, background: 'var(--hover-bg)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${job.progress}%`,
                      height: '100%',
                      background: job.status === 'FAILED' ? 'var(--danger)' : 'var(--accent)',
                    }}
                  />
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{job.errorMessage ?? job.stage}</div>
                {job.status === 'COMPLETED' && job.jobType !== 'critique_design' && (
                  <button
                    className="secondary-btn"
                    style={{ height: 28, fontSize: 12 }}
                    onClick={() => void handleUndoAi(job.id)}
                  >
                    Undo AI Edit
                  </button>
                )}
              </div>
            ))}
          </>
        )}

        {activeTab === 'comments' && (
          <>
            {notifications.length > 0 && (
              <div
                style={{
                  background: 'var(--accent-soft)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 8,
                  fontSize: 12,
                  color: 'var(--text)',
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  Unread Notifications ({notifications.length})
                </div>
                {notifications.slice(0, 3).map((n) => (
                  <div key={n.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <span>{n.type}</span>
                    <button
                      className="icon-btn"
                      style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                      onClick={() => {
                        void api.markNotificationRead(n.id).then(loadComments);
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                rows={2}
                placeholder={`Comment on ${selectedIds[0] ? 'selected object' : 'board'} (use @name)...`}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                style={{
                  padding: 8,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  fontSize: 12,
                }}
              />
              <button className="primary-btn" style={{ height: 32 }} onClick={() => void handlePostComment()}>
                Post Comment
              </button>
              {commentError && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{commentError}</div>}
            </div>

            {comments.map((c) => {
              const targetMissing = c.object_id !== 'board' && !existingObjectIds.has(c.object_id);
              return (
                <div
                  key={c.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 8,
                    opacity: c.resolved ? 0.55 : 1,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                    <span>{c.author_name}</span>
                    <button
                      className="icon-btn"
                      style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                      onClick={() => {
                        void api.resolveComment(c.id, !c.resolved).then(loadComments);
                      }}
                    >
                      {c.resolved ? 'Reopen' : 'Resolve'}
                    </button>
                  </div>
                  {targetMissing && (
                    <div style={{ fontSize: 10, color: 'var(--warn)', marginTop: 2 }}>
                      Target object deleted
                    </div>
                  )}
                  <div style={{ marginTop: 4 }}>{c.body}</div>
                </div>
              );
            })}
          </>
        )}

        {activeTab === 'history' && (
          <>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={versionLabel}
                onChange={(e) => setVersionLabel(e.target.value)}
                placeholder="Version name..."
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  fontSize: 12,
                }}
              />
              <button className="primary-btn" style={{ height: 32 }} onClick={() => void handleSaveVersion()}>
                Save
              </button>
            </div>
            {historyMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{historyMsg}</div>}
            {versions.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>No named versions yet.</div>
            )}
            {versions.map((v) => (
              <div
                key={v.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 12,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{v.label ?? 'Checkpoint'}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {new Date(v.created_at).toLocaleString()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="secondary-btn"
                    style={{ flex: 1, height: 28, fontSize: 11 }}
                    onClick={() => setConfirmRestore(v)}
                  >
                    Restore
                  </button>
                  <button
                    className="secondary-btn"
                    style={{ flex: 1, height: 28, fontSize: 11 }}
                    onClick={() => void handleShareTemplate(v)}
                  >
                    Share Template
                  </button>
                </div>
              </div>
            ))}

            {confirmRestore && (
              <div
                onClick={() => setConfirmRestore(null)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  background: 'rgba(15, 23, 42, 0.55)',
                  display: 'grid',
                  placeItems: 'center',
                  zIndex: 90,
                }}
              >
                <div
                  className="floating-panel"
                  onClick={(e) => e.stopPropagation()}
                  style={{ width: 340, padding: 20, textAlign: 'left' }}
                >
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>
                    Restore Version?
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 16 }}>
                    Restore this board to <strong>{confirmRestore.label ?? 'Checkpoint'}</strong> ({new Date(confirmRestore.created_at).toLocaleString()})? This syncs live to all collaborators and removes objects added after this version.
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button className="secondary-btn" onClick={() => setConfirmRestore(null)}>
                      Cancel
                    </button>
                    <button
                      className="primary-btn"
                      onClick={() => void handleRestore(confirmRestore.id)}
                    >
                      Confirm Restore
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
