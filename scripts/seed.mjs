import 'dotenv/config';
import pg from 'pg';
// Taxonomías base del producto. Cada inserción preserva etiquetas editadas y filas adicionales.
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
// Alérgenos de declaración obligatoria del Código Alimentario Argentino (art. 235 séptimo)
// más lactosa para intolerancias. Taxonomía provisional: F3.2 la revisa con el grafo de derivados.
const allergens = [
  ['gluten', 'Cereales con gluten (TACC)'],
  ['crustaceos', 'Crustáceos'],
  ['huevo', 'Huevo'],
  ['pescado', 'Pescado'],
  ['mani', 'Maní'],
  ['soja', 'Soja'],
  ['leche', 'Leche'],
  ['frutos_secos', 'Frutos secos'],
  ['sulfitos', 'Sulfitos'],
  ['lactosa', 'Lactosa'],
];
// Grupos editoriales del catálogo (PRODUCT.md).
const groups = [
  ['pollo', 'Pollo'],
  ['carne_vacuna', 'Carne vacuna'],
  ['vegetariana', 'Vegetarianas'],
  ['pastas', 'Pastas'],
  ['tartas_tortillas', 'Tartas y tortillas'],
  ['pescado', 'Pescado'],
  ['arroz_cereales', 'Arroz y cereales'],
  ['ensaladas', 'Ensaladas'],
  ['legumbres_guisos', 'Legumbres y guisos'],
  ['cerdo', 'Cerdo'],
];
// Catálogo mínimo para declarar gustos en F2. F3.1 agrega alias, formas, categoría y fuentes.
const ingredients = [
  ['pollo-pechuga', 'Pechuga de pollo'],
  ['pollo-muslo', 'Muslo de pollo'],
  ['vacuna-picada', 'Carne picada vacuna'],
  ['vacuna-nalga', 'Nalga'],
  ['cerdo-bondiola', 'Bondiola de cerdo'],
  ['merluza-filet', 'Filet de merluza'],
  ['atun-lata', 'Atún en lata'],
  ['huevo', 'Huevo'],
  ['leche', 'Leche'],
  ['queso-cremoso', 'Queso cremoso'],
  ['arroz-largo-fino', 'Arroz largo fino'],
  ['fideos-secos', 'Fideos secos'],
  ['harina-trigo', 'Harina de trigo'],
  ['lentejas-secas', 'Lentejas secas'],
  ['garbanzos-secos', 'Garbanzos secos'],
  ['papa', 'Papa'],
  ['batata', 'Batata'],
  ['cebolla', 'Cebolla'],
  ['morron-rojo', 'Morrón rojo'],
  ['tomate', 'Tomate'],
  ['zapallo', 'Zapallo'],
  ['zanahoria', 'Zanahoria'],
  ['zapallito', 'Zapallito'],
  ['espinaca', 'Espinaca'],
  ['choclo', 'Choclo'],
  ['lechuga', 'Lechuga'],
  ['ajo', 'Ajo'],
  ['palta', 'Palta'],
  ['mani', 'Maní'],
];
const sorted = (rows) =>
  rows.map(([code, label], index) => [code, label, index]);
if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL.');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  const insert = async (sql, rows) => {
    const columns = rows[0].map((_, i) => rows.map((row) => row[i]));
    return (await client.query(sql, columns)).rowCount;
  };
  const counts = {
    rubros: await insert(
      'INSERT INTO app.shopping_categories(code,label) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (code) DO NOTHING',
      categories,
    ),
    alérgenos: await insert(
      'INSERT INTO app.allergens(code,label,sort) SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT (code) DO NOTHING',
      sorted(allergens),
    ),
    grupos: await insert(
      'INSERT INTO app.recipe_groups(code,label,sort) SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT (code) DO NOTHING',
      sorted(groups),
    ),
    ingredientes: await insert(
      'INSERT INTO app.ingredients(id,name) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (id) DO NOTHING',
      ingredients,
    ),
  };
  await client.query('COMMIT');
  console.log(
    'Filas incorporadas: ' +
      Object.entries(counts)
        .map(([name, n]) => name + ' ' + n)
        .join(', '),
  );
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
