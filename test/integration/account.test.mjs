import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { AccountService } from '../../dist/users/application/account.service.js';
import { PrismaAccountStore } from '../../dist/users/infrastructure/prisma-account.store.js';
import { startHarness } from './harness.mjs';

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(() => h.reset());

const preferences = {
  expectedRevision: null,
  people: 2,
  diet: 'VEGETARIAN',
  minRepeatDays: 5,
  preset: 'VARIETY',
  ingredients: [{ ingredientId: 'papa', kind: 'FAVORITE' }],
  restrictions: [{ allergen: 'gluten', kind: 'INTOLERANCE' }],
  groupFrequencies: [],
};
const goals = {
  expectedRevision: null,
  kcal: 1800,
  proteinG: null,
  carbsG: null,
  fatG: null,
  coveragePct: 70,
  lunchSharePct: 50,
};
async function configured() {
  const m = await h.member();
  await m.client.put('/me/preferences').send(preferences).expect(200);
  await m.client.put('/me/nutrition-goals').send(goals).expect(200);
  return m;
}

describe('perfil y exportación', () => {
  test('consulta, corrige zona horaria y exporta sólo datos propios', async () => {
    const ana = await configured();
    const beto = await configured();
    const profile = await ana.client.get('/me').expect(200);
    expect(profile.body).toMatchObject({
      id: ana.id,
      role: 'USER',
      timeZone: 'America/Argentina/Cordoba',
      hasNutritionGoals: true,
    });
    await ana.client
      .patch('/me')
      .send({ timeZone: 'America/Argentina/Buenos_Aires' })
      .expect(200);
    const bad = await ana.client
      .patch('/me')
      .send({ timeZone: 'Marte/Olimpo' })
      .expect(422);
    expect(bad.body.code).toBe('INVALID_TIME_ZONE');
    await ana.client
      .patch('/me')
      .send({ role: 'ADMIN', timeZone: 'UTC' })
      .expect(400);
    expect((await h.db.user.findUnique({ where: { id: ana.id } })).role).toBe(
      'USER',
    );

    const exported = await ana.client.get('/me/export').expect(200);
    expect(exported.headers['content-disposition']).toContain('attachment');
    expect(exported.body).toMatchObject({
      account: { id: ana.id, timeZone: 'America/Argentina/Buenos_Aires' },
      invitation: { email: ana.email },
      restrictions: [{ allergenCode: 'gluten', kind: 'INTOLERANCE' }],
      nutritionGoals: { kcal: 1800 },
    });
    const text = JSON.stringify(exported.body);
    expect(text).not.toContain(beto.id);
    expect(text).not.toContain(beto.email);
  });
});

describe('eliminación de cuenta', () => {
  test('exige un ingreso reciente con Google', async () => {
    const m = await configured();
    const stale = await h.as(m.id, {
      authenticatedAt: Math.floor(Date.now() / 1000) - 3600,
    });
    const res = await stale
      .delete('/me')
      .send({ confirm: 'ELIMINAR' })
      .expect(403);
    expect(res.body.code).toBe('REAUTHENTICATION_REQUIRED');
    await m.client.delete('/me').send({ confirm: 'si' }).expect(400);
    expect(await h.db.user.count({ where: { id: m.id } })).toBe(1);
  });

  test('purga datos en cascada, Auth y deja auditoría sin datos personales', async () => {
    const m = await configured();
    const other = await configured();
    await m.client
      .delete('/me')
      .send({ confirm: 'ELIMINAR' })
      .expect(200, { status: 'COMPLETED' });
    expect(h.auth.deleted).toEqual([m.id]);
    for (const [model, where] of [
      ['user', { id: m.id }],
      ['userPreferences', { userId: m.id }],
      ['userIngredientPreference', { userId: m.id }],
      ['userAllergen', { userId: m.id }],
      ['nutritionGoals', { userId: m.id }],
      ['betaInvitation', { email: m.email }],
    ])
      expect(await h.db[model].count({ where })).toBe(0);
    expect(
      await h.db.userPreferences.count({ where: { userId: other.id } }),
    ).toBe(1);
    const deletion = await h.db.accountDeletion.findUnique({
      where: { userId: m.id },
    });
    expect(deletion.completedAt).not.toBeNull();
    const audits = await h.db.auditLog.findMany({ where: { targetId: m.id } });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'account.deletion_completed',
      'account.deletion_requested',
    ]);
    expect((await m.client.get('/me').expect(403)).body.code).toBe(
      'NOT_ADMITTED',
    );
  });

  test('si Auth falla bloquea el acceso y la purga se reintenta', async () => {
    const m = await configured();
    h.auth.failDeletes = true;
    await m.client
      .delete('/me')
      .send({ confirm: 'ELIMINAR' })
      .expect(202, { status: 'PENDING' });
    expect(await h.db.user.count({ where: { id: m.id } })).toBe(0);
    await m.client.get('/me/preferences').expect(403);
    const readmit = await m.client.post('/admission').expect(403);
    expect(readmit.body.code).toBe('ACCOUNT_DELETED');
    const pending = await h.db.accountDeletion.findUnique({
      where: { userId: m.id },
    });
    expect(pending).toMatchObject({
      attempts: 1,
      lastFailure: 'AUTH_UNAVAILABLE',
      completedAt: null,
    });

    await m.client.delete('/me').send({ confirm: 'ELIMINAR' }).expect(202);
    h.auth.failDeletes = false;
    const service = new AccountService(new PrismaAccountStore(h.db), h.auth);
    expect(await service.purgePending()).toEqual({ completed: 1, pending: 0 });
    expect(h.auth.deleted).toEqual([m.id]);
    const done = await h.db.accountDeletion.findUnique({
      where: { userId: m.id },
    });
    expect(done).toMatchObject({ attempts: 3, completedAt: expect.any(Date) });
    await m.client.delete('/me').send({ confirm: 'ELIMINAR' }).expect(404);
  });
});
