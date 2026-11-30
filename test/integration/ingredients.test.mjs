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
  // Alimentos creados por pruebas anteriores. La semilla (revision 1) se conserva.
  await h.db.$executeRawUnsafe(
    "DELETE FROM app.ingredient_components WHERE parent_id IN (SELECT id FROM app.ingredients WHERE source = 'Prueba de integración')",
  );
  await h.db.$executeRawUnsafe(
    "DELETE FROM app.ingredients WHERE source = 'Prueba de integración'",
  );
});

const doc = (overrides = {}) => ({
  id: 'prueba-morron-asado',
  name: 'Morrón asado en frasco',
  form: 'CANNED',
  shoppingCategory: 'almacen',
  perishability: 'SHELF_STABLE',
  available: true,
  source: 'Prueba de integración',
  aliases: ['Pimiento asado'],
  allergens: [],
  components: [],
  dietClass: 'VEGAN',
  coverageReviewed: true,
  ...overrides,
});

describe('alimentos normalizados (F3.1)', () => {
  test('morrón resuelve por alias y conserva presentaciones distintas', async () => {
    const { client } = await h.member();
    const byAccent = await client.get('/ingredients?q=morrón').expect(200);
    const ids = byAccent.body.items.map((i) => i.id);
    expect(ids).toEqual(
      expect.arrayContaining(['morron-rojo', 'morron-verde']),
    );
    const byAlias = await client
      .get('/ingredients?q=PIMIENTO rojo')
      .expect(200);
    expect(byAlias.body.items.map((i) => i.id)).toEqual(['morron-rojo']);
    expect(byAlias.body.items[0]).toMatchObject({
      name: 'Morrón rojo',
      form: 'FRESH',
      shoppingCategory: 'verduleria',
      perishability: 'PERISHABLE',
      aliases: expect.arrayContaining(['Pimiento rojo']),
    });

    const choclo = await client.get('/ingredients?q=maiz').expect(200);
    const forms = Object.fromEntries(
      choclo.body.items.map((i) => [i.id, i.form]),
    );
    expect(forms).toMatchObject({
      choclo: 'FRESH',
      'choclo-lata-granos': 'CANNED',
      'choclo-lata-cremoso': 'CANNED',
      'harina-maiz': 'FLOUR',
    });
    const canned = await client
      .get('/ingredients?q=maiz&form=CANNED')
      .expect(200);
    expect(canned.body.items.map((i) => i.id).sort()).toEqual([
      'choclo-lata-cremoso',
      'choclo-lata-granos',
    ]);
  });

  test('pagina con cursor estable y sin repetir filas', async () => {
    const { client } = await h.member();
    const seen = [];
    let cursor;
    do {
      const res = await client
        .get(
          '/ingredients?category=verduleria&limit=7' +
            (cursor ? '&cursor=' + cursor : ''),
        )
        .expect(200);
      seen.push(...res.body.items.map((i) => i.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    const all = await client
      .get('/ingredients?category=verduleria&limit=100')
      .expect(200);
    expect(seen).toEqual(all.body.items.map((i) => i.id));
    expect(seen.length).toBeGreaterThan(7);
    const bad = await client
      .get('/ingredients?cursor=no-es-cursor')
      .expect(422);
    expect(bad.body.code).toBe('INVALID_CURSOR');
  });

  test('administración crea, edita con revisión, audita y oculta no disponibles', async () => {
    const admin = await h.member('ADMIN');
    const user = await h.member();
    await user.client.post('/admin/ingredients').send(doc()).expect(403);

    const created = await admin.client
      .post('/admin/ingredients')
      .send(doc())
      .expect(201);
    expect(created.body).toMatchObject({
      revision: 1,
      aliases: ['Pimiento asado'],
    });
    const dup = await admin.client
      .post('/admin/ingredients')
      .send(doc())
      .expect(409);
    expect(dup.body.code).toBe('INGREDIENT_EXISTS');

    const found = await user.client
      .get('/ingredients?q=pimiento asado')
      .expect(200);
    expect(found.body.items.map((i) => i.id)).toEqual(['prueba-morron-asado']);

    const { id, ...fields } = doc({ available: false, aliases: [] });
    const updated = await admin.client
      .put('/admin/ingredients/' + id)
      .send({ ...fields, expectedRevision: 1 })
      .expect(200);
    expect(updated.body).toMatchObject({
      revision: 2,
      available: false,
      aliases: [],
    });
    const stale = await admin.client
      .put('/admin/ingredients/' + id)
      .send({ ...fields, expectedRevision: 1 })
      .expect(409);
    expect(stale.body.code).toBe('REVISION_CONFLICT');

    const hidden = await user.client
      .get('/ingredients?q=morron asado')
      .expect(200);
    expect(hidden.body.items).toEqual([]);
    const resolved = await user.client
      .get('/ingredients?ids=' + id)
      .expect(200);
    expect(resolved.body.items[0]).toMatchObject({ id, available: false });
    const listed = await admin.client
      .get('/admin/ingredients?q=morron asado')
      .expect(200);
    expect(listed.body.items.map((i) => i.id)).toEqual([id]);

    const audits = await h.db.auditLog.findMany({
      where: { targetType: 'ingredient', targetId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => [a.action, a.actorId])).toEqual([
      ['ingredient.created', admin.id],
      ['ingredient.updated', admin.id],
    ]);
  });

  test('rechaza rubro inexistente, alias duplicados y campos extra', async () => {
    const admin = await h.member('ADMIN');
    const category = await admin.client
      .post('/admin/ingredients')
      .send(doc({ shoppingCategory: 'joyeria' }))
      .expect(422);
    expect(category.body.code).toBe('UNKNOWN_REFERENCE');
    const alias = await admin.client
      .post('/admin/ingredients')
      .send(doc({ aliases: ['Morrón asado en frasco'] }))
      .expect(422);
    expect(alias.body.code).toBe('DUPLICATED_ALIAS');
    const extra = await admin.client
      .post('/admin/ingredients')
      .send({ ...doc(), revision: 9 })
      .expect(400);
    expect(extra.body.fields).toEqual(['revision']);
  });
});

describe('derivados y alérgenos heredados (F3.2)', () => {
  const derived = (overrides = {}) =>
    doc({
      id: 'prueba-rebozador',
      name: 'Rebozador de prueba',
      form: 'PROCESSED',
      aliases: [],
      allergens: [],
      components: ['pan-rallado', 'mayonesa'],
      dietClass: 'VEGAN',
      coverageReviewed: true,
      ...overrides,
    });

  test('la semilla hereda alérgenos y alimentación por varios niveles', async () => {
    const { client } = await h.member();
    const res = await client
      .get('/ingredients?ids=mayonesa,fideos-secos,tapa-tarta')
      .expect(200);
    const byId = Object.fromEntries(
      res.body.items.map((i) => [i.id, i.evidence]),
    );
    expect(byId.mayonesa).toEqual({
      allergens: ['huevo'],
      dietClass: 'VEGETARIAN',
      complete: true,
      gaps: [],
    });
    expect(byId['fideos-secos']).toMatchObject({
      allergens: ['gluten'],
      dietClass: 'VEGAN',
    });
    expect(byId['tapa-tarta']).toMatchObject({
      allergens: ['gluten'],
      dietClass: 'OMNIVORE',
    });
  });

  test('un derivado nuevo hereda de sus componentes y sin revisión queda incompleto', async () => {
    const admin = await h.member('ADMIN');
    const created = await admin.client
      .post('/admin/ingredients')
      .send(derived())
      .expect(201);
    expect(created.body).toMatchObject({
      ownAllergens: [],
      ownDietClass: 'VEGAN',
      components: ['mayonesa', 'pan-rallado'],
      evidence: {
        allergens: ['gluten', 'huevo'],
        dietClass: 'VEGETARIAN',
        complete: true,
      },
    });
    expect(created.body.coverageReviewedAt).not.toBeNull();

    const pending = await admin.client
      .post('/admin/ingredients')
      .send(
        derived({
          id: 'prueba-sin-revisar',
          name: 'Salsa sin revisar',
          components: [],
          dietClass: null,
          coverageReviewed: false,
        }),
      )
      .expect(201);
    expect(pending.body.evidence).toEqual({
      allergens: [],
      dietClass: null,
      complete: false,
      gaps: [{ kind: 'UNREVIEWED', ingredientIds: ['prueba-sin-revisar'] }],
    });
    // Un derivado de un componente sin revisar hereda la incompletitud.
    const parent = await admin.client
      .post('/admin/ingredients')
      .send(
        derived({
          id: 'prueba-con-salsa',
          name: 'Plato con salsa',
          components: ['prueba-sin-revisar'],
        }),
      )
      .expect(201);
    expect(parent.body.evidence).toMatchObject({
      complete: false,
      dietClass: null,
    });
  });

  test('rechaza ciclos, componentes desconocidos y alérgenos inexistentes', async () => {
    const admin = await h.member('ADMIN');
    await admin.client.post('/admin/ingredients').send(derived()).expect(201);
    const current = await admin.client
      .get('/admin/ingredients/pan-rallado')
      .expect(200);
    const b = current.body;
    const revision = b.revision;
    const cycle = await admin.client
      .put('/admin/ingredients/pan-rallado')
      .send({
        name: b.name,
        form: b.form,
        shoppingCategory: b.shoppingCategory,
        perishability: b.perishability,
        available: b.available,
        source: b.source,
        aliases: b.aliases,
        allergens: b.ownAllergens,
        dietClass: b.ownDietClass,
        coverageReviewed: true,
        components: ['harina-trigo', 'prueba-rebozador'],
        expectedRevision: revision,
      })
      .expect(422);
    expect(cycle.body.code).toBe('COMPONENT_CYCLE');
    expect(cycle.body.message).toContain(
      'pan-rallado → prueba-rebozador → pan-rallado',
    );
    expect(
      (await admin.client.get('/admin/ingredients/pan-rallado')).body.revision,
    ).toBe(revision);

    const unknown = await admin.client
      .post('/admin/ingredients')
      .send(derived({ id: 'prueba-fantasma', components: ['no-existe'] }))
      .expect(422);
    expect(unknown.body.code).toBe('UNKNOWN_REFERENCE');
    const allergen = await admin.client
      .post('/admin/ingredients')
      .send(derived({ id: 'prueba-fantasma', allergens: ['plutonio'] }))
      .expect(422);
    expect(allergen.body.code).toBe('UNKNOWN_REFERENCE');
  });

  test('la base rechaza ciclos aunque el escritor omita la validación', async () => {
    await expect(
      h.db.$executeRawUnsafe(
        "INSERT INTO app.ingredient_components(parent_id, component_id) VALUES ('harina-trigo', 'fideos-secos')",
      ),
    ).rejects.toThrow(/ciclos/);
    await expect(
      h.db.$executeRawUnsafe(
        "INSERT INTO app.ingredient_components(parent_id, component_id) VALUES ('huevo', 'huevo')",
      ),
    ).rejects.toThrow(/ingredient_components_not_self/);
  });
});

describe('composición trazable (F3.3)', () => {
  // Valores sintéticos identificados como tales: no provienen de una tabla con licencia.
  const src = 'Ficha sintética de integración';
  const ficha = {
    nutrients: [
      { nutrient: 'KCAL', state: 'RAW', per100g: '360.5', source: src },
      { nutrient: 'PROTEIN', state: 'RAW', per100g: '7', source: src },
    ],
    factors: [
      {
        kind: 'YIELD',
        fromState: 'RAW',
        toState: 'COOKED',
        value: '2.5',
        source: src,
      },
      {
        kind: 'EDIBLE_FRACTION',
        fromState: 'RAW',
        toState: 'RAW',
        value: '1',
        source: src,
      },
    ],
  };
  test('guarda la ficha con fuente, sube la revisión y audita', async () => {
    const admin = await h.member('ADMIN');
    await admin.client.post('/admin/ingredients').send(doc()).expect(201);
    const empty = await admin.client
      .get('/admin/ingredients/prueba-morron-asado/composition')
      .expect(200);
    expect(empty.body).toEqual({ revision: 1, nutrients: [], factors: [] });
    const saved = await admin.client
      .put('/admin/ingredients/prueba-morron-asado/composition')
      .send({ ...ficha, expectedRevision: 1 })
      .expect(200);
    expect(saved.body.revision).toBe(2);
    expect(saved.body.nutrients).toEqual(ficha.nutrients);
    expect(saved.body.factors).toEqual(expect.arrayContaining(ficha.factors));
    const stale = await admin.client
      .put('/admin/ingredients/prueba-morron-asado/composition')
      .send({ ...ficha, expectedRevision: 1 })
      .expect(409);
    expect(stale.body.code).toBe('REVISION_CONFLICT');
    const actions = await h.db.auditLog.findMany({
      where: { targetId: 'prueba-morron-asado' },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toContain(
      'ingredient.composition_updated',
    );
  });
  test('rechaza factores sin fuente, nulos o incoherentes y textos no decimales', async () => {
    const admin = await h.member('ADMIN');
    await admin.client.post('/admin/ingredients').send(doc()).expect(201);
    const send = (body) =>
      admin.client
        .put('/admin/ingredients/prueba-morron-asado/composition')
        .send({ expectedRevision: 1, nutrients: [], factors: [], ...body });
    const zero = await send({
      factors: [{ ...ficha.factors[0], value: '0' }],
    }).expect(422);
    expect(zero.body.code).toBe('INVALID_FACTOR');
    const backwards = await send({
      factors: [{ ...ficha.factors[0], fromState: 'COOKED', toState: 'RAW' }],
    }).expect(422);
    expect(backwards.body.code).toBe('INVALID_FACTOR');
    const noSource = await send({
      nutrients: [{ ...ficha.nutrients[0], source: '  ' }],
    }).expect(422);
    expect(noSource.body.code).toBe('INVALID_SOURCE');
    const notDecimal = await send({
      nutrients: [{ ...ficha.nutrients[0], per100g: '1e3' }],
    }).expect(400);
    expect(notDecimal.body.fields).toEqual(['nutrients.0.per100g']);
    const user = await h.member();
    await user.client
      .get('/admin/ingredients/prueba-morron-asado/composition')
      .expect(403);
  });
});
