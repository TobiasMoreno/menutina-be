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
beforeEach(() => h.reset());

const body = (overrides = {}) => ({
  expectedRevision: null,
  people: 2,
  diet: 'OMNIVORE',
  minRepeatDays: 7,
  preset: 'BALANCED',
  ingredients: [
    { ingredientId: 'papa', kind: 'FAVORITE' },
    { ingredientId: 'morron-rojo', kind: 'REJECTED' },
  ],
  restrictions: [{ allergen: 'mani', kind: 'ALLERGY' }],
  groupFrequencies: [{ group: 'pescado', perWeek: 2 }],
  ...overrides,
});

describe('preferencias', () => {
  test('crear, leer, editar gustos sin cambiar restricciones y completar onboarding', async () => {
    const { client } = await h.member();
    const none = await client.get('/me/preferences').expect(404);
    expect(none.body.code).toBe('PREFERENCES_NOT_SET');

    const created = await client
      .put('/me/preferences')
      .send(body())
      .expect(200);
    expect(created.body.preferences).toMatchObject({
      revision: 1,
      restrictionsRevision: 1,
      onboardingCompleted: false,
      weights: { taste: 1, nutrition: 1, shopping: 1 },
    });

    const tasteOnly = await client
      .put('/me/preferences')
      .send(
        body({
          expectedRevision: 1,
          people: 4,
          completeOnboarding: true,
          ingredients: [
            { ingredientId: 'morron-rojo', kind: 'REJECTED' },
            { ingredientId: 'zapallo', kind: 'ACCEPTED' },
          ],
        }),
      )
      .expect(200);
    expect(tasteOnly.body.restrictionsChanged).toBe(false);
    expect(tasteOnly.body.preferences).toMatchObject({
      revision: 2,
      restrictionsRevision: 1,
      people: 4,
      onboardingCompleted: true,
    });

    const allergy = await client
      .put('/me/preferences')
      .send(
        body({
          expectedRevision: 2,
          restrictions: [
            { allergen: 'mani', kind: 'ALLERGY' },
            { allergen: 'lactosa', kind: 'INTOLERANCE' },
          ],
        }),
      )
      .expect(200);
    expect(allergy.body.restrictionsChanged).toBe(true);
    expect(allergy.body.preferences).toMatchObject({
      revision: 3,
      restrictionsRevision: 2,
    });

    const read = await client.get('/me/preferences').expect(200);
    expect(read.body.restrictions).toEqual([
      { allergen: 'lactosa', kind: 'INTOLERANCE' },
      { allergen: 'mani', kind: 'ALLERGY' },
    ]);
    expect((await client.get('/me').expect(200)).body.onboardingCompleted).toBe(
      true,
    );
  });

  test('una revisión desactualizada falla sin sobrescribir (AC-022)', async () => {
    const { client } = await h.member();
    await client.put('/me/preferences').send(body()).expect(200);
    await client
      .put('/me/preferences')
      .send(body({ expectedRevision: 1, people: 3 }))
      .expect(200);
    const stale = await client
      .put('/me/preferences')
      .send(body({ expectedRevision: 1, people: 9 }))
      .expect(409);
    expect(stale.body.code).toBe('REVISION_CONFLICT');
    await client.put('/me/preferences').send(body()).expect(409);
    expect((await client.get('/me/preferences')).body.people).toBe(3);
  });

  test('ediciones concurrentes con la misma revisión: sólo una gana', async () => {
    const { client } = await h.member();
    await client.put('/me/preferences').send(body()).expect(200);
    const results = await Promise.all(
      [3, 4, 5, 6].map((people) =>
        client
          .put('/me/preferences')
          .send(body({ expectedRevision: 1, people })),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    expect((await client.get('/me/preferences')).body.revision).toBe(2);
  });

  test.each([
    [
      { ingredients: [{ ingredientId: 'no-existe', kind: 'REJECTED' }] },
      422,
      'UNKNOWN_REFERENCE',
    ],
    [
      { restrictions: [{ allergen: 'inventado', kind: 'ALLERGY' }] },
      422,
      'UNKNOWN_REFERENCE',
    ],
    [
      {
        ingredients: [
          { ingredientId: 'papa', kind: 'FAVORITE' },
          { ingredientId: 'papa', kind: 'REJECTED' },
        ],
      },
      422,
      'CONTRADICTORY_INGREDIENTS',
    ],
    [{ people: 0 }, 400, 'BAD_REQUEST'],
    [{ role: 'ADMIN' }, 400, 'BAD_REQUEST'],
    [{ diet: 'CARNIVORA' }, 400, 'BAD_REQUEST'],
  ])('rechaza datos inválidos %#', async (overrides, status, codeName) => {
    const { client } = await h.member();
    const res = await client
      .put('/me/preferences')
      .send(body(overrides))
      .expect(status);
    expect(res.body.code).toBe(codeName);
    expect(await h.db.userPreferences.count()).toBe(0);
  });

  test('cada persona sólo ve y modifica sus propias preferencias (AC-013)', async () => {
    const ana = await h.member();
    const beto = await h.member();
    await ana.client.put('/me/preferences').send(body()).expect(200);
    await beto.client.get('/me/preferences').expect(404);
    await beto.client
      .put('/me/preferences')
      .send(body({ people: 5 }))
      .expect(200);
    expect((await ana.client.get('/me/preferences')).body.people).toBe(2);
    expect((await beto.client.get('/me/preferences')).body.people).toBe(5);
  });

  test('el catálogo lista alérgenos, grupos e ingredientes filtrables', async () => {
    const { client } = await h.member();
    const allergens = await client.get('/allergens').expect(200);
    expect(allergens.body.map((a) => a.code)).toContain('gluten');
    expect((await client.get('/recipe-groups').expect(200)).body).toHaveLength(
      10,
    );
    const search = await client.get('/ingredients?q=MORRON R').expect(200);
    expect(search.body).toEqual({
      items: [
        {
          id: 'morron-rojo',
          name: 'Morrón rojo',
          form: 'FRESH',
          shoppingCategory: 'verduleria',
          perishability: 'PERISHABLE',
          available: true,
          aliases: ['Ají morrón rojo', 'Pimiento rojo'],
          evidence: {
            allergens: [],
            dietClass: 'VEGAN',
            complete: true,
            gaps: [],
          },
        },
      ],
      nextCursor: null,
    });
    const byIds = await client.get('/ingredients?ids=papa,ajo').expect(200);
    expect(byIds.body.items.map((i) => i.id)).toEqual(['ajo', 'papa']);
  });
});

const goals = (overrides = {}) => ({
  expectedRevision: null,
  kcal: 2000,
  proteinG: null,
  carbsG: null,
  fatG: null,
  coveragePct: 60,
  lunchSharePct: 50,
  ...overrides,
});
describe('objetivos nutricionales manuales', () => {
  test('son opcionales, calculan el turno y se pueden omitir', async () => {
    const { client } = await h.member();
    expect(
      (await client.get('/me/nutrition-goals').expect(404)).body.code,
    ).toBe('GOALS_NOT_SET');
    const created = await client
      .put('/me/nutrition-goals')
      .send(goals())
      .expect(200);
    expect(created.body.perMeal.lunch.kcal).toBe('600');
    expect(created.body.perMeal.dinner.kcal).toBe('600');
    expect(created.body.energy).toBeNull();
    const updated = await client
      .put('/me/nutrition-goals')
      .send(
        goals({
          expectedRevision: 1,
          proteinG: 100,
          carbsG: 250,
          fatG: 60,
          lunchSharePct: 40,
        }),
      )
      .expect(200);
    expect(updated.body).toMatchObject({
      revision: 2,
      energy: { consistent: true },
    });
    expect(updated.body.perMeal.dinner.kcal).toBe('720');
    await client
      .put('/me/nutrition-goals')
      .send(goals({ expectedRevision: 1 }))
      .expect(409);
    expect((await client.get('/me')).body.hasNutritionGoals).toBe(true);
    await client.delete('/me/nutrition-goals').expect(204);
    await client.get('/me/nutrition-goals').expect(404);
    await client.delete('/me/nutrition-goals').expect(204);
  });

  test.each([
    [goals({ kcal: null }), 422, 'EMPTY_GOALS'],
    [goals({ kcal: 500 }), 400, 'BAD_REQUEST'],
    [goals({ proteinG: 10.25 }), 400, 'BAD_REQUEST'],
    [goals({ lunchSharePct: 100 }), 400, 'BAD_REQUEST'],
  ])(
    'bloquea objetivos inválidos o extremos %#',
    async (payload, status, codeName) => {
      const { client } = await h.member();
      const res = await client
        .put('/me/nutrition-goals')
        .send(payload)
        .expect(status);
      expect(res.body.code).toBe(codeName);
    },
  );
});
