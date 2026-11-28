import 'dotenv/config';
import assert from 'node:assert/strict';
import pg from 'pg';
if (!process.env.DATABASE_URL) throw Error('Falta DATABASE_URL.');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const table = await client.query(
    "SELECT to_regclass('app.users')::text AS name",
  );
  assert.equal(table.rows[0].name, 'app.users');
  const roles = await client.query(
    "SELECT rolname,has_schema_privilege(rolname,'app','USAGE') AS allowed FROM pg_roles WHERE rolname IN ('anon','authenticated')",
  );
  for (const role of roles.rows) assert.equal(role.allowed, false);
  const migration = await client.query(
    'SELECT COUNT(*)::int AS n FROM app._prisma_migrations WHERE finished_at IS NOT NULL',
  );
  const categories = await client.query(
    'SELECT code FROM app.shopping_categories WHERE code = ANY($1::text[]) ORDER BY code',
    [
      [
        'almacen',
        'carniceria',
        'congelados',
        'condimentos',
        'lacteos',
        'otros',
        'panaderia',
        'pescaderia',
        'verduleria',
      ],
    ],
  );
  assert.equal(categories.rowCount, 9);
  assert.ok(migration.rows[0].n >= 2);
  console.log('Esquema, migración y privilegios comprobados.');
} finally {
  await client.end();
}
