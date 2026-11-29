import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
// Prepara la base dedicada de integración: la crea si falta, migra y siembra.
// Se niega a operar sobre una base cuyo nombre no termine en _test.
const raw = process.env.TEST_DATABASE_URL;
if (!raw) throw new Error('Falta TEST_DATABASE_URL.');
const url = new URL(raw);
const name = decodeURIComponent(url.pathname.slice(1));
if (!/^[a-z0-9_]+_test$/.test(name))
  throw new Error('TEST_DATABASE_URL debe apuntar a una base *_test.');
const admin = new URL(raw);
admin.pathname = '/postgres';
admin.search = '';
const client = new pg.Client({ connectionString: admin.href });
await client.connect();
try {
  const exists = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [name],
  );
  if (!exists.rowCount) await client.query('CREATE DATABASE "' + name + '"');
} finally {
  await client.end();
}
const env = { ...process.env, DATABASE_URL: raw };
for (const args of [
  ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
  ['scripts/seed.mjs'],
]) {
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
