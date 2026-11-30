import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { startHarness } from './harness.mjs';
import { publish as publishFixture, safe } from './fixtures.mjs';
import { PrismaPlanningStore } from '../../dist/planning/infrastructure/prisma-planning.store.js';

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(async () => {
  await h.reset();
  await h.db.$executeRawUnsafe(
    "DELETE FROM app.ingredient_nutrients WHERE source = 'Ficha sintética de planificación'",
  );
});

const publish = (templates, count) => publishFixture(h, templates, count);
const preferences = (overrides = {}) => ({
  expectedRevision: null,
  people: 2,
  diet: 'OMNIVORE',
  minRepeatDays: 7,
  preset: 'BALANCED',
  ingredients: [],
  restrictions: [],
  groupFrequencies: [],
  ...overrides,
});
async function memberWithPreferences(overrides) {
  const m = await h.member();
  const res = await m.client
    .put('/me/preferences')
    .send(preferences(overrides))
    .expect(200);
  return { ...m, revision: res.body.preferences.revision };
}
const start = () => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 2);
  return d.toISOString().slice(0, 10);
};
const generate = (m, body = {}, key = randomUUID()) =>
  m.client
    .post('/meal-plans')
    .set('Idempotency-Key', key)
    .send({
      startDate: start(),
      days: 7,
      preferencesRevision: m.revision,
      ...body,
    });

