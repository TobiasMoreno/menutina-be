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
  assert.ok(migration.rows[0].n >= 12);
  const taxonomies = await client.query(
    'SELECT (SELECT COUNT(*) FROM app.allergens)::int AS allergens, (SELECT COUNT(*) FROM app.recipe_groups)::int AS groups, (SELECT COUNT(*) FROM app.ingredients)::int AS ingredients',
  );
  assert.ok(taxonomies.rows[0].allergens >= 10);
  assert.ok(taxonomies.rows[0].groups >= 10);
  assert.ok(taxonomies.rows[0].ingredients >= 1);
  // Las claves de búsqueda deben coincidir con searchKey del dominio (réplica en seed.mjs).
  const key = (text) =>
    text
      .normalize('NFD')
      .replace(/\p{Mn}/gu, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  const keys = await client.query(
    'SELECT name AS text, search_key FROM app.ingredients UNION ALL SELECT alias, search_key FROM app.ingredient_aliases',
  );
  const drift = keys.rows.filter((r) => key(r.text) !== r.search_key);
  assert.deepEqual(drift, [], 'Claves de búsqueda desalineadas.');
  const exposed = await client.query(
    "SELECT COUNT(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'app' AND grantee IN ('anon','authenticated','PUBLIC')",
  );
  assert.equal(exposed.rows[0].n, 0);
  console.log('Esquema, migración y privilegios comprobados.');
} finally {
  await client.end();
}
