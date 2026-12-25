import { expect, test, type BrowserContext } from '@playwright/test';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:5173';

interface EvalSession {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

async function createSession(): Promise<EvalSession> {
  const res = await fetch(`${API_URL}/api/eval/session`, { method: 'POST' });
  expect(res.ok).toBe(true);
  return (await res.json()) as EvalSession;
}

async function getObjects(boardId: string, token: string): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(`${API_URL}/api/boards/${boardId}/objects`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.ok).toBe(true);
  const data = (await res.json()) as { objects: Array<Record<string, unknown>> };
  return data.objects;
}

test.describe('Mirro E2E Evaluation Suite', () => {
  test('6 browsers edit concurrently with zero lost edits', async ({ browser }) => {
    const session = await createSession();
    const contexts: BrowserContext[] = [];

    try {
      // Open 6 independent browser contexts on the same board
      const pages = await Promise.all(
        Array.from({ length: 6 }, async (_, idx) => {
          const ctx = await browser.newContext();
          contexts.push(ctx);
          const page = await ctx.newPage();
          const token = idx === 0 ? session.owner_token : session.editor_token;
          await page.goto(`${WEB_URL}/boards/${session.board_id}?token=${token}`);
          await expect(page.getByText('Connected')).toBeVisible({ timeout: 15_000 });
          return page;
        }),
      );

      // Each browser creates a sticky note via the canvas UI concurrently
      await Promise.all(
        pages.map(async (page, idx) => {
          await page.keyboard.press('s');
          await page.mouse.click(260 + idx * 140, 300);
        }),
      );

      // Also hit REST POST concurrently to verify single CRDT write path
      await Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          fetch(`${API_URL}/api/boards/${session.board_id}/objects`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${session.editor_token}`,
            },
            body: JSON.stringify({
              type: 'rect',
              x: 100 + idx * 200,
              y: 520,
              w: 160,
              h: 90,
              text: `REST #${idx + 1}`,
            }),
          }).then((r) => expect(r.status).toBe(201)),
        ),
      );

      // Verify all 12 objects converged across REST and every browser
      await expect
        .poll(async () => (await getObjects(session.board_id, session.viewer_token)).length, {
          timeout: 15_000,
        })
        .toBe(12);

      for (const page of pages) {
        await expect(page.getByText('12 objects')).toBeVisible({ timeout: 15_000 });
      }
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
    }
  });

  test('offline edits queue locally and merge on reconnect', async ({ browser }) => {
    const session = await createSession();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();

    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();

      await pageA.goto(`${WEB_URL}/boards/${session.board_id}?token=${session.owner_token}`);
      await pageB.goto(`${WEB_URL}/boards/${session.board_id}?token=${session.editor_token}`);
      await expect(pageA.getByText('Connected')).toBeVisible({ timeout: 15_000 });
      await expect(pageB.getByText('Connected')).toBeVisible({ timeout: 15_000 });

      // Go offline on A, create a sticky note
      await ctxA.setOffline(true);
      await expect(pageA.getByText('Offline — queued')).toBeVisible({ timeout: 10_000 });
      await pageA.keyboard.press('s');
      await pageA.mouse.click(420, 320);

      // Reconnect A and verify B receives the offline edit
      await ctxA.setOffline(false);
      await expect(pageA.getByText('Connected')).toBeVisible({ timeout: 15_000 });
      await expect(pageB.getByText('1 objects')).toBeVisible({ timeout: 15_000 });

      const objects = await getObjects(session.board_id, session.viewer_token);
      expect(objects).toHaveLength(1);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('RBAC enforces viewer/commenter restrictions on UI and REST', async ({ browser }) => {
    const session = await createSession();

    // REST 403 checks
    for (const token of [session.commenter_token, session.viewer_token]) {
      const res = await fetch(`${API_URL}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'denied' }),
      });
      expect(res.status).toBe(403);
    }

    // PATCH 404 on unknown object ID
    const patchRes = await fetch(`${API_URL}/api/boards/${session.board_id}/objects/does-not-exist`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.editor_token}`,
      },
      body: JSON.stringify({ text: 'missing' }),
    });
    expect(patchRes.status).toBe(404);

    // Owner-only Clear button hidden for viewer
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${WEB_URL}/boards/${session.board_id}?token=${session.viewer_token}`);
      await expect(page.getByText('Connected')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Clear' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('2,000-object board loads in under 2 seconds and pans without errors', async ({ browser }) => {
    const session = await createSession();
    const total = 2000;
    const batchSize = 50;

    for (let i = 0; i < total; i += batchSize) {
      await Promise.all(
        Array.from({ length: batchSize }, (_, k) => {
          const idx = i + k;
          return fetch(`${API_URL}/api/boards/${session.board_id}/objects`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${session.editor_token}`,
            },
            body: JSON.stringify({
              type: 'sticky',
              x: (idx % 50) * 230,
              y: Math.floor(idx / 50) * 180,
              w: 200,
              h: 140,
              text: `Obj ${idx + 1}`,
            }),
          });
        }),
      );
    }

    const ctx = await browser.newContext();
    const errors: string[] = [];
    try {
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });

      const t0 = Date.now();
      await page.goto(`${WEB_URL}/boards/${session.board_id}?token=${session.viewer_token}`);
      await expect(page.getByText('2000 objects')).toBeVisible({ timeout: 10_000 });
      const loadMs = Date.now() - t0;

      // Pan horizontally & vertically across the canvas
      await page.mouse.move(720, 450);
      await page.mouse.wheel(400, 300);
      await page.mouse.wheel(-200, -150);

      expect(loadMs).toBeLessThan(2000);
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
