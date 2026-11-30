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
// más lactosa para intolerancias. Revisión de F3.2 en docs/BUSINESS_RULES.md.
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

// Catálogo de desarrollo. Nombres y alias de uso común, sin contenido de terceros.
// No cuenta como revisión editorial humana (F9.1). Cada presentación es un ID distinto.
// [id, nombre, forma, rubro, perecibilidad, alias]
const P = 'PERISHABLE';
const S = 'SHELF_STABLE';
const ingredients = [
  [
    'pollo-pechuga',
    'Pechuga de pollo',
    'FRESH',
    'carniceria',
    P,
    ['Suprema de pollo'],
  ],
  ['pollo-muslo', 'Muslo de pollo', 'FRESH', 'carniceria', P, ['Pata muslo']],
  [
    'vacuna-picada',
    'Carne picada vacuna',
    'FRESH',
    'carniceria',
    P,
    ['Picada común', 'Carne molida'],
  ],
  ['vacuna-nalga', 'Nalga', 'FRESH', 'carniceria', P, ['Nalga vacuna']],
  ['vacuna-cuadril', 'Cuadril', 'FRESH', 'carniceria', P, []],
  ['vacuna-osobuco', 'Osobuco', 'FRESH', 'carniceria', P, []],
  [
    'cerdo-bondiola',
    'Bondiola de cerdo',
    'FRESH',
    'carniceria',
    P,
    ['Cuello de cerdo'],
  ],
  ['cerdo-carre', 'Carré de cerdo', 'FRESH', 'carniceria', P, []],
  ['merluza-filet', 'Filet de merluza', 'FRESH', 'pescaderia', P, ['Merluza']],
  [
    'merluza-filet-congelado',
    'Filet de merluza congelado',
    'FROZEN',
    'congelados',
    S,
    ['Merluza congelada'],
  ],
  ['atun-lata', 'Atún en lata', 'CANNED', 'almacen', S, ['Atún al natural']],
  ['huevo', 'Huevo', 'FRESH', 'almacen', P, ['Huevos']],
  ['leche', 'Leche', 'FRESH', 'lacteos', P, ['Leche fluida']],
  [
    'queso-cremoso',
    'Queso cremoso',
    'PROCESSED',
    'lacteos',
    P,
    ['Queso fresco'],
  ],
  [
    'queso-rallado',
    'Queso rallado',
    'PROCESSED',
    'lacteos',
    P,
    ['Reggianito rallado'],
  ],
  ['crema-leche', 'Crema de leche', 'PROCESSED', 'lacteos', P, ['Crema']],
  ['manteca', 'Manteca', 'PROCESSED', 'lacteos', P, ['Mantequilla']],
  [
    'yogur-natural',
    'Yogur natural',
    'PROCESSED',
    'lacteos',
    P,
    ['Yogurt natural'],
  ],
  ['ricota', 'Ricota', 'PROCESSED', 'lacteos', P, ['Requesón']],
  [
    'arroz-largo-fino',
    'Arroz largo fino',
    'DRY',
    'almacen',
    S,
    ['Arroz blanco'],
  ],
  ['arroz-integral', 'Arroz integral', 'DRY', 'almacen', S, []],
  ['fideos-secos', 'Fideos secos', 'PROCESSED', 'almacen', S, ['Pasta seca']],
  [
    'harina-trigo',
    'Harina de trigo',
    'FLOUR',
    'almacen',
    S,
    ['Harina 000', 'Harina común'],
  ],
  [
    'harina-maiz',
    'Harina de maíz',
    'FLOUR',
    'almacen',
    S,
    ['Polenta', 'Sémola de maíz'],
  ],
  ['lentejas-secas', 'Lentejas secas', 'DRY', 'almacen', S, ['Lentejas']],
  [
    'lentejas-lata',
    'Lentejas en lata',
    'CANNED',
    'almacen',
    S,
    ['Lentejas cocidas'],
  ],
  ['garbanzos-secos', 'Garbanzos secos', 'DRY', 'almacen', S, ['Garbanzos']],
  ['garbanzos-lata', 'Garbanzos en lata', 'CANNED', 'almacen', S, []],
  [
    'porotos-secos',
    'Porotos secos',
    'DRY',
    'almacen',
    S,
    ['Porotos', 'Alubias', 'Frijoles'],
  ],
  [
    'arvejas-lata',
    'Arvejas en lata',
    'CANNED',
    'almacen',
    S,
    ['Arvejas', 'Guisantes'],
  ],
  [
    'arvejas-congeladas',
    'Arvejas congeladas',
    'FROZEN',
    'congelados',
    S,
    ['Guisantes congelados'],
  ],
  ['choclo', 'Choclo', 'FRESH', 'verduleria', P, ['Maíz', 'Mazorca', 'Elote']],
  [
    'choclo-lata-granos',
    'Choclo en granos en lata',
    'CANNED',
    'almacen',
    S,
    ['Maíz en granos', 'Maíz dulce'],
  ],
  [
    'choclo-lata-cremoso',
    'Choclo cremoso en lata',
    'CANNED',
    'almacen',
    S,
    ['Maíz cremoso', 'Crema de choclo'],
  ],
  ['tomate', 'Tomate', 'FRESH', 'verduleria', P, ['Tomate redondo']],
  [
    'tomate-lata',
    'Tomate perita en lata',
    'CANNED',
    'almacen',
    S,
    ['Tomates pelados', 'Tomate en conserva'],
  ],
  ['pure-tomate', 'Puré de tomate', 'PROCESSED', 'almacen', S, ['Passata']],
  [
    'aceite-girasol',
    'Aceite de girasol',
    'PROCESSED',
    'almacen',
    S,
    ['Aceite'],
  ],
  ['aceite-oliva', 'Aceite de oliva', 'PROCESSED', 'almacen', S, []],
  ['azucar', 'Azúcar', 'PROCESSED', 'almacen', S, []],
  ['mayonesa', 'Mayonesa', 'PROCESSED', 'almacen', S, []],
  ['pan-rallado', 'Pan rallado', 'PROCESSED', 'almacen', S, []],
  ['pan-frances', 'Pan francés', 'PROCESSED', 'panaderia', P, ['Pan']],
  [
    'tapa-tarta',
    'Tapas para tarta',
    'PROCESSED',
    'panaderia',
    P,
    ['Masa para tarta', 'Tapa de tarta'],
  ],
  [
    'tapa-empanada',
    'Tapas para empanadas',
    'PROCESSED',
    'panaderia',
    P,
    ['Discos de empanada', 'Masa para empanadas'],
  ],
  ['mani', 'Maní', 'DRY', 'almacen', S, ['Cacahuate', 'Cacahuete']],
  ['nueces', 'Nueces', 'DRY', 'almacen', S, []],
  [
    'salsa-soja',
    'Salsa de soja',
    'PROCESSED',
    'condimentos',
    S,
    ['Salsa de soya', 'Shoyu'],
  ],
  ['sal-fina', 'Sal fina', 'PROCESSED', 'condimentos', S, ['Sal']],
  [
    'pimienta-negra',
    'Pimienta negra molida',
    'PROCESSED',
    'condimentos',
    S,
    ['Pimienta'],
  ],
  [
    'pimenton',
    'Pimentón',
    'PROCESSED',
    'condimentos',
    S,
    ['Pimentón dulce', 'Paprika'],
  ],
  ['oregano', 'Orégano seco', 'DRY', 'condimentos', S, ['Orégano']],
  ['comino', 'Comino molido', 'PROCESSED', 'condimentos', S, ['Comino']],
  ['papa', 'Papa', 'FRESH', 'verduleria', P, ['Patata']],
  ['batata', 'Batata', 'FRESH', 'verduleria', P, ['Boniato', 'Camote']],
  ['cebolla', 'Cebolla', 'FRESH', 'verduleria', P, []],
  [
    'cebolla-verdeo',
    'Cebolla de verdeo',
    'FRESH',
    'verduleria',
    P,
    ['Cebollín', 'Cebolleta'],
  ],
  [
    'morron-rojo',
    'Morrón rojo',
    'FRESH',
    'verduleria',
    P,
    ['Pimiento rojo', 'Ají morrón rojo'],
  ],
  [
    'morron-verde',
    'Morrón verde',
    'FRESH',
    'verduleria',
    P,
    ['Pimiento verde', 'Ají morrón verde'],
  ],
  ['zapallo', 'Zapallo', 'FRESH', 'verduleria', P, ['Calabaza']],
  ['zanahoria', 'Zanahoria', 'FRESH', 'verduleria', P, []],
  ['zapallito', 'Zapallito', 'FRESH', 'verduleria', P, ['Zapallito redondo']],
  ['zucchini', 'Zucchini', 'FRESH', 'verduleria', P, ['Zuchini', 'Calabacín']],
  ['berenjena', 'Berenjena', 'FRESH', 'verduleria', P, []],
  ['brocoli', 'Brócoli', 'FRESH', 'verduleria', P, ['Brécol']],
  ['repollo', 'Repollo', 'FRESH', 'verduleria', P, ['Col']],
  [
    'champinon',
    'Champiñones',
    'FRESH',
    'verduleria',
    P,
    ['Hongos de París', 'Champiñón'],
  ],
  ['espinaca', 'Espinaca', 'FRESH', 'verduleria', P, []],
  ['espinaca-congelada', 'Espinaca congelada', 'FROZEN', 'congelados', S, []],
  ['acelga', 'Acelga', 'FRESH', 'verduleria', P, []],
  ['lechuga', 'Lechuga', 'FRESH', 'verduleria', P, []],
  ['puerro', 'Puerro', 'FRESH', 'verduleria', P, []],
  ['apio', 'Apio', 'FRESH', 'verduleria', P, []],
  ['ajo', 'Ajo', 'FRESH', 'verduleria', P, []],
  ['perejil', 'Perejil fresco', 'FRESH', 'verduleria', P, ['Perejil']],
  ['limon', 'Limón', 'FRESH', 'verduleria', P, []],
  ['palta', 'Palta', 'FRESH', 'verduleria', P, ['Aguacate']],
];
const SOURCE = 'Semilla de desarrollo Menutina';

