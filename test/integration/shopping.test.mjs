import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { startHarness } from './harness.mjs';
import { publish } from './fixtures.mjs';

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(() => h.reset());

const day = (offset) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
// Todas las plantillas son de 2 porciones; el hogar es de 2 personas.
const arroz = (title, grams, extra = []) => ({
  title,
  grp: 'arroz_cereales',
  lines: [['arroz-largo-fino', grams], ...extra],
});
async function setup({ days = 7, templates, startDate = day(1) }) {
  await publish(h, templates);
  const m = await h.member();
  const prefs = await m.client
    .put('/me/preferences')
    .send({
      expectedRevision: null,
      people: 2,
      diet: 'OMNIVORE',
      minRepeatDays: 7,
      preset: 'BALANCED',
      ingredients: [],
      restrictions: [],
      groupFrequencies: [],
    })
    .expect(200);
  const plan = (
    await m.client
      .post('/meal-plans')
      .set('Idempotency-Key', randomUUID())
      .send({
        startDate,
        days,
        preferencesRevision: prefs.body.preferences.revision,
      })
      .expect(201)
  ).body;
  const active = (
    await m.client
      .post(`/meal-plans/${plan.id}/activate`)
      .send({ expectedActivePlanId: null, confirmPartial: true })
      .expect(200)
  ).body;
  return { m, plan: active };
}
const list = async (m, plan, query = '') =>
  (
    await m.client
      .get(`/meal-plans/${plan.id}/shopping-list${query}`)
      .expect(200)
  ).body;
const rows = (l) =>
  l.sections.flatMap((s) =>
    s.rows.map((r) => ({ ...r, category: s.category })),
  );
const row = (l, id, unit = 'G') =>
  rows(l).find((r) => r.ingredientId === id && r.unit === unit);
const patch = (m, plan, item, body) =>
  m.client
    .patch(`/meal-plans/${plan.id}/items/${item.id}`)
    .send({ expectedRevision: plan.revision, ...body })
    .expect(200)
    .then((r) => r.body);

describe('consolidación (F7.1)', () => {
  test('200 + 300 + 500 g del mismo arroz suman 1 kg por rubro', async () => {
    const { m, plan } = await setup({
      templates: [arroz('A', 200), arroz('B', 300), arroz('C', 500)],
    });
    const l = await list(m, plan);
    expect(l).toMatchObject({ period: 'week', week: 0, show: 'pending' });
    expect(l.sections.map((s) => s.label)).toEqual(['Almacén']);
    expect(row(l, 'arroz-largo-fino')).toMatchObject({
      required: '1000',
      pending: '1000',
      requiredText: '1 kg',
      ediblePortionOnly: true,
    });
  });

  test('AC-007/AC-008/AC-009: porciones, reemplazo y fuera de casa recalculan la lista', async () => {
    const { m, plan } = await setup({
      templates: [arroz('A', 200), arroz('B', 300), arroz('C', 500)],
    });
    const byTitle = Object.fromEntries(
      plan.items.filter((i) => i.recipe).map((i) => [i.recipe.title, i]),
    );
    // A pasa de 2 a 4 porciones: aporta 400 g.
    let current = await patch(m, plan, byTitle['A 1'], { servings: 4 });
    expect(row(await list(m, plan), 'arroz-largo-fino').required).toBe('1200');
    // C se come afuera: sus 500 g se descuentan.
    current = await patch(m, current, byTitle['C 1'], { status: 'AWAY' });
    expect(row(await list(m, plan), 'arroz-largo-fino').required).toBe('700');
    // B se reemplaza por C (500 g).
    const cVersion = byTitle['C 1'].recipe.versionId;
    current = await patch(m, current, byTitle['B 1'], {
      recipeVersionId: cVersion,
    });
    expect(row(await list(m, plan), 'arroz-largo-fino').required).toBe('900');
    // Eliminada tampoco suma.
    await patch(m, current, byTitle['A 1'], { status: 'REMOVED' });
    expect(row(await list(m, plan), 'arroz-largo-fino').required).toBe('500');
  });

  test('unidades y estados incompatibles quedan en líneas separadas', async () => {
    const { m, plan } = await setup({
      templates: [
        {
          title: 'Con aceite',
          grp: 'ensaladas',
          lines: [['aceite-girasol', 30]],
        },
      ],
    });
    const item = plan.items.find((i) => i.recipe);
    const version = await h.db.recipeVersion.findUnique({
      where: { id: item.recipe.versionId },
      select: { id: true },
    });
    await h.db.recipeLine.createMany({
      data: [
        {
          versionId: version.id,
          position: 1,
          ingredientId: 'aceite-girasol',
          quantity: '50',
          unit: 'ML',
          state: 'RAW',
        },
        {
          versionId: version.id,
          position: 2,
          ingredientId: 'aceite-girasol',
          quantity: '1',
          unit: 'UNIT',
          state: 'RAW',
        },
      ],
    });
    const l = await list(m, plan);
    expect(
      rows(l)
        .filter((r) => r.ingredientId === 'aceite-girasol')
        .map((r) => [r.unit, r.requiredText]),
    ).toEqual([
      ['G', '30 g'],
      ['ML', '50 ml'],
      ['UNIT', '1 unidad'],
    ]);
  });
});