describe('generación de menús (F4)', () => {
  test.each([
    [7, 14],
    [14, 28],
    [30, 60],
  ])(
    'AC-001–003: %i días producen %i comidas fechadas con catálogo suficiente',
    async (days, meals) => {
      await publish(Array.from({ length: 16 }, (_, i) => safe('Guiso ' + i)));
      const m = await memberWithPreferences();
      const res = await generate(m, { days }).expect(201);
      expect(res.body).toMatchObject({
        status: 'PROPOSED',
        days,
        people: 2,
        filledCount: meals,
        unfilledCount: 0,
        algorithmVersion: 'greedy-v1',
        exclusions: { candidates: 16, eligible: 16, reasons: {} },
      });
      const dates = res.body.items.map((i) => i.date + ':' + i.slot);
      expect(new Set(dates).size).toBe(meals);
      expect(res.body.items[0]).toMatchObject({
        date: start(),
        slot: 'LUNCH',
        status: 'PLANNED',
        servings: 2,
        recipe: { version: 1 },
      });
      // Intervalo mínimo de 7 días entre repeticiones.
      const last = new Map();
      for (const item of res.body.items) {
        const day = Math.round(
          (Date.parse(item.date) - Date.parse(start())) / 86_400_000,
        );
        const prev = last.get(item.recipe.recipeId);
        if (prev !== undefined) expect(day - prev).toBeGreaterThanOrEqual(7);
        last.set(item.recipe.recipeId, day);
      }
      const read = await m.client.get('/meal-plans/' + res.body.id).expect(200);
      expect(read.body).toEqual(res.body);
    },
  );

  test('AC-004–006 y AC-025: excluye por restricciones sin relajarlas y explica los huecos', async () => {
    await publish([
      safe('Apta A'),
      safe('Apta B'),
      safe('Con mayonesa', 'vegetariana', [['mayonesa', 50]]),
      safe('Tarta con tapa', 'tartas_tortillas', [['tapa-tarta', 200]]),
      safe('Con morrón', 'vegetariana', [['morron-rojo', 100]]),
      safe('Merluza', 'pescado', [['merluza-filet', 300]]),
    ]);
    // Alimento sin revisar: la receta queda con evidencia insuficiente.
    await h.db.$executeRawUnsafe(
      "UPDATE app.ingredients SET coverage_reviewed_at = NULL WHERE id = 'zanahoria'",
    );
    try {
      await publish([safe('Sin revisar', 'vegetariana', [['zanahoria', 80]])]);
      const m = await memberWithPreferences({
        diet: 'VEGETARIAN',
        ingredients: [{ ingredientId: 'morron-rojo', kind: 'REJECTED' }],
        restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
      });
      const res = await generate(m).expect(201);
      const titles = new Set(
        res.body.items.filter((i) => i.recipe).map((i) => i.recipe.title),
      );
      expect(titles).toEqual(new Set(['Apta A 1', 'Apta B 1']));
      expect(res.body.exclusions).toEqual({
        candidates: 7,
        eligible: 2,
        reasons: {
          ALLERGEN: 1,
          DIET: 2,
          REJECTED_INGREDIENT: 1,
          INSUFFICIENT_EVIDENCE: 1,
        },
      });
      expect(res.body.filledCount).toBe(2);
      expect(res.body.unfilledCount).toBe(12);
      expect(
        new Set(res.body.items.filter((i) => !i.recipe).map((i) => i.reason)),
      ).toEqual(new Set(['REPEAT_INTERVAL']));
    } finally {
      await h.db.$executeRawUnsafe(
        "UPDATE app.ingredients SET coverage_reviewed_at = now() WHERE id = 'zanahoria'",
      );
    }
  });

  test('sin recetas aptas propone huecos con motivo y no inventa comidas', async () => {
    await publish([safe('Con mayonesa', 'vegetariana', [['mayonesa', 50]])]);
    const m = await memberWithPreferences({
      restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
    });
    const res = await generate(m).expect(201);
    expect(res.body.filledCount).toBe(0);
    expect(
      res.body.items.every((i) => i.reason === 'NO_ELIGIBLE_RECIPES'),
    ).toBe(true);
  });

  test('incluye recetas propias y nunca recetas privadas ajenas (AC-013)', async () => {
    const ana = await memberWithPreferences({ minRepeatDays: 0 });
    const beto = await memberWithPreferences({ minRepeatDays: 0 });
    const recipe = (title) => ({
      title,
      description: '',
      steps: ['Cocinar.'],
      servings: 2,
      group: 'vegetariana',
      tags: [],
      lines: [
        { ingredientId: 'papa', quantity: '500', unit: 'G', state: 'RAW' },
      ],
    });
    await ana.client.post('/recipes').send(recipe('Papas de Ana')).expect(201);
    await beto.client
      .post('/recipes')
      .send(recipe('Papas de Beto'))
      .expect(201);
    const plan = await generate(ana).expect(201);
    expect(new Set(plan.body.items.map((i) => i.recipe?.title))).toEqual(
      new Set(['Papas de Ana']),
    );
    await beto.client.get('/meal-plans/' + plan.body.id).expect(404);
    expect((await beto.client.get('/meal-plans')).body.items).toEqual([]);
    expect((await ana.client.get('/meal-plans')).body.items).toHaveLength(1);
  });

  test('idempotencia, revisión de preferencias y fechas válidas', async () => {
    await publish(Array.from({ length: 14 }, (_, i) => safe('Plato ' + i)));
    const m = await memberWithPreferences();
    const key = 'clave-' + randomUUID();
    const first = await generate(m, {}, key).expect(201);
    const again = await generate(m, {}, key).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(await h.db.mealPlan.count({ where: { userId: m.id } })).toBe(1);
    const other = await generate(m, { days: 14 }, key).expect(409);
    expect(other.body.code).toBe('IDEMPOTENCY_CONFLICT');

    const missing = await m.client
      .post('/meal-plans')
      .send({ startDate: start(), days: 7, preferencesRevision: m.revision })
      .expect(400);
    expect(missing.body.fields).toEqual(['Idempotency-Key']);
    const stale = await generate(m, {
      preferencesRevision: m.revision + 1,
    }).expect(409);
    expect(stale.body.code).toBe('REVISION_CONFLICT');
    const past = await generate(m, { startDate: '2020-01-01' }).expect(422);
    expect(past.body.code).toBe('DATE_OUT_OF_RANGE');
    const bad = await generate(m, { startDate: '2027-02-30' }).expect(422);
    expect(bad.body.code).toBe('INVALID_DATE');
    await generate(m, { days: 10 }).expect(400);
  });

  test('al guardar revalida la revisión de preferencias dentro de la transacción', async () => {
    const m = await memberWithPreferences();
    // Otra sesión edita las preferencias después de la selección.
    await m.client
      .put('/me/preferences')
      .send(preferences({ expectedRevision: m.revision, people: 4 }))
      .expect(200);
    const store = new PrismaPlanningStore(h.db);
    const result = await store.create(m.id, {
      startDate: start(),
      days: 7,
      people: 2,
      preset: 'BALANCED',
      weights: { taste: 1, nutrition: 1, shopping: 1 },
      seed: 1,
      algorithmVersion: 'greedy-v1',
      preferencesRevision: m.revision,
      restrictionsRevision: 1,
      idempotencyKey: 'revalidacion-1',
      requestHash: 'x',
      exclusions: { candidates: 0, eligible: 0, reasons: {} },
      items: Array.from({ length: 14 }, (_, i) => ({
        date: start(),
        slot: i % 2 ? 'DINNER' : 'LUNCH',
        status: 'UNFILLED',
        reason: 'NO_ELIGIBLE_RECIPES',
      })).slice(0, 2),
    });
    expect(result).toBe('STALE');
    expect(await h.db.mealPlan.count({ where: { userId: m.id } })).toBe(0);
  });

  test('misma semilla reproduce el menú; otra semilla puede cambiarlo', async () => {
    await publish(Array.from({ length: 30 }, (_, i) => safe('Plato ' + i)));
    const m = await memberWithPreferences();
    const titles = (res) => res.body.items.map((i) => i.recipe?.title).join();
    const a = await generate(m, { seed: 11 }).expect(201);
    const b = await generate(m, { seed: 11 }).expect(201);
    const c = await generate(m, { seed: 12 }).expect(201);
    expect(a.body.id).not.toBe(b.body.id);
    expect(titles(a)).toBe(titles(b));
    expect(titles(c)).not.toBe(titles(a));
    expect(a.body.seed).toBe(11);
  });

  test('AC-017: con objetivo informa desvío exacto y aporte desconocido', async () => {
    const admin = await h.member('ADMIN');
    const src = 'Ficha sintética de planificación';
    for (const [id, kcal] of [
      ['papa', '80'],
      ['cebolla', '40'],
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
    try {
      await publish([
        safe('Con kcal'),
        safe('Sin dato', 'vegetariana', [['ajo', 10]]),
      ]);
      // Dos recetas y repetición mínima de un día: ambas aparecen cada día.
      const m = await memberWithPreferences({ minRepeatDays: 1 });
      await m.client
        .put('/me/nutrition-goals')
        .send({
          expectedRevision: null,
          kcal: 2000,
          proteinG: null,
          carbsG: null,
          fatG: null,
          coveragePct: 60,
          lunchSharePct: 50,
        })
        .expect(200);
      const res = await generate(m).expect(201);
      const byTitle = Object.fromEntries(
        res.body.items.map((i) => [i.recipe.title, i.score]),
      );
      // 300 g × 80/100 + 100 g × 40/100 = 280 kcal en 2 porciones = 140; objetivo 600.
      expect(byTitle['Con kcal 1']).toMatchObject({
        deviations: { KCAL: '-460' },
        unknown: [],
      });
      expect(byTitle['Con kcal 1'].nutrition).toBeCloseTo(140 / 600, 4);
      expect(byTitle['Sin dato 1']).toMatchObject({
        nutrition: 0,
        deviations: { KCAL: null },
        unknown: ['KCAL'],
      });
    } finally {
      for (const id of ['papa', 'cebolla'])
        await h.db.$executeRawUnsafe(
          `UPDATE app.ingredients SET revision = 1 WHERE id = '${id}'`,
        );
    }
  });

  test('carga: 300 versiones y 60 turnos dentro del presupuesto', async () => {
    const groups = [
      'pollo',
      'carne_vacuna',
      'vegetariana',
      'pastas',
      'tartas_tortillas',
      'pescado',
      'arroz_cereales',
      'ensaladas',
      'legumbres_guisos',
      'cerdo',
    ];
    const ingredients = [
      'papa',
      'cebolla',
      'zanahoria',
      'tomate',
      'zapallo',
      'arroz-largo-fino',
      'lentejas-secas',
      'huevo',
      'pollo-muslo',
      'merluza-filet',
    ];
    await publish(
      groups.map((grp, i) => ({
        title: 'Carga ' + grp,
        grp,
        lines: [0, 3, 7].map((k) => [
          ingredients[(i + k) % ingredients.length],
          150,
        ]),
      })),
      30,
    );
    const m = await memberWithPreferences({
      groupFrequencies: [{ group: 'pescado', perWeek: 2 }],
    });
    const durations = [];
    let last;
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      last = await generate(m, { days: 30 }).expect(201);
      durations.push(performance.now() - t0);
    }
    expect(last.body.exclusions.candidates).toBe(300);
    expect(last.body.filledCount).toBe(60);
    console.info(
      JSON.stringify({
        carga: '300 versiones, 60 turnos',
        ms: durations.map(Math.round),
      }),
    );
    expect(Math.max(...durations)).toBeLessThan(3000);
  });

  test('la exportación incluye los planes y eliminar la cuenta los borra', async () => {
    await publish(Array.from({ length: 14 }, (_, i) => safe('Plato ' + i)));
    const m = await memberWithPreferences();
    const plan = await generate(m).expect(201);
    const exported = await m.client.get('/me/export').expect(200);
    expect(exported.body.mealPlans).toMatchObject([
      { id: plan.body.id, days: 7, items: expect.any(Array) },
    ]);
    expect(exported.body.mealPlans[0]).not.toHaveProperty('idempotencyKey');
    await m.client.delete('/me').send({ confirm: 'ELIMINAR' }).expect(200);
    expect(await h.db.mealPlan.count({ where: { id: plan.body.id } })).toBe(0);
  });
});
