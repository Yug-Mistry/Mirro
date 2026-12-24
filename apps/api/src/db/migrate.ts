import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function migrate(): Promise<void> {
  const sqlPath = path.join(__dirname, 'migrations', '0001_init.sql');
  const sql = await readFile(sqlPath, 'utf8');
  await pool.query(sql);
  console.log('Migration 0001_init.sql applied successfully.');
}

migrate()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
