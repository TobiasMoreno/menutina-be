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

async function activePlan(m, restrictions = []) {
  const prefs = await m.client
    .put('/me/preferences')
    .send({
      expectedRevision: null,
      people: 2,
      diet: 'OMNIVORE',
      minRepeatDays: 7,
      preset: 'BALANCED',
      ingredients: [],
      restrictions,
      groupFrequencies: [],
    })
    .expect(200);
  const plan = (
    await m.client
      .post('/meal-plans')
      .set('Idempotency-Key', randomUUID())
      .send({
        startDate: day(1),
        days: 7,
        preferencesRevision: prefs.body.preferences.revision,
      })
      .expect(201)
  ).body;
  await m.client
    .post('/meal-plans/' + plan.id + '/activate')
    .send({ expectedActivePlanId: null, confirmPartial: true })
    .expect(200);
  return plan;
}

describe('descarga para leer sin conexión (F8.2)', () => {
  test('sin menú activo no hay nada para descargar', async () => {
    const m = await h.member();
    const res = await m.client.get('/me/offline').expect(404);
    expect(res.body.code).toBe('NO_ACTIVE_PLAN');
  });

  test('AC-019: trae turnos, compras y recetas usadas, sin datos de salud ni caché HTTP', async () => {
    await publish(h, [
      {
        title: 'Arroz con papa',
        grp: 'arroz_cereales',
        lines: [
          ['arroz-largo-fino', 200],
          ['papa', 300],
        ],
      },
      { title: 'Ensalada', grp: 'ensaladas', lines: [['lechuga', 150]] },
    ]);
    const m = await h.member();
    const plan = await activePlan(m, [{ allergen: 'mani', kind: 'ALLERGY' }]);
    const res = await m.client.get('/me/offline').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const s = res.body;
    expect(s).toMatchObject({
      format: 1,
      userId: m.id,
      plan: { id: plan.id, days: 7, people: 2, restrictionsOutdated: false },
      shopping: { period: 'plan', show: 'all', planId: plan.id },
    });
    expect(Date.parse(s.downloadedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(s.plan.items).toHaveLength(14);
    const planned = s.plan.items.filter((i) => i.status === 'PLANNED');
    expect(planned.map((i) => i.title).sort()).toEqual([
      'Arroz con papa 1',
      'Ensalada 1',
    ]);
    expect(s.recipes.map((r) => r.title)).toEqual([
      'Arroz con papa 1',
      'Ensalada 1',
    ]);
    expect(s.recipes[0]).toEqual({
      versionId: expect.any(String),
      title: 'Arroz con papa 1',
      servings: 2,
      steps: ['Cocinar.'],
      lines: [
        { name: 'Arroz largo fino', quantity: '200', unit: 'G', state: 'RAW' },
        { name: 'Papa', quantity: '300', unit: 'G', state: 'RAW' },
      ],
    });
    const names = s.shopping.sections.flatMap((x) => x.rows.map((r) => r.name));
    expect(names).toEqual(
      expect.arrayContaining(['Arroz largo fino', 'Papa', 'Lechuga']),
    );
    // Proyección mínima: ni preferencias, ni alergias, ni metas, ni puntajes.
    const raw = JSON.stringify(s);
    for (const forbidden of [
      'mani',
      'ALLERGY',
      '"restrictions"',
      '"preferences"',
      '"score"',
      'kcal',
    ])
      expect(raw).not.toContain(forbidden);
  });

  test('cada persona descarga sólo su menú activo', async () => {
    await publish(h, [
      {
        title: 'Arroz',
        grp: 'arroz_cereales',
        lines: [['arroz-largo-fino', 100]],
      },
    ]);
    const ana = await h.member();
    const beto = await h.member();
    const plan = await activePlan(ana);
    await beto.client.get('/me/offline').expect(404);
    const mine = await ana.client.get('/me/offline').expect(200);
    expect(mine.body.plan.id).toBe(plan.id);
    await h.http().get('/api/v1/me/offline').expect(401);
  });
});