// Cobertura de la semilla (F3.2): clase propia de alimentación, alérgenos propios y componentes.
// Ante ambigüedad se elige la opción más restrictiva: las tapas se asumen con grasa vacuna.
// Requiere revisión editorial humana antes de la beta (F9.1). Por defecto: VEGAN sin alérgenos.
const coverage = {
  'pollo-pechuga': ['OMNIVORE'],
  'pollo-muslo': ['OMNIVORE'],
  'vacuna-picada': ['OMNIVORE'],
  'vacuna-nalga': ['OMNIVORE'],
  'vacuna-cuadril': ['OMNIVORE'],
  'vacuna-osobuco': ['OMNIVORE'],
  'cerdo-bondiola': ['OMNIVORE'],
  'cerdo-carre': ['OMNIVORE'],
  'merluza-filet': ['PESCATARIAN', ['pescado']],
  'merluza-filet-congelado': ['PESCATARIAN', ['pescado']],
  'atun-lata': ['PESCATARIAN', ['pescado']],
  huevo: ['VEGETARIAN', ['huevo']],
  leche: ['VEGETARIAN', ['leche', 'lactosa']],
  'queso-cremoso': ['VEGETARIAN', ['leche', 'lactosa']],
  'queso-rallado': ['VEGETARIAN', ['leche', 'lactosa']],
  'crema-leche': ['VEGETARIAN', ['leche', 'lactosa']],
  manteca: ['VEGETARIAN', ['leche', 'lactosa']],
  'yogur-natural': ['VEGETARIAN', ['leche', 'lactosa']],
  ricota: ['VEGETARIAN', ['leche', 'lactosa']],
  'harina-trigo': ['VEGAN', ['gluten']],
  'fideos-secos': ['VEGAN', [], ['harina-trigo']],
  'pan-rallado': ['VEGAN', [], ['harina-trigo']],
  'pan-frances': ['VEGAN', [], ['harina-trigo']],
  'tapa-tarta': ['OMNIVORE', [], ['harina-trigo']],
  'tapa-empanada': ['OMNIVORE', [], ['harina-trigo']],
  mayonesa: ['VEGAN', [], ['huevo', 'aceite-girasol']],
  'salsa-soja': ['VEGAN', ['soja', 'gluten']],
  mani: ['VEGAN', ['mani']],
  nueces: ['VEGAN', ['frutos_secos']],
};
const coverageOf = (id) => {
  const [diet = 'VEGAN', allergens = [], components = []] = coverage[id] ?? [];
  return { diet, allergens, components };
};

