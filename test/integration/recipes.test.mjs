import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { startHarness } from './harness.mjs';

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(async () => {
  await h.reset();
  await h.db.$executeRawUnsafe(
    "DELETE FROM app.ingredient_nutrients WHERE source = 'Ficha sintética de recetas'",
  );
});

const recipe = (overrides = {}) => ({
  title: 'Arroz con pollo',
  description: 'Clásico de entresemana.',
  steps: ['Dorar el pollo.', 'Agregar el arroz y cocinar.'],
  servings: 4,
  group: 'pollo',
  tags: ['olla única'],
  lines: [
    { ingredientId: 'pollo-muslo', quantity: '800', unit: 'G', state: 'RAW' },
    {
      ingredientId: 'arroz-largo-fino',
      quantity: '0.4',
      unit: 'KG',
      state: 'RAW',
      note: 'lavado',
    },
    { ingredientId: 'mayonesa', quantity: '50', unit: 'G', state: 'RAW' },
  ],
  ...overrides,
});

describe('recetas privadas versionadas (F3.4)', () => {
  test('crea con evaluación: alérgenos heredados y nutrición incompleta sin ceros', async () => {
    const { client } = await h.member();
    const created = await client.post('/recipes').send(recipe()).expect(201);
    expect(created.body).toMatchObject({
      visibility: 'PRIVATE',
      origin: 'USER',
      owned: true,
      favorite: false,
      history: [1],
      version: {
        version: 1,
        title: 'Arroz con pollo',
        servings: 4,
        lines: [
          {
            ingredientId: 'pollo-muslo',
            ingredientName: 'Muslo de pollo',
            quantity: '800',
            unit: 'G',
          },
          {
            ingredientId: 'arroz-largo-fino',
            quantity: '0.4',
            unit: 'KG',
            note: 'lavado',
          },
          { ingredientId: 'mayonesa', note: null },
        ],
      },
      evaluation: {
        evidence: {
          allergens: ['huevo'],
          dietClass: 'OMNIVORE',
          complete: true,
        },
        unavailable: [],
      },
    });
    expect(created.body.evaluation.nutrition.kcal).toEqual({
      total: null,
      perServing: null,
      missing: [
        { ingredientId: 'arroz-largo-fino', reason: 'NO_VALUE' },
        { ingredientId: 'mayonesa', reason: 'NO_VALUE' },
        { ingredientId: 'pollo-muslo', reason: 'NO_VALUE' },
      ],
    });
  });

  test('con fichas completas calcula el aporte exacto por porción', async () => {
    const admin = await h.member('ADMIN');
    const src = 'Ficha sintética de recetas';
    for (const [id, kcal] of [
      ['pollo-muslo', '200'],
      ['arroz-largo-fino', '350'],
    ]) {
      const { revision } = (await admin.client.get('/admin/ingredients/' + id))
        .body;
      await admin.client
        .put('/admin/ingredients/' + id + '/composition')
        .send({
          expectedRevision: revision,
          nutrients: [
            { nutrient: 'KCAL', state: 'RAW', per100g: kcal, source: src },
          ],
          factors: [],
        })
        .expect(200);
    }
    const { client } = await h.member();
    const lines = recipe().lines.slice(0, 2);
    const created = await client
      .post('/recipes')
      .send(recipe({ lines }))
      .expect(201);
    // 800 g × 200/100 + 400 g × 350/100 = 1600 + 1400 = 3000 kcal; 4 porciones.
    expect(created.body.evaluation.nutrition.kcal).toEqual({
      total: '3000',
      perServing: '750',
      missing: [],
    });
    expect(created.body.evaluation.nutrition.protein.total).toBeNull();
  });

  test('AC-013/AC-018: sólo la titular consulta, edita, borra o marca su receta privada', async () => {
    const ana = await h.member();
    const beto = await h.member();
    const { id } = (
      await ana.client.post('/recipes').send(recipe()).expect(201)
    ).body;
    for (const call of [
      beto.client.get('/recipes/' + id),
      beto.client
        .put('/recipes/' + id)
        .send({ ...recipe(), expectedVersion: 1 }),
      beto.client.delete('/recipes/' + id),
      beto.client.get('/recipes/' + id + '/versions/1'),
      beto.client.put('/favorites/' + id),
    ]) {
      const res = await call;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('RECIPE_NOT_FOUND');
    }
    const list = await beto.client.get('/recipes?scope=mine').expect(200);
    expect(list.body.items).toEqual([]);
    const favs = await beto.client.get('/recipes?scope=favorites').expect(200);
    expect(favs.body.items).toEqual([]);
    expect((await ana.client.get('/recipes/' + id)).body.version.version).toBe(
      1,
    );
  });

  test('AC-021: editar crea una versión y conserva intacta la anterior', async () => {
    const { client } = await h.member();
    const { id } = (await client.post('/recipes').send(recipe()).expect(201))
      .body;
    const edited = await client
      .put('/recipes/' + id)
      .send({
        ...recipe({ title: 'Arroz con pollo y arvejas', servings: 6 }),
        expectedVersion: 1,
      })
      .expect(200);
    expect(edited.body).toMatchObject({
      history: [1, 2],
      version: { version: 2, servings: 6 },
    });
    const v1 = await client.get('/recipes/' + id + '/versions/1').expect(200);
    expect(v1.body.version).toMatchObject({
      version: 1,
      title: 'Arroz con pollo',
      servings: 4,
    });

    const stale = await client
      .put('/recipes/' + id)
      .send({ ...recipe(), expectedVersion: 1 })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    // La base rechaza modificar una versión aunque el escritor omita la aplicación.
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.recipe_versions SET title = 'Otro' WHERE recipe_id = '${id}' AND version = 1`,
      ),
    ).rejects.toThrow(/inmutables/);
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.recipe_lines SET quantity = 1 WHERE version_id IN (SELECT id FROM app.recipe_versions WHERE recipe_id = '${id}')`,
      ),
    ).rejects.toThrow(/inmutables/);
  });

  test('dos ediciones simultáneas con la misma versión esperada: una gana y otra recibe 409', async () => {
    const { client } = await h.member();
    const { id } = (await client.post('/recipes').send(recipe()).expect(201))
      .body;
    const results = await Promise.all(
      ['A', 'B', 'C'].map((suffix) =>
        client.put('/recipes/' + id).send({
          ...recipe({ title: 'Versión ' + suffix }),
          expectedVersion: 1,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const versions = await h.db.recipeVersion.count({
      where: { recipeId: id },
    });
    expect(versions).toBe(2);
  });

  test('favoritos idempotentes y borrar retira la receta de listados', async () => {
    const { client } = await h.member();
    const { id } = (await client.post('/recipes').send(recipe()).expect(201))
      .body;
    await client.put('/favorites/' + id).expect(204);
    await client.put('/favorites/' + id).expect(204);
    expect(await h.db.recipeFavorite.count({ where: { recipeId: id } })).toBe(
      1,
    );
    const favs = await client.get('/recipes?scope=favorites').expect(200);
    expect(favs.body.items).toMatchObject([
      { id, favorite: true, evidence: { allergens: ['huevo'] } },
    ]);
    await client.delete('/favorites/' + id).expect(204);
    await client.delete('/favorites/' + id).expect(204);
    expect((await client.get('/recipes/' + id)).body.favorite).toBe(false);

    await client.put('/favorites/' + id).expect(204);
    await client.delete('/recipes/' + id).expect(204);
    await client.get('/recipes/' + id).expect(404);
    await client.delete('/recipes/' + id).expect(404);
    expect((await client.get('/recipes?scope=mine')).body.items).toEqual([]);
    expect(await h.db.recipeFavorite.count({ where: { recipeId: id } })).toBe(
      0,
    );
    // Las versiones se conservan para planes futuros del titular.
    expect(await h.db.recipeVersion.count({ where: { recipeId: id } })).toBe(1);
  });

  test('valida ingredientes por ID, disponibilidad y grupo', async () => {
    const admin = await h.member('ADMIN');
    const { client } = await h.member();
    const unknown = await client
      .post('/recipes')
      .send(
        recipe({
          lines: [
            {
              ingredientId: 'unicornio',
              quantity: '1',
              unit: 'G',
              state: 'RAW',
            },
          ],
        }),
      )
      .expect(422);
    expect(unknown.body.code).toBe('UNKNOWN_REFERENCE');
    const group = await client
      .post('/recipes')
      .send(recipe({ group: 'postres' }))
      .expect(422);
    expect(group.body.code).toBe('UNKNOWN_REFERENCE');
    const bad = await client
      .post('/recipes')
      .send(
        recipe({
          lines: [
            { ingredientId: 'papa', quantity: '-2', unit: 'G', state: 'RAW' },
          ],
        }),
      )
      .expect(400);
    expect(bad.body.fields).toEqual(['lines.0.quantity']);

    const papa = (await admin.client.get('/admin/ingredients/papa')).body;
    const toggle = (available, expectedRevision) =>
      admin.client
        .put('/admin/ingredients/papa')
        .send({
          name: papa.name,
          form: papa.form,
          shoppingCategory: papa.shoppingCategory,
          perishability: papa.perishability,
          available,
          source: papa.source,
          aliases: papa.aliases,
          allergens: papa.ownAllergens,
          components: papa.components,
          dietClass: papa.ownDietClass,
          coverageReviewed: true,
          expectedRevision,
        })
        .expect(200);
    const withPapa = recipe({
      lines: [
        { ingredientId: 'papa', quantity: '1', unit: 'KG', state: 'RAW' },
      ],
    });
    const { id } = (await client.post('/recipes').send(withPapa).expect(201))
      .body;
    const off = await toggle(false, papa.revision);
    try {
      const unavailable = await client
        .post('/recipes')
        .send(withPapa)
        .expect(422);
      expect(unavailable.body.code).toBe('UNAVAILABLE_INGREDIENT');
      const existing = await client.get('/recipes/' + id).expect(200);
      expect(existing.body.evaluation.unavailable).toEqual(['papa']);
      expect(existing.body.version.lines[0].available).toBe(false);
    } finally {
      await toggle(true, off.body.revision);
      // Restaura la fila de semilla para que db:seed la siga administrando.
      await h.db.$executeRawUnsafe(
        "UPDATE app.ingredients SET revision = 1 WHERE id = 'papa'",
      );
    }
  });

  test('busca por título sin tildes y pagina con cursor', async () => {
    const { client } = await h.member();
    for (const title of [
      'Guiso de lentejas',
      'Tarta de zapallitos',
      'Milanesas al horno',
      'Ñoquis caseros',
    ])
      await client.post('/recipes').send(recipe({ title })).expect(201);
    const found = await client.get('/recipes?q=noquis').expect(200);
    expect(found.body.items.map((i) => i.title)).toEqual(['Ñoquis caseros']);
    const first = await client.get('/recipes?limit=3').expect(200);
    expect(first.body.items).toHaveLength(3);
    const rest = await client
      .get('/recipes?limit=3&cursor=' + first.body.nextCursor)
      .expect(200);
    expect(rest.body.nextCursor).toBeNull();
    expect(
      [...first.body.items, ...rest.body.items].map((i) => i.title),
    ).toEqual([
      'Guiso de lentejas',
      'Milanesas al horno',
      'Ñoquis caseros',
      'Tarta de zapallitos',
    ]);
  });

  test('exportación incluye recetas y la eliminación de cuenta las borra en cascada', async () => {
    const ana = await h.member();
    const { id } = (
      await ana.client.post('/recipes').send(recipe()).expect(201)
    ).body;
    await ana.client.put('/favorites/' + id).expect(204);
    const exported = await ana.client.get('/me/export').expect(200);
    expect(exported.body.recipes).toMatchObject([
      {
        id,
        deletedAt: null,
        versions: [
          { version: 1, lines: [{ quantity: '800' }, { quantity: '0.4' }, {}] },
        ],
      },
    ]);
    expect(exported.body.favorites).toMatchObject([{ recipeId: id }]);
    await ana.client.delete('/me').send({ confirm: 'ELIMINAR' }).expect(200);
    expect(await h.db.recipe.count({ where: { id } })).toBe(0);
    expect(await h.db.recipeVersion.count({ where: { recipeId: id } })).toBe(0);
  });
});
