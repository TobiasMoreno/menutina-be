import {
  afterAll,
  afterEach,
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
const BETA = { code_version: { code: 'BETA', version: 1 } };
/** Fin de la beta: la misma operación que haría una migración de cierre. */
const endBeta = () =>
  h.db.subscriptionPlan.update({
    where: BETA,
    data: { availableUntil: new Date(Date.now() - 60_000) },
  });
afterEach(() =>
  h.db.subscriptionPlan.update({
    where: BETA,
    data: { availableUntil: null },
  }),
);

const day = (offset) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const templates = Array.from({ length: 4 }, (_, i) => ({
  title: 'Arroz ' + i,
  grp: 'arroz_cereales',
  lines: [['arroz-largo-fino', 100 + i]],
}));
const prefsBody = (extra = {}) => ({
  expectedRevision: null,
  people: 2,
  diet: 'OMNIVORE',
  minRepeatDays: 1,
  preset: 'BALANCED',
  ingredients: [],
  restrictions: [],
  groupFrequencies: [],
  ...extra,
});
async function configured(role) {
  const m = await h.member(role);
  const prefs = await m.client.put('/me/preferences').send(prefsBody());
  expect(prefs.status).toBe(200);
  return { ...m, revision: prefs.body.preferences.revision };
}
const generate = (m, days) =>
  m.client
    .post('/meal-plans')
    .set('Idempotency-Key', randomUUID())
    .send({ startDate: day(1), days, preferencesRevision: m.revision });
const recipe = (n) => ({
  title: 'Receta ' + n,
  description: '',
  steps: ['Cocinar.'],
  servings: 2,
  group: 'arroz_cereales',
  tags: [],
  lines: [
    {
      ingredientId: 'arroz-largo-fino',
      quantity: '100',
      unit: 'G',
      state: 'RAW',
    },
  ],
});
const simulate = (m, planCode) =>
  m.client.post('/me/subscription/simulate').send({ planCode });

describe('matriz Free/Premium/beta (F8.3)', () => {
  test('AC-016: una invitación de beta vigente habilita todo lo comercial', async () => {
    await publish(h, templates);
    const m = await configured();
    const mine = await m.client.get('/me/subscription').expect(200);
    expect(mine.body).toMatchObject({
      plan: { code: 'FREE', version: 1 },
      source: 'DEFAULT',
      since: null,
      beta: { active: true, until: null },
      effectiveFrom: 'BETA',
      effective: { maxPlanDays: 30, maxPrivateRecipes: 200, planCopies: true },
    });
    const plan = await generate(m, 30).expect(201);
    await m.client
      .post('/meal-plans/' + plan.body.id + '/duplicate')
      .set('Idempotency-Key', randomUUID())
      .send({ startDate: day(40), preferencesRevision: m.revision })
      .expect(201);
    for (let n = 0; n < 16; n++)
      await m.client.post('/recipes').send(recipe(n)).expect(201);
  });

  test('la beta conserva los límites técnicos', async () => {
    const m = await configured();
    // Duraciones admitidas y tamaño de cuerpo no dependen del plan.
    await generate(m, 60).expect(400);
    const huge = await m.client
      .post('/recipes')
      .send({ ...recipe(0), description: 'x'.repeat(70_000) });
    expect(huge.status).toBe(413);
  });

  test('sin beta, Free limita duración, copias y recetas; Premium las habilita', async () => {
    await publish(h, templates);
    const m = await configured();
    await endBeta();
    expect((await m.client.get('/me/subscription')).body).toMatchObject({
      beta: { active: false },
      effectiveFrom: 'PLAN',
      effective: { maxPlanDays: 7, maxPrivateRecipes: 15, planCopies: false },
    });
    const denied = await generate(m, 14).expect(403);
    expect(denied.body.code).toBe('PLAN_UPGRADE_REQUIRED');
    expect(denied.body.message).toContain('hasta 7 días');
    const week = await generate(m, 7).expect(201);
    const copy = () =>
      m.client
        .post('/meal-plans/' + week.body.id + '/duplicate')
        .set('Idempotency-Key', randomUUID())
        .send({ startDate: day(20), preferencesRevision: m.revision });
    expect((await copy().expect(403)).body.code).toBe('PLAN_UPGRADE_REQUIRED');
    for (let n = 0; n < 15; n++)
      await m.client.post('/recipes').send(recipe(n)).expect(201);
    const extra = await m.client.post('/recipes').send(recipe(15)).expect(403);
    expect(extra.body.code).toBe('PLAN_UPGRADE_REQUIRED');
    expect(
      await h.db.recipe.count({ where: { ownerId: m.id, deletedAt: null } }),
    ).toBe(15);
    // Borrar una libera el cupo.
    const one = await h.db.recipe.findFirst({ where: { ownerId: m.id } });
    await m.client.delete('/recipes/' + one.id).expect(204);
    await m.client.post('/recipes').send(recipe(16)).expect(201);

    await simulate(m, 'PREMIUM').expect(200);
    await generate(m, 14).expect(201);
    await copy().expect(201);
    await m.client.post('/recipes').send(recipe(17)).expect(201);
  });

  test('altas simultáneas no superan el cupo de recetas', async () => {
    const m = await configured();
    await endBeta();
    for (let n = 0; n < 13; n++)
      await m.client.post('/recipes').send(recipe(n)).expect(201);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, n) =>
        m.client.post('/recipes').send(recipe(100 + n)),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      201, 201, 403, 403, 403,
    ]);
    expect(
      await h.db.recipe.count({ where: { ownerId: m.id, deletedAt: null } }),
    ).toBe(15);
  });

  test('seguridad alimentaria, datos y compras nunca dependen del plan', async () => {
    await publish(h, templates);
    const m = await configured();
    await endBeta();
    const allergy = await m.client
      .put('/me/preferences')
      .send(
        prefsBody({
          expectedRevision: m.revision,
          restrictions: [{ allergen: 'gluten', kind: 'ALLERGY' }],
        }),
      )
      .expect(200);
    const plan = (
      await m.client
        .post('/meal-plans')
        .set('Idempotency-Key', randomUUID())
        .send({
          startDate: day(1),
          days: 7,
          preferencesRevision: allergy.body.preferences.revision,
        })
        .expect(201)
    ).body;
    await m.client
      .post('/meal-plans/' + plan.id + '/activate')
      .send({ expectedActivePlanId: null, confirmPartial: true })
      .expect(200);
    for (const path of ['', '/text', '/pdf'])
      await m.client
        .get('/meal-plans/' + plan.id + '/shopping-list' + path)
        .expect(200);
    await m.client.get('/me/offline').expect(200);
    const exported = await m.client.get('/me/export').expect(200);
    expect(exported.body.subscriptions).toEqual([]);
    await m.client
      .delete('/me')
      .send({ confirm: 'ELIMINAR' })
      .expect(200, { status: 'COMPLETED' });
  });
});