/** Réplica de searchKey (src/ingredients/domain/ingredient.ts); db:check compara ambas. */
const searchKey = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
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
    // Upsert por ID estable. Sólo actualiza filas nunca editadas (revision = 1) que difieran.
    ingredientes: await insert(
      `INSERT INTO app.ingredients(id,name,search_key,form,shopping_category,perishability,source,diet_class,coverage_reviewed_at)
       SELECT *, now() FROM unnest($1::text[], $2::text[], $3::text[], $4::app.ingredient_form[], $5::text[], $6::app.perishability[], $7::text[], $8::app.diet_type[])
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, search_key = EXCLUDED.search_key, form = EXCLUDED.form,
         shopping_category = EXCLUDED.shopping_category, perishability = EXCLUDED.perishability, source = EXCLUDED.source,
         diet_class = EXCLUDED.diet_class, coverage_reviewed_at = COALESCE(app.ingredients.coverage_reviewed_at, now()),
         updated_at = now()
       WHERE app.ingredients.revision = 1
         AND (app.ingredients.name, app.ingredients.search_key, app.ingredients.form, app.ingredients.shopping_category,
              app.ingredients.perishability, app.ingredients.source, app.ingredients.diet_class)
         IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.search_key, EXCLUDED.form, EXCLUDED.shopping_category,
              EXCLUDED.perishability, EXCLUDED.source, EXCLUDED.diet_class)`,
      ingredients.map(([id, name, form, category, perishability]) => [
        id,
        name,
        searchKey(name),
        form,
        category,
        perishability,
        SOURCE,
        coverageOf(id).diet,
      ]),
    ),
    alias: await insert(
      `INSERT INTO app.ingredient_aliases(ingredient_id,alias,search_key)
       SELECT a.id, a.alias, a.key FROM unnest($1::text[], $2::text[], $3::text[]) AS a(id, alias, key)
       JOIN app.ingredients i ON i.id = a.id AND i.revision = 1
       ON CONFLICT DO NOTHING`,
      ingredients.flatMap(([id, , , , , aliases]) =>
        aliases.map((alias) => [id, alias, searchKey(alias)]),
      ),
    ),
    alérgenosPropios: await insert(
      `INSERT INTO app.ingredient_allergens(ingredient_id,allergen_code)
       SELECT a.id, a.code FROM unnest($1::text[], $2::text[]) AS a(id, code)
       JOIN app.ingredients i ON i.id = a.id AND i.revision = 1
       ON CONFLICT DO NOTHING`,
      ingredients.flatMap(([id]) =>
        coverageOf(id).allergens.map((code) => [id, code]),
      ),
    ),
    componentes: await insert(
      `INSERT INTO app.ingredient_components(parent_id,component_id)
       SELECT a.parent, a.component FROM unnest($1::text[], $2::text[]) AS a(parent, component)
       JOIN app.ingredients i ON i.id = a.parent AND i.revision = 1
       ON CONFLICT DO NOTHING`,
      ingredients.flatMap(([id]) =>
        coverageOf(id).components.map((component) => [id, component]),
      ),
    ),
  };
  await client.query('COMMIT');
  console.log(
    'Filas incorporadas o actualizadas: ' +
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
