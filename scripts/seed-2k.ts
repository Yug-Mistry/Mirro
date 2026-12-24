/**
 * Seeds a 2,000-object board through the exact REST eval hooks and measures
 * live GET /api/boards/:board_id/objects load time (< 2,000ms target).
 *
 * Usage:
 *   API_URL=http://localhost:4000 pnpm seed:2k
 */
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const TOTAL_OBJECTS = 2000;
const CONCURRENCY = 25;

interface EvalSession {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

async function main(): Promise<void> {
  console.log(`Provisioning eval session at ${API_URL}/api/eval/session ...`);
  const sessRes = await fetch(`${API_URL}/api/eval/session`, { method: 'POST' });
  if (!sessRes.ok) {
    throw new Error(`Failed to create eval session (${sessRes.status}): ${await sessRes.text()}`);
  }
  const session = (await sessRes.json()) as EvalSession;
  console.log(`Board ID: ${session.board_id}`);

  const types = ['sticky', 'rect', 'ellipse', 'text'] as const;
  const startSeed = performance.now();
  let created = 0;

  for (let i = 0; i < TOTAL_OBJECTS; i += CONCURRENCY) {
    const batch = Array.from({ length: Math.min(CONCURRENCY, TOTAL_OBJECTS - i) }, (_, k) => {
      const idx = i + k;
      const col = idx % 50;
      const row = Math.floor(idx / 50);
      const type = types[idx % types.length]!;
      return fetch(`${API_URL}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.editor_token}`,
        },
        body: JSON.stringify({
          type,
          x: col * 240,
          y: row * 190,
          w: type === 'text' ? 180 : 200,
          h: type === 'text' ? 48 : 140,
          text: `Item #${idx + 1}`,
        }),
      }).then((res) => {
        if (!res.ok) throw new Error(`POST object #${idx} failed (${res.status})`);
        created += 1;
      });
    });

    await Promise.all(batch);
    if (created % 250 === 0 || created === TOTAL_OBJECTS) {
      console.log(`Seeded ${created}/${TOTAL_OBJECTS} objects...`);
    }
  }

  const seedMs = Math.round(performance.now() - startSeed);
  console.log(`Seeded ${created} objects in ${seedMs}ms.`);

  const startRead = performance.now();
  const readRes = await fetch(`${API_URL}/api/boards/${session.board_id}/objects`, {
    headers: { authorization: `Bearer ${session.viewer_token}` },
  });
  if (!readRes.ok) {
    throw new Error(`GET objects failed (${readRes.status})`);
  }
  const readData = (await readRes.json()) as { objects: Array<Record<string, unknown>> };
  const readMs = Math.round(performance.now() - startRead);

  console.log(`GET /objects returned ${readData.objects.length} objects in ${readMs}ms.`);
  const sample = readData.objects[0];
  if (sample) {
    const requiredKeys = ['id', 'type', 'x', 'y', 'w', 'h', 'text'];
    const missing = requiredKeys.filter((k) => !(k in sample));
    if (missing.length > 0) {
      throw new Error(`Missing required eval keys: ${missing.join(', ')}`);
    }
  }

  console.log(`Open in browser: http://localhost:5173/boards/${session.board_id}?token=${session.owner_token}`);
  if (readMs >= 2000) {
    console.warn(`WARNING: Load time ${readMs}ms exceeded 2000ms target.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