describe('simular y administrar (F8.4)', () => {
  test('simular cambia sólo el plan, es idempotente y queda auditado', async () => {
    const m = await configured();
    const first = await simulate(m, 'PREMIUM').expect(200);
    expect(first.body).toMatchObject({
      changed: true,
      plan: { code: 'PREMIUM' },
      source: 'SIMULATED',
    });
    expect((await simulate(m, 'PREMIUM').expect(200)).body.changed).toBe(false);
    await simulate(m, 'FREE').expect(200);
    for (const code of ['BETA', 'GOLD']) {
      const res = await simulate(m, code).expect(422);
      expect(res.body.code).toBe('PLAN_NOT_AVAILABLE');
    }
    // Nunca un rol ni un plan desde afirmaciones del cliente.
    await m.client
      .post('/me/subscription/simulate')
      .send({ planCode: 'PREMIUM', role: 'ADMIN' })
      .expect(400);
    await m.client
      .post('/me/subscription/simulate')
      .send({ planCode: 'premium' })
      .expect(400);
    expect((await h.db.user.findUnique({ where: { id: m.id } })).role).toBe(
      'USER',
    );
    const rows = await h.db.userSubscription.findMany({
      where: { userId: m.id },
      orderBy: { startsAt: 'asc' },
    });
    expect(rows.map((r) => [r.planCode, r.endsAt === null])).toEqual([
      ['PREMIUM', false],
      ['FREE', true],
    ]);
    const logs = await h.db.auditLog.findMany({
      where: { action: 'subscription.simulated' },
    });
    expect(logs).toHaveLength(2);
    expect(logs.every((l) => l.actorId === m.id && l.targetId === m.id)).toBe(
      true,
    );
    const exported = await m.client.get('/me/export').expect(200);
    expect(exported.body.subscriptions.map((s) => s.planCode)).toEqual([
      'PREMIUM',
      'FREE',
    ]);
  });

  test('simulaciones simultáneas dejan una sola asignación vigente', async () => {
    const m = await configured();
    const results = await Promise.all(
      ['PREMIUM', 'FREE', 'PREMIUM', 'FREE', 'PREMIUM'].map((code) =>
        simulate(m, code),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(
      await h.db.userSubscription.count({
        where: { userId: m.id, endsAt: null },
      }),
    ).toBe(1);
  });

  test('administración asigna y libera planes con auditoría; la persona no lo deshace', async () => {
    const admin = await configured('ADMIN');
    const m = await configured();
    await m.client.get('/admin/subscriptions').expect(403);
    await m.client
      .put('/admin/subscriptions/' + m.id)
      .send({ planCode: 'PREMIUM' })
      .expect(403);

    const assigned = await admin.client
      .put('/admin/subscriptions/' + m.id)
      .send({ planCode: 'PREMIUM' })
      .expect(200);
    expect(assigned.body).toMatchObject({
      changed: true,
      source: 'ADMIN',
      plan: { code: 'PREMIUM' },
    });
    const denied = await simulate(m, 'FREE').expect(409);
    expect(denied.body.code).toBe('ASSIGNED_BY_ADMIN');
    const page = await admin.client
      .get('/admin/subscriptions?limit=1')
      .expect(200);
    expect(page.body.items).toEqual([
      expect.objectContaining({
        userId: m.id,
        planCode: 'PREMIUM',
        source: 'ADMIN',
        actorId: admin.id,
      }),
    ]);
    expect(page.body.nextCursor).toBeNull();
    await admin.client
      .get('/admin/subscriptions?cursor=no-es-un-cursor')
      .expect(422);
    await admin.client.get('/admin/subscriptions/' + m.id).expect(200);
    await admin.client
      .put('/admin/subscriptions/' + randomUUID())
      .send({ planCode: 'PREMIUM' })
      .expect(404);
    await admin.client
      .put('/admin/subscriptions/' + m.id)
      .send({ planCode: 'BETA' })
      .expect(422);
    const cleared = await admin.client
      .put('/admin/subscriptions/' + m.id)
      .send({ planCode: null })
      .expect(200);
    expect(cleared.body).toMatchObject({ changed: true, source: 'DEFAULT' });
    // Asignar no cambia el rol de nadie.
    expect((await h.db.user.findUnique({ where: { id: m.id } })).role).toBe(
      'USER',
    );
    const actions = (
      await h.db.auditLog.findMany({
        where: { targetId: m.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((l) => [l.action, l.actorId]);
    expect(actions).toEqual(
      expect.arrayContaining([
        ['subscription.assigned', admin.id],
        ['subscription.cleared', admin.id],
      ]),
    );
    await simulate(m, 'PREMIUM').expect(200);
  });

  test('la base rechaza planes no públicos y versiones modificadas', async () => {
    const m = await configured();
    await expect(
      h.db.userSubscription.create({
        data: {
          userId: m.id,
          planCode: 'BETA',
          planVersion: 1,
          source: 'ADMIN',
        },
      }),
    ).rejects.toThrow();
    await expect(
      h.db.subscriptionPlan.update({
        where: { code_version: { code: 'FREE', version: 1 } },
        data: { entitlements: { maxPlanDays: 30 } },
      }),
    ).rejects.toThrow();
    await h.db.userSubscription.create({
      data: { userId: m.id, planCode: 'FREE', planVersion: 1, source: 'ADMIN' },
    });
    await expect(
      h.db.userSubscription.create({
        data: {
          userId: m.id,
          planCode: 'PREMIUM',
          planVersion: 1,
          source: 'ADMIN',
        },
      }),
    ).rejects.toThrow();
  });

  test('los planes para comparar son públicos y vigentes', async () => {
    const m = await configured();
    const plans = await m.client.get('/subscriptions/plans').expect(200);
    expect(plans.body.map((p) => p.code)).toEqual(['FREE', 'PREMIUM']);
    expect(plans.body[0].entitlements).toEqual({
      maxPlanDays: 7,
      maxPrivateRecipes: 15,
      planCopies: false,
    });
    await h.http().get('/api/v1/subscriptions/plans').expect(401);
  });
});
