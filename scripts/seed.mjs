import 'dotenv/config';
import pg from 'pg';
// Taxonomía base del producto. Preservar etiquetas editadas y filas adicionales.
const categories = [
  ['carniceria', 'Carnicería'],
  ['verduleria', 'Verdulería'],
  ['pescaderia', 'Pescadería'],
  ['almacen', 'Almacén'],
  ['lacteos', 'Lácteos'],
  ['congelados', 'Congelados'],
  ['panaderia', 'Panadería'],
  ['condimentos', 'Condimentos'],
  ['otros', 'Otros'],
];
if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL.');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const result = await client.query(
    'INSERT INTO app.shopping_categories(code,label) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (code) DO NOTHING',
    [categories.map(([code]) => code), categories.map(([, label]) => label)],
  );
  console.log('Rubros iniciales incorporados: ' + result.rowCount);
} finally {
  await client.end();
}
