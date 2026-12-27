import { useEffect, useState } from 'react';
import { api, getStoredToken, setStoredToken, type ApiUser } from './api/client';
import { AuthPage } from './components/AuthPage';
import { BoardPage } from './components/BoardPage';
import { ServerWakeBanner } from './components/ServerWakeBanner';

function parseRoute():
  | { view: 'home' }
  | { view: 'board'; boardId: string; urlToken: string | null }
  | { view: 'share'; shareToken: string } {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);

  const boardMatch = /^\/boards\/([^/]+)$/.exec(path);
  if (boardMatch) {
    return {
      view: 'board',
      boardId: decodeURIComponent(boardMatch[1]!),
      urlToken: params.get('token'),
    };
  }

  const shareMatch = /^\/share\/([^/]+)$/.exec(path);
  if (shareMatch) {
    return {
      view: 'share',
      shareToken: decodeURIComponent(shareMatch[1]!),
    };
  }

  return { view: 'home' };
}

export function App() {
  const [route, setRoute] = useState(parseRoute);
  const [token, setToken] = useState<string | null>(getStoredToken);
  const [user, setUser] = useState<ApiUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Handle /boards/:boardId?token=<jwt> and /share/:token handoff
  useEffect(() => {
    let active = true;

    async function bootstrap() {
      setLoading(true);
      setError(null);

      try {
        if (route.view === 'share') {
          const exchanged = await api.exchangeShareLink(route.shareToken);
          setStoredToken(exchanged.token);
          const me = await api.me(exchanged.token);
          if (!active) return;
          setToken(exchanged.token);
          setUser(me.user);
          window.history.replaceState({}, '', `/boards/${encodeURIComponent(exchanged.board_id)}`);
          setRoute({ view: 'board', boardId: exchanged.board_id, urlToken: null });
          return;
        }

        const candidateToken =
          route.view === 'board' && route.urlToken ? route.urlToken : getStoredToken();

        if (route.view === 'board' && route.urlToken) {
          setStoredToken(route.urlToken);
          window.history.replaceState({}, '', `/boards/${encodeURIComponent(route.boardId)}`);
        }

        if (candidateToken) {
          const me = await api.me(candidateToken);
          if (!active) return;
          setToken(candidateToken);
          setUser(me.user);
        } else {
          if (!active) return;
          setToken(null);
          setUser(null);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Session error');
        setStoredToken(null);
        setToken(null);
        setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [route.view, route.view === 'board' ? route.urlToken : null, route.view === 'share' ? route.shareToken : null]);

  const navigate = (path: string) => {
    window.history.pushState({}, '', path);
    setRoute(parseRoute());
  };

  let content: JSX.Element;
  if (loading) {
    content = (
      <div style={{ height: '100dvh', display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>
        Loading Mirro…
      </div>
    );
  } else if (error) {
    content = (
      <div style={{ height: '100dvh', display: 'grid', placeItems: 'center', padding: 16 }}>
        <div className="floating-panel modal-card" style={{ padding: 24, textAlign: 'center' }}>
          <div style={{ color: 'var(--danger)', marginBottom: 12 }}>{error}</div>
          <button
            className="primary-btn"
            onClick={() => {
              setError(null);
              navigate('/');
            }}
          >
            Back to Sign In
          </button>
        </div>
      </div>
    );
  } else if (route.view === 'board' && token && user) {
    content = (
      <BoardPage
        boardId={route.boardId}
        token={token}
        user={user}
        onBack={() => navigate('/')}
      />
    );
  } else {
    content = (
      <AuthPage
        user={user}
        onAuthenticated={(u, t) => {
          setStoredToken(t);
          setToken(t);
          setUser(u);
        }}
        onOpenBoard={(boardId, overrideToken) => {
          if (overrideToken) {
            setStoredToken(overrideToken);
            setToken(overrideToken);
          }
          navigate(`/boards/${encodeURIComponent(boardId)}`);
        }}
        onLogout={() => {
          setStoredToken(null);
          setToken(null);
          setUser(null);
          navigate('/');
        }}
      />
    );
  }

  return (
    <>
      <ServerWakeBanner />
      {content}
    </>
  );
}