describe('períodos y compra parcial (F7.2)', () => {
  const templates = [
    arroz('A', 500, [['papa', 300]]),
    arroz('B', 700, [['papa', 200]]),
  ];
  test('un mes calendario conserva sus compras cuando una semana cruza de mes', async () => {
    const end = new Date(day(2) + 'T12:00:00Z');
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const startDate = end.toISOString().slice(0, 10);
    const first = startDate.slice(0, 7);
    end.setUTCDate(end.getUTCDate() + 1);
    const second = end.toISOString().slice(0, 7);
    const { m, plan } = await setup({
      startDate,
      templates: Array.from({ length: 6 }, (_, i) => arroz('Arroz ' + i, 100)),
    });
    const id = 'arroz-largo-fino';
    const month = (value) => '?period=month&month=' + value + '&show=all';
    expect(row(await list(m, plan, month(first)), id).required).toBe('200');
    expect(row(await list(m, plan, month(second)), id).required).toBe('400');
    const entry = { ingredientId: id, unit: 'G', state: 'RAW', week: 0 };
    const mark = (fields) =>
      m.client
        .put('/meal-plans/' + plan.id + '/purchases')
        .send({ entries: [{ ...entry, ...fields }] })
        .expect(204);
    await mark({ month: second, purchased: '125' });
    expect(row(await list(m, plan, month(first)), id).purchased).toBe('0');
    expect(row(await list(m, plan), id).pending).toBe('475');
    expect(row(await list(m, plan, month(second)), id).pending).toBe('275');
    const url = '/meal-plans/' + plan.id + '/shopping-list';
    expect(
      (
        await m.client
          .get(url + '/text?period=month&month=' + second)
          .expect(200)
      ).text,
    ).toContain('275 g');
    await mark({ purchased: '300' });
    expect(row(await list(m, plan, month(first)), id).purchased).toBe('200');
    expect(row(await list(m, plan, month(second)), id).purchased).toBe('100');
    await m.client.get(url + '?period=month&month=1999-01').expect(422);
  });

  test('rechaza toda la escritura si una línea semanal no pertenece a la lista', async () => {
    const { m, plan } = await setup({ templates });
    const entry = {
      ingredientId: 'papa',
      unit: 'G',
      state: 'RAW',
      week: 0,
      purchased: '100',
    };
    for (const invalid of [
      { ingredientId: 'no-en-catalogo' },
      { unit: 'ML' },
    ]) {
      const response = await m.client
        .put('/meal-plans/' + plan.id + '/purchases')
        .send({ entries: [entry, { ...entry, ...invalid }] })
        .expect(422);
      expect(response.body.code).toBe('NOT_REQUIRED');
    }
    expect(row(await list(m, plan), 'papa').purchased).toBe('0');
  });

  test('rechaza compras de semanas o meses ajenos al período sin escribir nada', async () => {
    // Empieza el día 1 del mes siguiente: las dos semanas caen en un solo mes.
    const start = new Date(day(2) + 'T12:00:00Z');
    start.setUTCMonth(start.getUTCMonth() + 1, 1);
    const startDate = start.toISOString().slice(0, 10);
    const inside = startDate.slice(0, 7);
    start.setUTCMonth(start.getUTCMonth() + 1);
    const after = start.toISOString().slice(0, 7);
    start.setUTCMonth(start.getUTCMonth() - 2);
    const before = start.toISOString().slice(0, 7);
    const { m, plan } = await setup({ days: 14, startDate, templates });
    const valid = {
      ingredientId: 'papa',
      unit: 'G',
      state: 'RAW',
      week: 0,
      month: inside,
      purchased: '100',
    };
    const put = (invalid) =>
      m.client
        .put('/meal-plans/' + plan.id + '/purchases')
        .send({ entries: [valid, { ...valid, ...invalid }] })
        .expect(422);
    expect((await put({ week: 2 })).body.code).toBe('INVALID_WEEK');
    for (const invalid of [
      { month: after },
      { month: before },
      { week: null, month: after },
      { week: 1, month: before },
    ])
      expect((await put(invalid)).body.code).toBe('NOT_REQUIRED');
    // Ningún menú (30 días como máximo) tiene semana 5: la rechaza el esquema.
    await m.client
      .put('/meal-plans/' + plan.id + '/purchases')
      .send({ entries: [{ ...valid, week: 5 }] })
      .expect(400);
    expect(
      await h.db.purchasedQuantity.count({ where: { planId: plan.id } }),
    ).toBe(0);
    const month = await list(m, plan, '?period=month&month=' + inside);
    // Los perecederos conservan su semana dentro del mes.
    expect(
      rows(month)
        .filter((r) => r.ingredientId === 'papa')
        .map((r) => [r.week, r.required, r.purchased]),
    ).toEqual([
      [0, '500', '0'],
      [1, '500', '0'],
    ]);
    await m.client
      .get(
        '/meal-plans/' + plan.id + '/shopping-list?period=month&month=' + after,
      )
      .expect(422);
    await m.client
      .get('/meal-plans/' + plan.id + '/shopping-list?period=week&week=2')
      .expect(422);
  });
  test('el plan consolida no perecederos y separa perecederos por semana', async () => {
    const { m, plan } = await setup({ days: 14, templates });
    const week0 = await list(m, plan, '?period=week&week=0');
    expect(row(week0, 'arroz-largo-fino').required).toBe('1200');
    expect(row(week0, 'papa')).toMatchObject({
      required: '500',
      perishable: true,
      week: 0,
    });
    const all = await list(m, plan, '?period=plan');
    expect(row(all, 'arroz-largo-fino')).toMatchObject({
      required: '2400',
      week: null,
    });
    expect(
      rows(all)
        .filter((r) => r.ingredientId === 'papa')
        .map((r) => [r.week, r.required]),
    ).toEqual([
      [0, '500'],
      [1, '500'],
    ]);
    expect(all.weeks).toHaveLength(2);
    expect(all.subtitle).toContain('Menú completo');
  });

  test('marcar consolidado reparte por semana, alternar vistas no duplica y un aumento queda pendiente', async () => {
    const { m, plan } = await setup({ days: 14, templates });
    const mark = (entries) =>
      m.client.put(`/meal-plans/${plan.id}/purchases`).send({ entries });
    await mark([
      {
        ingredientId: 'arroz-largo-fino',
        unit: 'G',
        state: 'RAW',
        week: null,
        purchased: '1500',
      },
    ]).expect(204);
    const stored = await h.db.purchasedQuantity.findMany({
      where: { planId: plan.id },
      orderBy: { week: 'asc' },
    });
    expect(stored.map((s) => [s.week, s.purchased.toFixed()])).toEqual([
      [0, '1200'],
      [1, '300'],
    ]);
    const all = await list(m, plan, '?period=plan&show=all');
    expect(row(all, 'arroz-largo-fino')).toMatchObject({
      purchased: '1500',
      pending: '900',
    });
    const w0 = await list(m, plan, '?period=week&week=0');
    expect(row(w0, 'arroz-largo-fino')).toBeUndefined();
    const w0all = await list(m, plan, '?period=week&week=0&show=all');
    expect(row(w0all, 'arroz-largo-fino')).toMatchObject({
      purchased: '1200',
      pending: '0',
    });
    const w1 = await list(m, plan, '?period=week&week=1');
    expect(row(w1, 'arroz-largo-fino')).toMatchObject({
      purchased: '300',
      pending: '900',
    });
    // Volver a la vista completa no duplica.
    expect(
      row(await list(m, plan, '?period=plan'), 'arroz-largo-fino').pending,
    ).toBe('900');

    // Una comida de la semana 2 pasa de 2 a 4 porciones: el aumento queda pendiente.
    const fresh = (await m.client.get('/meal-plans/' + plan.id)).body;
    const target = fresh.items.find(
      (i) => i.recipe?.title === 'A 1' && i.date >= day(8),
    );
    await patch(m, fresh, target, { servings: 4 });
    const after = await list(m, plan, '?period=week&week=1');
    expect(row(after, 'arroz-largo-fino')).toMatchObject({
      required: '1700',
      pending: '1400',
    });

    // Fijar es idempotente y 0 borra.
    await mark([
      {
        ingredientId: 'papa',
        unit: 'G',
        state: 'RAW',
        week: 0,
        purchased: '200',
      },
    ]).expect(204);
    await mark([
      {
        ingredientId: 'papa',
        unit: 'G',
        state: 'RAW',
        week: 0,
        purchased: '200',
      },
    ]).expect(204);
    expect(row(await list(m, plan), 'papa').pendingText).toBe('300 g');
    await mark([
      {
        ingredientId: 'papa',
        unit: 'G',
        state: 'RAW',
        week: 0,
        purchased: '0',
      },
    ]).expect(204);
    expect(row(await list(m, plan), 'papa').pending).toBe('500');
    const missing = await mark([
      {
        ingredientId: 'mani',
        unit: 'G',
        state: 'RAW',
        week: null,
        purchased: '1',
      },
    ]).expect(422);
    expect(missing.body.code).toBe('NOT_REQUIRED');
  });

  test('sólo el menú activo registra compras y nadie ve listas ajenas', async () => {
    const { m, plan } = await setup({ templates });
    const other = await h.member();
    await other.client.get(`/meal-plans/${plan.id}/shopping-list`).expect(404);
    for (const output of ['text', 'pdf'])
      await other.client
        .get(`/meal-plans/${plan.id}/shopping-list/${output}`)
        .expect(404);
    await other.client
      .put(`/meal-plans/${plan.id}/purchases`)
      .send({
        entries: [
          {
            ingredientId: 'papa',
            unit: 'G',
            state: 'RAW',
            week: 0,
            purchased: '1',
          },
        ],
      })
      .expect(404);
    const proposal = (
      await m.client
        .post(`/meal-plans/${plan.id}/duplicate`)
        .set('Idempotency-Key', randomUUID())
        .send({ startDate: day(10), preferencesRevision: 1 })
        .expect(201)
    ).body;
    const refused = await m.client
      .put(`/meal-plans/${proposal.id}/purchases`)
      .send({
        entries: [
          {
            ingredientId: 'papa',
            unit: 'G',
            state: 'RAW',
            week: 0,
            purchased: '1',
          },
        ],
      })
      .expect(422);
    expect(refused.body.code).toBe('PLAN_NOT_ACTIVE');
    // La propuesta sí muestra su lista para revisarla antes de activar.
    expect(row(await list(m, proposal), 'papa').required).toBe('500');
  });
  test('dos compras desde el mismo saldo conservan una sola edición', async () => {
    const { m, plan } = await setup({ templates });
    const mark = (purchased) =>
      m.client.put('/meal-plans/' + plan.id + '/purchases').send({
        expectedRevision: plan.revision,
        entries: [
          {
            ingredientId: 'papa',
            unit: 'G',
            state: 'RAW',
            week: 0,
            purchased,
            expectedPurchased: '0',
          },
        ],
      });
    const results = await Promise.all([mark('50'), mark('70')]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
    expect(results.find((r) => r.status === 409).body.code).toBe(
      'SHOPPING_LIST_CHANGED',
    );
    const bought = row(await list(m, plan), 'papa').purchased;
    expect(bought).toBe(results[0].status === 204 ? '50' : '70');
  });
});

describe('compartir y exportar (F7.3)', () => {
  test('la comida incompatible sale de pendientes y conserva la compra registrada', async () => {
    const { m, plan } = await setup({
      templates: [arroz('Arroz de prueba', 500)],
    });
    const url = '/meal-plans/' + plan.id;
    const entry = {
      ingredientId: 'arroz-largo-fino',
      unit: 'G',
      state: 'RAW',
      week: 0,
      purchased: '200',
    };
    await m.client
      .put(url + '/purchases')
      .send({ entries: [entry] })
      .expect(204);
    await m.client
      .put('/me/preferences')
      .send({
        expectedRevision: 1,
        people: 2,
        diet: 'OMNIVORE',
        minRepeatDays: 7,
        preset: 'BALANCED',
        ingredients: [{ ingredientId: entry.ingredientId, kind: 'REJECTED' }],
        restrictions: [],
        groupFrequencies: [],
      })
      .expect(200);
    expect(rows(await list(m, plan))).toEqual([]);
    expect(
      row(await list(m, plan, '?show=all'), entry.ingredientId),
    ).toMatchObject({
      purchased: '200',
      required: '0',
      pending: '0',
    });
    expect(
      (await m.client.get(url + '/shopping-list/text?show=all').expect(200))
        .text,
    ).toContain('ya compraste 200 g');
    await m.client
      .put(url + '/purchases')
      .send({ entries: [{ ...entry, week: null, purchased: '0' }] })
      .expect(204);
    expect(rows(await list(m, plan, '?show=all'))).toEqual([]);
  });
  test('AC-015: texto y PDF salen de la misma lista filtrada', async () => {
    const { m, plan } = await setup({
      templates: [
        arroz('A', 1250, [['papa', 300]]),
        {
          title: 'Ensalada',
          grp: 'ensaladas',
          lines: [
            ['lechuga', 150],
            ['aceite-girasol', 15],
          ],
        },
      ],
    });
    await m.client
      .put(`/meal-plans/${plan.id}/purchases`)
      .send({
        entries: [
          {
            ingredientId: 'papa',
            unit: 'G',
            state: 'RAW',
            week: 0,
            purchased: '100',
          },
        ],
      })
      .expect(204);
    const category = '?category=verduleria&show=pending';
    const json = await list(m, plan, category);
    const text = await m.client
      .get(`/meal-plans/${plan.id}/shopping-list/text${category}`)
      .expect(200);
    expect(text.headers['content-type']).toMatch(/^text\/plain/);
    const lines = text.text.split('\n');
    expect(lines.slice(0, 2)).toEqual(['*Lista de compras*', json.subtitle]);
    // Mismos rubros, en el mismo orden, con coma decimal.
    expect(lines.filter((l) => /^\*.+\*$/.test(l)).slice(1)).toEqual(
      json.sections.map((s) => '*' + s.label + '*'),
    );
    expect(text.text).not.toContain('Arroz largo fino');
    expect(json.sections.map((s) => s.label)).toEqual(['Verdulería']);
    expect(text.text).toContain('• Papa: 200 g');

    const pdf = await m.client
      .get(`/meal-plans/${plan.id}/shopping-list/pdf${category}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(
      'lista-de-compras.pdf',
    );
    const raw = pdf.body.toString('latin1');
    const shown = [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((x) =>
      x[1].replace(/\\([()\\])/g, '$1'),
    );
    expect(shown).toEqual(
      lines
        .filter(Boolean)
        .map((l) => l.replace(/\*/g, '').replace('• ', '- ')),
    );
  });
});
