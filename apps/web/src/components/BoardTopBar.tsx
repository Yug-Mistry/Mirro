import type { ConnectionStatus } from '../collab/yjsClient';
import type { DrawerTab } from './SideDrawers';

export type TopBarMenu = 'templates' | 'export' | 'share' | null;

interface BoardTopBarProps {
  onBack: () => void;
  objectCount: number;
  status: ConnectionStatus;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  openMenu: TopBarMenu;
  setOpenMenu: React.Dispatch<React.SetStateAction<TopBarMenu>>;
  onInsertRetro: () => void;
  onInsertJourney: () => void;
  templateInput: string;
  setTemplateInput: (val: string) => void;
  templateMsg: string | null;
  onImportTemplate: () => void;
  onExportPng: () => void;
  onExportSvg: () => void;
  onExportPdf: () => void;
  voiceListening: boolean;
  onVoice: () => void;
  activeDrawer: DrawerTab;
  setActiveDrawer: React.Dispatch<React.SetStateAction<DrawerTab>>;
  unreadCount: number;
  boardRole: 'owner' | 'editor' | 'commenter' | 'viewer' | null;
  onClearBoard: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  snapEnabled: boolean;
  onToggleSnap: () => void;
  onShowShortcuts: () => void;
  zoomPct: number;
  onFitToScreen: () => void;
  shareMsg: string | null;
  inviteEmail: string;
  setInviteEmail: (val: string) => void;
  inviteRole: 'editor' | 'commenter' | 'viewer';
  setInviteRole: (role: 'editor' | 'commenter' | 'viewer') => void;
  inviteMsg: string | null;
  onInviteSubmit: (e: React.FormEvent) => void;
  onShareRole: (role: 'editor' | 'commenter' | 'viewer') => void;
}

