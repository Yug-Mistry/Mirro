import { useEffect, useState } from 'react';
import { api, type ApiUser, type BoardDto, type WorkspaceDto } from '../api/client';

interface AuthPageProps {
  user: ApiUser | null;
  onAuthenticated: (user: ApiUser, token: string) => void;
  onOpenBoard: (boardId: string, token?: string) => void;
  onLogout: () => void;
}

export function AuthPage({ user, onAuthenticated, onOpenBoard, onLogout }: AuthPageProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [boards, setBoards] = useState<BoardDto[]>([]);
  const [selectedWs, setSelectedWs] = useState<string | null>(null);
  const [newWsName, setNewWsName] = useState('');
  const [newBoardTitle, setNewBoardTitle] = useState('');

  useEffect(() => {
    if (!user) return;
    api
      .listWorkspaces()
      .then((res) => {
        setWorkspaces(res.workspaces);
        if (res.workspaces[0]) {
          setSelectedWs(res.workspaces[0].id);
        }
      })
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    if (!selectedWs) return;
    api
      .listBoards(selectedWs)
      .then((res) => setBoards(res.boards))
      .catch(() => {});
  }, [selectedWs]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'register'
          ? await api.register(email, name, password)
          : await api.login(email, password);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateWorkspace = async () => {
    if (!newWsName.trim()) return;
    const res = await api.createWorkspace(newWsName.trim());
    setWorkspaces((prev) => [...prev, res.workspace]);
    setSelectedWs(res.workspace.id);
    setNewWsName('');
  };

  const handleCreateBoard = async () => {
    if (!selectedWs || !newBoardTitle.trim()) return;
    const res = await api.createBoard(selectedWs, newBoardTitle.trim());
    setBoards((prev) => [...prev, res.board]);
    setNewBoardTitle('');
    onOpenBoard(res.board.id);
  };

  const handleQuickEval = async () => {
    setError(null);
    try {
      const res = await api.createEvalSession();
      onOpenBoard(res.board_id, res.owner_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Eval session unavailable');
    }
  };

  if (!user) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'grid',
          placeItems: 'center',
          background: 'linear-gradient(135deg, #f8fafc 0%, #e0e7ff 100%)',
        }}
      >
        <div className="floating-panel" style={{ width: 380, padding: 28 }}>
          <h1 style={{ margin: '0 0 6px', fontSize: 24 }}>Mirro</h1>
          <p style={{ margin: '0 0 20px', color: 'var(--muted)', fontSize: 13 }}>
            Realtime collaborative whiteboard with an AI facilitator
          </p>

          <form onSubmit={(e) => void handleAuthSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {mode === 'register' && (
              <input
                placeholder="Full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
              />
            )}
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
            />
            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
            />
            {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
            <button className="primary-btn" type="submit" disabled={loading}>
              {loading ? 'Working…' : mode === 'login' ? 'Sign In' : 'Create Account'}
            </button>
          </form>

          <div style={{ marginTop: 14, display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
            <button
              className="icon-btn"
              style={{ padding: 0, height: 'auto', color: 'var(--accent)' }}
              onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
            >
              {mode === 'login' ? 'Need an account?' : 'Already have an account?'}
            </button>
            <button
              className="icon-btn"
              style={{ padding: 0, height: 'auto', color: 'var(--muted)' }}
              onClick={() => void handleQuickEval()}
            >
              Quick demo board
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ height: '100vh', overflow: 'auto', padding: 32, maxWidth: 860, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>Mirro Workspaces</h1>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Signed in as {user.name}</div>
        </div>
        <button className="secondary-btn" onClick={onLogout}>
          Sign out
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 20 }}>
        <div className="floating-panel" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Workspaces</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }}>
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                className={`icon-btn ${selectedWs === ws.id ? 'active' : ''}`}
                style={{ justifyContent: 'flex-start' }}
                onClick={() => setSelectedWs(ws.id)}
              >
                {ws.name}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              placeholder="New workspace"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              style={{ flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12 }}
            />
            <button className="primary-btn" style={{ height: 30, padding: '0 10px' }} onClick={() => void handleCreateWorkspace()}>
              +
            </button>
          </div>
        </div>

        <div className="floating-panel" style={{ padding: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 12 }}>Boards</div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <input
              placeholder="New board title"
              value={newBoardTitle}
              onChange={(e) => setNewBoardTitle(e.target.value)}
              style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
            />
            <button className="primary-btn" disabled={!selectedWs} onClick={() => void handleCreateBoard()}>
              Create Board
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
            {boards.map((b) => (
              <button
                key={b.id}
                className="secondary-btn"
                style={{ height: 84, textAlign: 'left', padding: 12, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
                onClick={() => onOpenBoard(b.id)}
              >
                <span style={{ fontWeight: 600 }}>{b.title}</span>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>Open canvas →</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
