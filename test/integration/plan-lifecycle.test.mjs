import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { startHarness } from './harness.mjs';
import { publish, safe } from './fixtures.mjs';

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
const prefs = (overrides = {}) => ({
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
async function member(overrides) {
  const m = await h.member();
  const res = await m.client
    .put('/me/preferences')
    .send(prefs(overrides))
    .expect(200);
  return { ...m, prefs: res.body.preferences };
}
const generate = (m, body = {}) =>
  m.client
    .post('/meal-plans')
    .set('Idempotency-Key', randomUUID())
    .send({
      startDate: day(2),
      days: 7,
      preferencesRevision: m.prefs.revision,
      ...body,
    })
    .expect(201)
    .then((r) => r.body);
const activate = (
  m,
  plan,
  expectedActivePlanId = null,
  confirmPartial = false,
) =>
  m.client
    .post(`/meal-plans/${plan.id}/activate`)
    .send({ expectedActivePlanId, confirmPartial });
const patch = (m, plan, item, body) =>
  m.client
    .patch(`/meal-plans/${plan.id}/items/${item.id}`)
    .send({ expectedRevision: plan.revision, ...body });

const catalog = () =>
  publish(h, [
    ...Array.from({ length: 14 }, (_, i) => safe('Guiso ' + i)),
    safe('Con mayonesa', 'vegetariana', [['mayonesa', 50]]),
  ]);

describe('activación e historial (F6.1)', () => {
  test('activar exige confirmar el activo visto y archiva el anterior', async () => {
    await catalog();
    const m = await member();
    const first = await generate(m);
    expect((await m.client.get('/meal-plans/active')).body.code).toBe(
      'NO_ACTIVE_PLAN',
    );
    const on = await activate(m, first).expect(200);
    expect(on.body).toMatchObject({ status: 'ACTIVE', revision: 2 });
    expect(on.body.activatedAt).not.toBeNull();

    const second = await generate(m);
    const stale = await activate(m, second, null).expect(409);
    expect(stale.body.code).toBe('ACTIVE_PLAN_CHANGED');
    await activate(m, second, first.id).expect(200);
    const old = await m.client.get('/meal-plans/' + first.id).expect(200);
    expect(old.body.status).toBe('ARCHIVED');
    expect((await m.client.get('/meal-plans/active')).body.id).toBe(second.id);
    const history = await m.client
      .get('/meal-plans?status=ARCHIVED')
      .expect(200);
    expect(history.body.items.map((p) => p.id)).toEqual([first.id]);
    const again = await activate(m, old.body, second.id).expect(422);
    expect(again.body.code).toBe('PLAN_NOT_PROPOSED');
    const edit = await patch(m, old.body, old.body.items[0], {
      servings: 3,
    }).expect(422);
    expect(edit.body.code).toBe('PLAN_NOT_EDITABLE');
  });

  test('AC-011: activaciones concurrentes dejan un solo plan activo', async () => {
    await catalog();
    const m = await member();
    const plans = await Promise.all([generate(m), generate(m), generate(m)]);
    const results = await Promise.all(plans.map((p) => activate(m, p, null)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(
      await h.db.mealPlan.count({ where: { userId: m.id, status: 'ACTIVE' } }),
    ).toBe(1);
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.meal_plans SET status = 'ACTIVE', activated_at = now() WHERE user_id = '${m.id}'`,
      ),
    ).rejects.toThrow(/meal_plans_one_active/);
  });

  test('un parcial exige confirmación y un plan vacío no se activa', async () => {
    await publish(h, [safe('Única')]);
    const m = await member();
    const partial = await generate(m);
    expect(partial.counts).toMatchObject({ planned: 1, unfilled: 13 });
    const refused = await activate(m, partial).expect(422);
    expect(refused.body.code).toBe('PARTIAL_CONFIRMATION_REQUIRED');
    await activate(m, partial, null, true).expect(200);
    const allergic = await member({
      restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
    });
    await h.db.$executeRawUnsafe('TRUNCATE app.recipes CASCADE');
    const empty = await generate(allergic);
    const res = await activate(allergic, empty, null, true).expect(422);
    expect(res.body.code).toBe('EMPTY_PLAN');
  });

  test('AC-021: editar la receta no cambia el plan histórico', async () => {
    const m = await member({ minRepeatDays: 0 });
    const recipe = {
      title: 'Papas de la casa',
      description: '',
      steps: ['Hervir.'],
      servings: 2,
      group: 'vegetariana',
      tags: [],
      lines: [
        { ingredientId: 'papa', quantity: '500', unit: 'G', state: 'RAW' },
      ],
    };
    const { id } = (await m.client.post('/recipes').send(recipe).expect(201))
      .body;
    const plan = await generate(m);
    await activate(m, plan).expect(200);
    await m.client
      .put('/recipes/' + id)
      .send({ ...recipe, title: 'Papas renovadas', expectedVersion: 1 })
      .expect(200);
    const read = await m.client.get('/meal-plans/' + plan.id).expect(200);
    expect(read.body.items[0].recipe).toMatchObject({
      version: 1,
      title: 'Papas de la casa',
    });
    const detail = await m.client
      .get(`/meal-plans/${plan.id}/items/${read.body.items[0].id}`)
      .expect(200);
    expect(detail.body.lines).toMatchObject([
      { ingredientId: 'papa', quantity: '500' },
    ]);
  });
});

describe('calendario, porciones y edición (F6.2–F6.3)', () => {
  test('AC-007: duplicar comensales duplica las cantidades de la comida', async () => {
    await catalog();
    const m = await member();
    const plan = await generate(m);
    const item = plan.items[0];
    const before = await m.client
      .get(`/meal-plans/${plan.id}/items/${item.id}`)
      .expect(200);
    // Plantilla: 300 g de papa y 100 g de cebolla para 2 porciones.
    expect(before.body.lines.map((l) => [l.ingredientId, l.quantity])).toEqual([
      ['papa', '300'],
      ['cebolla', '100'],
    ]);
    const edited = await patch(m, plan, item, { servings: 4 }).expect(200);
    expect(edited.body.revision).toBe(plan.revision + 1);
    const after = await m.client
      .get(`/meal-plans/${plan.id}/items/${item.id}`)
      .expect(200);
    expect(after.body.lines.map((l) => l.quantity)).toEqual(['600', '200']);
    expect(after.body.servings).toBe(4);
  });

  test('AC-022: una revisión desactualizada falla sin sobrescribir', async () => {
    await catalog();
    const m = await member();
    const plan = await generate(m);
    await patch(m, plan, plan.items[0], { servings: 3 }).expect(200);
    const stale = await patch(m, plan, plan.items[0], { servings: 5 }).expect(
      409,
    );
    expect(stale.body.code).toBe('PLAN_REVISION_CONFLICT');
    const read = await m.client.get('/meal-plans/' + plan.id).expect(200);
    expect(read.body.items[0].servings).toBe(3);
    // Dos ediciones simultáneas con la misma revisión: una gana.
    const results = await Promise.all([
      patch(m, read.body, read.body.items[1], { servings: 4 }),
      patch(m, read.body, read.body.items[2], { servings: 4 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  test('intercambiar y mover respetan la unicidad de fecha y turno', async () => {
    await catalog();
    const m = await member();
    const plan = await generate(m);
    const [a, b] = [plan.items[0], plan.items[5]];
    const swapped = await m.client
      .post(`/meal-plans/${plan.id}/swap`)
      .send({ expectedRevision: plan.revision, itemIds: [a.id, b.id] })
      .expect(200);
    const byId = Object.fromEntries(swapped.body.items.map((i) => [i.id, i]));
    expect(byId[a.id]).toMatchObject({
      date: a.date,
      slot: a.slot,
      recipe: b.recipe,
    });
    expect(byId[b.id]).toMatchObject({
      date: b.date,
      slot: b.slot,
      recipe: a.recipe,
    });
    const keys = swapped.body.items.map((i) => i.date + i.slot);
    expect(new Set(keys).size).toBe(14);
    await m.client
      .post(`/meal-plans/${plan.id}/swap`)
      .send({ expectedRevision: swapped.body.revision, itemIds: [a.id, a.id] })
      .expect(422);
  });

  test('AC-008/AC-009: reemplazar recalcula y fuera de casa o eliminada no computan', async () => {
    const admin = await h.member('ADMIN');
    const src = 'Ficha sintética de edición';
    const { revision } = (await admin.client.get('/admin/ingredients/papa'))
      .body;
    await admin.client
      .put('/admin/ingredients/papa/composition')
      .send({
        expectedRevision: revision,
        nutrients: [
          { nutrient: 'KCAL', state: 'RAW', per100g: '80', source: src },
        ],
        factors: [],
      })
      .expect(200);
    try {
      await publish(h, [
        { title: 'Puré', grp: 'vegetariana', lines: [['papa', 500]] },
        { title: 'Papas grandes', grp: 'vegetariana', lines: [['papa', 1000]] },
      ]);
      const m = await member({ minRepeatDays: 0 });
      const plan = await generate(m);
      const first = plan.items[0];
      const firstDay = (p) => p.dayTotals.find((d) => d.date === first.date);
      const kcalOf = { 'Puré 1': 200, 'Papas grandes 1': 400 };
      const initial = firstDay(plan);
      expect(initial.meals).toBe(2);

      const alternatives = await m.client
        .get(`/meal-plans/${plan.id}/items/${first.id}/alternatives`)
        .expect(200);
      expect(alternatives.body.length).toBeLessThanOrEqual(3);
      expect(alternatives.body.map((a) => a.recipeId)).not.toContain(
        first.recipe.recipeId,
      );
      const choice = alternatives.body[0];
      const replaced = await patch(m, plan, first, {
        recipeVersionId: choice.versionId,
      }).expect(200);
      const item = replaced.body.items.find((i) => i.id === first.id);
      expect(item).toMatchObject({
        status: 'PLANNED',
        manual: true,
        score: null,
        compatible: true,
      });
      expect(item.perServing.KCAL).toBe(String(kcalOf[choice.title]));
      const second = replaced.body.items.find(
        (i) => i.date === first.date && i.id !== first.id,
      );
      expect(firstDay(replaced.body).totals.KCAL).toBe(
        String(kcalOf[choice.title] + Number(second.perServing.KCAL)),
      );

      const away = await patch(m, replaced.body, item, {
        status: 'AWAY',
      }).expect(200);
      expect(firstDay(away.body)).toMatchObject({
        meals: 1,
        totals: { KCAL: second.perServing.KCAL },
      });
      expect(away.body.counts.away).toBe(1);
      const removed = await patch(m, away.body, second, {
        status: 'REMOVED',
      }).expect(200);
      expect(firstDay(removed.body)).toMatchObject({
        meals: 0,
        totals: { KCAL: '0' },
      });
      expect(removed.body.counts).toMatchObject({ removed: 1, away: 1 });
      const restored = await patch(m, removed.body, second, {
        status: 'PLANNED',
      }).expect(200);
      expect(restored.body.items.find((i) => i.id === second.id).status).toBe(
        'PLANNED',
      );
    } finally {
      await h.db.$executeRawUnsafe(
        "DELETE FROM app.ingredient_nutrients WHERE source = 'Ficha sintética de edición'",
      );
      await h.db.$executeRawUnsafe(
        "UPDATE app.ingredients SET revision = 1 WHERE id = 'papa'",
      );
    }
  });

  test('toda ruta de edición valida compatibilidad y acceso', async () => {
    await catalog();
    const m = await member({ minRepeatDays: 0 });
    const plan = await generate(m);
    const mayonesa = await h.db.recipeVersion.findFirst({
      where: { title: 'Con mayonesa 1' },
      select: { id: true },
    });
    // Sin alergias se puede elegir; luego se declara la alergia.
    const chosen = await patch(m, plan, plan.items[0], {
      recipeVersionId: mayonesa.id,
    }).expect(200);
    const away = await patch(m, chosen.body, plan.items[0], {
      status: 'AWAY',
    }).expect(200);
    await m.client
      .put('/me/preferences')
      .send(
        prefs({
          expectedRevision: m.prefs.revision,
          minRepeatDays: 0,
          restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
        }),
      )
      .expect(200);
    const restore = await patch(m, away.body, plan.items[0], {
      status: 'PLANNED',
    }).expect(422);
    expect(restore.body.code).toBe('INCOMPATIBLE_RECIPE');
    expect(restore.body.message).toContain('alérgeno');
    const choose = await patch(m, away.body, plan.items[1], {
      recipeVersionId: mayonesa.id,
    }).expect(422);
    expect(choose.body.code).toBe('INCOMPATIBLE_RECIPE');

    const other = await member();
    const { id } = (
      await other.client
        .post('/recipes')
        .send({
          title: 'Receta ajena',
          description: '',
          steps: ['Cocinar.'],
          servings: 2,
          group: 'vegetariana',
          tags: [],
          lines: [
            { ingredientId: 'papa', quantity: '100', unit: 'G', state: 'RAW' },
          ],
        })
        .expect(201)
    ).body;
    const foreign = await h.db.recipeVersion.findFirst({
      where: { recipeId: id },
      select: { id: true },
    });
    const denied = await patch(m, away.body, plan.items[1], {
      recipeVersionId: foreign.id,
    }).expect(422);
    expect(denied.body.code).toBe('RECIPE_NOT_AVAILABLE');
    await other.client.get('/meal-plans/' + plan.id).expect(404);
    await other.client
      .patch(`/meal-plans/${plan.id}/items/${plan.items[0].id}`)
      .send({ expectedRevision: away.body.revision, servings: 3 })
      .expect(404);
  });
});

describe('duplicar y revalidar (F6.4)', () => {
  test('AC-023: cambiar restricciones marca de inmediato las comidas incompatibles', async () => {
    await catalog();
    const m = await member({ minRepeatDays: 0 });
    const plan = await generate(m);
    const mayonesa = await h.db.recipeVersion.findFirst({
      where: { title: 'Con mayonesa 1' },
      select: { id: true },
    });
    const chosen = await patch(m, plan, plan.items[3], {
      recipeVersionId: mayonesa.id,
    }).expect(200);
    await activate(m, chosen.body).expect(200);
    await m.client
      .put('/me/preferences')
      .send(
        prefs({
          expectedRevision: m.prefs.revision,
          minRepeatDays: 0,
          restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
        }),
      )
      .expect(200);
    const active = await m.client.get('/meal-plans/active').expect(200);
    expect(active.body.restrictionsOutdated).toBe(true);
    expect(active.body.counts.incompatible).toBe(1);
    const flagged = active.body.items.find((i) => i.compatible === false);
    expect(flagged).toMatchObject({
      id: plan.items[3].id,
      incompatibleReasons: ['ALLERGEN'],
    });
    const day = active.body.dayTotals.find((d) => d.date === flagged.date);
    expect(day.meals).toBe(1);
  });

  test('AC-010: duplicar crea una copia independiente y revalidada', async () => {
    await catalog();
    const m = await member({ minRepeatDays: 0 });
    const plan = await generate(m);
    const mayonesa = await h.db.recipeVersion.findFirst({
      where: { title: 'Con mayonesa 1' },
      select: { id: true },
    });
    const source = (
      await patch(m, plan, plan.items[0], {
        recipeVersionId: mayonesa.id,
      }).expect(200)
    ).body;
    const updated = (
      await m.client
        .put('/me/preferences')
        .send(
          prefs({
            expectedRevision: m.prefs.revision,
            minRepeatDays: 0,
            restrictions: [{ allergen: 'huevo', kind: 'ALLERGY' }],
          }),
        )
        .expect(200)
    ).body.preferences;
    const key = randomUUID();
    const copy = await m.client
      .post(`/meal-plans/${plan.id}/duplicate`)
      .set('Idempotency-Key', key)
      .send({ startDate: day(20), preferencesRevision: updated.revision })
      .expect(201);
    expect(copy.body).toMatchObject({
      status: 'PROPOSED',
      sourcePlanId: plan.id,
      startDate: day(20),
      days: 7,
      restrictionsOutdated: false,
    });
    expect(copy.body.id).not.toBe(plan.id);
    expect(copy.body.items[0]).toMatchObject({
      date: day(20),
      status: 'UNFILLED',
      reason: 'INCOMPATIBLE',
      recipe: null,
    });
    expect(copy.body.items[1].recipe.versionId).toBe(
      source.items[1].recipe.versionId,
    );
    expect(copy.body.items.at(-1).date).toBe(day(26));
    const replay = await m.client
      .post(`/meal-plans/${plan.id}/duplicate`)
      .set('Idempotency-Key', key)
      .send({ startDate: day(20), preferencesRevision: updated.revision })
      .expect(201);
    expect(replay.body.id).toBe(copy.body.id);

    // Independencia: editar la copia no cambia el original.
    await patch(m, copy.body, copy.body.items[1], { servings: 6 }).expect(200);
    const original = await m.client.get('/meal-plans/' + plan.id).expect(200);
    expect(original.body.items[1].servings).toBe(2);
    expect(original.body.items[0].recipe.versionId).toBe(mayonesa.id);
  });
});
