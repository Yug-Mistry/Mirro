import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../api/client';

const SHOW_DELAY_MS = 1500;
const ATTEMPT_TIMEOUT_MS = 15000;
const RETRY_INTERVAL_MS = 2500;
const MAX_WAIT_MS = 90000;
const IDLE_RECHECK_MS = 12 * 60 * 1000;

type WakeState = 'idle' | 'waking' | 'timeout';

export function ServerWakeBanner() {
  const [state, setState] = useState<WakeState>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const lastOkAtRef = useRef<number>(0);
  const runIdRef = useRef<number>(0);
  const activeCleanupRef = useRef<(() => void) | null>(null);

  const checkServer = useCallback(() => {
    activeCleanupRef.current?.();
    const runId = ++runIdRef.current;
    const startedAt = Date.now();
    let cancelled = false;
    let shown = false;

    const showTimer = window.setTimeout(() => {
      if (cancelled || runId !== runIdRef.current) return;
      shown = true;
      setState('waking');
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, SHOW_DELAY_MS);

    const tickTimer = window.setInterval(() => {
      if (cancelled || runId !== runIdRef.current) return;
      if (shown) {
        setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
      }
    }, 1000);

    const cleanup = () => {
      cancelled = true;
      window.clearTimeout(showTimer);
      window.clearInterval(tickTimer);
    };

    const attempt = async () => {
      while (!cancelled && runId === runIdRef.current) {
        const controller = new AbortController();
        const abortTimer = window.setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);

        try {
          const res = await fetch(`${API_BASE_URL}/ping`, {
            method: 'GET',
            credentials: 'omit',
            cache: 'no-store',
            signal: controller.signal,
          });
          window.clearTimeout(abortTimer);
          if (res.ok) {
            lastOkAtRef.current = Date.now();
            cleanup();
            if (runId === runIdRef.current) {
              setState('idle');
            }
            return;
          }
        } catch {
          window.clearTimeout(abortTimer);
        }

        if (cancelled || runId !== runIdRef.current) return;

        // First failure immediately reveals the popup rather than waiting for SHOW_DELAY_MS
        if (!shown) {
          shown = true;
          setState('waking');
          setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
        }

        if (Date.now() - startedAt >= MAX_WAIT_MS) {
          cleanup();
          setState('timeout');
          return;
        }

        await new Promise((resolve) => window.setTimeout(resolve, RETRY_INTERVAL_MS));
      }
    };

    void attempt();
    activeCleanupRef.current = cleanup;
    return cleanup;
  }, []);

  useEffect(() => {
    checkServer();

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastOkAtRef.current >= IDLE_RECHECK_MS) {
        checkServer();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkServer]);

  if (state === 'idle') return null;

  return (
    <div className="wake-overlay" role="status" aria-live="polite">
      <div className="floating-panel wake-card">
        {state === 'waking' ? (
          <>
            <div className="wake-spinner" aria-hidden="true" />
            <div style={{ fontWeight: 700, fontSize: 16 }}>Starting server…</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
              The backend sleeps after inactivity on the free tier. This usually takes 30–60 seconds—thanks for waiting!
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Elapsed: {elapsedSec}s
            </div>
          </>
        ) : (
          <>
            <div style={{ fontWeight: 700, fontSize: 16 }}>Server is taking longer than expected</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
              It may still be waking up or temporarily unreachable.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button className="primary-btn" onClick={() => checkServer()}>
                Retry
              </button>
              <button className="secondary-btn" onClick={() => setState('idle')}>
                Dismiss
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