export function BoardTopBar({
  onBack,
  objectCount,
  status,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  openMenu,
  setOpenMenu,
  onInsertRetro,
  onInsertJourney,
  templateInput,
  setTemplateInput,
  templateMsg,
  onImportTemplate,
  onExportPng,
  onExportSvg,
  onExportPdf,
  voiceListening,
  onVoice,
  activeDrawer,
  setActiveDrawer,
  unreadCount,
  boardRole,
  onClearBoard,
  theme,
  onToggleTheme,
  snapEnabled,
  onToggleSnap,
  onShowShortcuts,
  zoomPct,
  onFitToScreen,
  shareMsg,
  inviteEmail,
  setInviteEmail,
  inviteRole,
  setInviteRole,
  inviteMsg,
  onInviteSubmit,
  onShareRole,
}: BoardTopBarProps) {
  const statusColor =
    status === 'connected' ? '#16a34a' : status === 'offline' ? '#dc2626' : '#d97706';
  const statusLabel =
    status === 'connected'
      ? 'Connected'
      : status === 'offline'
        ? 'Offline — queued'
        : status === 'reconnecting'
          ? 'Reconnecting…'
          : 'Connecting…';

  return (
    <div
      className="floating-panel"
      style={{
        position: 'fixed',
        top: 12,
        left: 12,
        right: 12,
        height: 48,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 12px',
        zIndex: 20,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button className="icon-btn" onClick={onBack}>
          ← Boards
        </button>
        <span style={{ fontWeight: 700, fontSize: 15 }}>Mirro</span>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{objectCount} objects</span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            fontWeight: 500,
            padding: '3px 10px',
            borderRadius: 999,
            background: 'var(--hover-bg)',
            color: 'var(--text)',
            border: '1px solid var(--border)',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: statusColor,
            }}
          />
          {statusLabel}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button className="icon-btn" disabled={!canUndo} onClick={onUndo}>
          Undo
        </button>
        <button className="icon-btn" disabled={!canRedo} onClick={onRedo}>
          Redo
        </button>

        <div style={{ position: 'relative' }}>
          <button
            className={`icon-btn ${openMenu === 'templates' ? 'active' : ''}`}
            onClick={() => setOpenMenu((m) => (m === 'templates' ? null : 'templates'))}
          >
            Templates
          </button>
          {openMenu === 'templates' && (
            <div
              className="floating-panel"
              style={{
                position: 'absolute',
                top: 40,
                right: 0,
                padding: 8,
                minWidth: 250,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <button className="icon-btn" style={{ justifyContent: 'flex-start' }} onClick={onInsertRetro}>
                Retro Board
              </button>
              <button className="icon-btn" style={{ justifyContent: 'flex-start' }} onClick={onInsertJourney}>
                User Journey
              </button>
              <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', padding: '0 4px' }}>
                Import shared template
              </div>
              <div style={{ display: 'flex', gap: 6, padding: '0 2px' }}>
                <input
                  value={templateInput}
                  onChange={(e) => setTemplateInput(e.target.value)}
                  placeholder="Paste template URL or token..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--text)',
                    fontSize: 12,
                  }}
                />
                <button
                  className="primary-btn"
                  style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                  onClick={onImportTemplate}
                >
                  Import
                </button>
              </div>
              {templateMsg && (
                <div style={{ fontSize: 11, color: 'var(--accent)', padding: '0 4px' }}>
                  {templateMsg}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ position: 'relative' }}>
          <button
            className={`icon-btn ${openMenu === 'export' ? 'active' : ''}`}
            onClick={() => setOpenMenu((m) => (m === 'export' ? null : 'export'))}
          >
            Export
          </button>
          {openMenu === 'export' && (
            <div
              className="floating-panel"
              style={{
                position: 'absolute',
                top: 40,
                right: 0,
                padding: 6,
                minWidth: 130,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <button className="icon-btn" style={{ justifyContent: 'flex-start' }} onClick={onExportPng}>
                PNG Image
              </button>
              <button className="icon-btn" style={{ justifyContent: 'flex-start' }} onClick={onExportSvg}>
                SVG Vector
              </button>
              <button className="icon-btn" style={{ justifyContent: 'flex-start' }} onClick={onExportPdf}>
                PDF Document
              </button>
            </div>
          )}
        </div>

        <button
          className={`icon-btn ${voiceListening ? 'active' : ''}`}
          onClick={() => {
            setOpenMenu(null);
            onVoice();
          }}
          title="Voice to Sticky Note"
        >
          {voiceListening ? 'Listening…' : 'Voice'}
        </button>

        <button
          className={`icon-btn ${activeDrawer === 'comments' ? 'active' : ''}`}
          onClick={() => {
            setOpenMenu(null);
            setActiveDrawer((d) => (d === 'comments' ? null : 'comments'));
          }}
          style={{ position: 'relative' }}
        >
          <span>Comments</span>
          {unreadCount > 0 && (
            <span
              style={{
                minWidth: 18,
                height: 18,
                padding: '0 5px',
                borderRadius: 999,
                background: '#dc2626',
                color: '#fff',
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {unreadCount}
            </span>
          )}
        </button>
        <button
          className={`icon-btn ${activeDrawer === 'history' ? 'active' : ''}`}
          onClick={() => {
            setOpenMenu(null);
            setActiveDrawer((d) => (d === 'history' ? null : 'history'));
          }}
        >
          History
        </button>
        <button
          className={`icon-btn ${activeDrawer === 'ai' ? 'active' : ''}`}
          onClick={() => {
            setOpenMenu(null);
            setActiveDrawer((d) => (d === 'ai' ? null : 'ai'));
          }}
        >
          AI
        </button>

        {boardRole === 'owner' && (
          <button
            className="icon-btn"
            style={{ color: 'var(--danger)' }}
            onClick={onClearBoard}
            title="Clear all objects (Owner only)"
          >
            Clear
          </button>
        )}

        <button
          className={`icon-btn ${snapEnabled ? 'active' : ''}`}
          onClick={onToggleSnap}
          title="Toggle snap to 20px grid"
        >
          Snap
        </button>

        <button
          className="icon-btn"
          onClick={onShowShortcuts}
          title="Keyboard shortcuts (?)"
        >
          ?
        </button>

        <button
          className="icon-btn"
          onClick={onToggleTheme}
          title="Toggle dark/light mode"
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
        </button>

        <button className="icon-btn" onClick={onFitToScreen}>
          {zoomPct}%
        </button>

        {boardRole === 'owner' && (
          <div style={{ position: 'relative' }}>
            <button
              className="primary-btn"
              style={{ height: 32 }}
              onClick={() => setOpenMenu((m) => (m === 'share' ? null : 'share'))}
            >
              {shareMsg ?? 'Share'}
            </button>
            {openMenu === 'share' && (
              <div
                className="floating-panel"
                style={{
                  position: 'absolute',
                  top: 40,
                  right: 0,
                  padding: 10,
                  minWidth: 260,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                  Invite by email
                </div>
                <form
                  onSubmit={onInviteSubmit}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                >
                  <input
                    type="email"
                    required
                    placeholder="teammate@example.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'var(--text)',
                      fontSize: 12,
                    }}
                  />
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as 'editor' | 'commenter' | 'viewer')}
                      style={{
                        flex: 1,
                        padding: '5px 6px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--text)',
                        fontSize: 12,
                      }}
                    >
                      <option value="editor">Editor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button className="primary-btn" type="submit" style={{ height: 30, padding: '0 12px', fontSize: 12 }}>
                      Invite
                    </button>
                  </div>
                  {inviteMsg && (
                    <div style={{ fontSize: 11, color: 'var(--accent)' }}>{inviteMsg}</div>
                  )}
                </form>

                <div style={{ height: 1, background: 'var(--border)', margin: '2px 0' }} />
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                  Copy share link
                </div>
                <button className="icon-btn" style={{ justifyContent: 'space-between' }} onClick={() => onShareRole('editor')}>
                  <span>Editor</span>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>Edit + comment</span>
                </button>
                <button className="icon-btn" style={{ justifyContent: 'space-between' }} onClick={() => onShareRole('commenter')}>
                  <span>Commenter</span>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>View + comment</span>
                </button>
                <button className="icon-btn" style={{ justifyContent: 'space-between' }} onClick={() => onShareRole('viewer')}>
                  <span>Viewer</span>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>Read-only</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
