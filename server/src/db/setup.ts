// Creates the tables (npm run db:setup). Safe to run again: the schema uses IF NOT EXISTS.
import { readFile } from 'node:fs/promises';
import { createPool } from './pgTripStore.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Add it to .env, e.g. postgres://you@localhost:5432/navagent');
  process.exit(1);
}

const pool = createPool(url);
try {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  const { rows } = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
  );
  console.log(`Schema ready. Tables: ${rows.map((r) => r.table_name).join(', ')}`);
} catch (e) {
  console.error('Database setup failed:', (e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
