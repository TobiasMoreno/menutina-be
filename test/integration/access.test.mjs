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

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(() => h.reset());

async function invite(email, overrides = {}) {
  return h.db.betaInvitation.create({
    data: { email, expiresAt: new Date(Date.now() + 86_400_000), ...overrides },
  });
}
async function identity(email) {
  const id = randomUUID();
  if (email) h.auth.emails.set(id, email);
  return { id, client: await h.as(id) };
}

describe('admisión a la beta', () => {
  test('una identidad sin admisión no accede a datos privados', async () => {
    const { client } = await identity('nadie@prueba.invalid');
    const res = await client.get('/me').expect(403);
    expect(res.body.code).toBe('NOT_ADMITTED');
  });

  test('una invitación vigente admite con rol local y es idempotente', async () => {
    const invitation = await invite('ana@prueba.invalid');
    const { id, client } = await identity('Ana@Prueba.invalid');
    await client.post('/admission').expect(200, { id, role: 'USER' });
    await client.post('/admission').expect(200, { id, role: 'USER' });
    const row = await h.db.betaInvitation.findUnique({
      where: { id: invitation.id },
    });
    expect(row.consumedBy).toBe(id);
    await client.get('/me').expect(200);
    expect(
      await h.db.auditLog.count({ where: { action: 'invitation.consumed' } }),
    ).toBe(1);
  });

  test('dos sesiones simultáneas no crean dos accesos', async () => {
    await invite('doble@prueba.invalid');
    const { id, client } = await identity('doble@prueba.invalid');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => client.post('/admission')),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await h.db.user.count({ where: { id } })).toBe(1);
    expect(
      await h.db.betaInvitation.count({ where: { consumedBy: { not: null } } }),
    ).toBe(1);
  });

  test('otra cuenta con el mismo email no reutiliza una invitación consumida', async () => {
    await invite('compartida@prueba.invalid');
    await (
      await identity('compartida@prueba.invalid')
    ).client
      .post('/admission')
      .expect(200);
    const res = await (
      await identity('compartida@prueba.invalid')
    ).client
      .post('/admission')
      .expect(403);
    expect(res.body.code).toBe('INVITATION_REQUIRED');
  });

  test.each([
    ['revocada', { revokedAt: new Date() }, 'INVITATION_REQUIRED'],
    [
      'vencida',
      { expiresAt: new Date(Date.now() - 1000) },
      'INVITATION_EXPIRED',
    ],
  ])('una invitación %s deniega', async (_name, overrides, codeName) => {
    await invite('x@prueba.invalid', overrides);
    const { id, client } = await identity('x@prueba.invalid');
    const res = await client.post('/admission').expect(403);
    expect(res.body.code).toBe(codeName);
    expect(await h.db.user.count({ where: { id } })).toBe(0);
  });

  test('sin email verificado por Google no hay admisión', async () => {
    await invite('sin-verificar@prueba.invalid');
    const { client } = await identity(null);
    const res = await client.post('/admission').expect(403);
    expect(res.body.code).toBe('INVITATION_REQUIRED');
  });
});

describe('administración de invitaciones', () => {
  test('una persona usuaria no administra invitaciones', async () => {
    const { client } = await h.member('USER');
    const res = await client.get('/admin/invitations').expect(403);
    expect(res.body.code).toBe('ADMIN_REQUIRED');
    await client
      .post('/admin/invitations')
      .send({ email: 'otra@prueba.invalid', role: 'ADMIN' })
      .expect(403);
    expect(
      await h.db.betaInvitation.count({
        where: { email: 'otra@prueba.invalid' },
      }),
    ).toBe(0);
  });

  test('crear, impedir duplicado pendiente, listar paginado y revocar con auditoría', async () => {
    const admin = await h.member('ADMIN');
    const created = await admin.client
      .post('/admin/invitations')
      .send({ email: '  Nueva@Prueba.invalid ', expiresInDays: 7 })
      .expect(201);
    expect(created.body).toMatchObject({
      email: 'nueva@prueba.invalid',
      role: 'USER',
      status: 'PENDING',
    });
    const dup = await admin.client
      .post('/admin/invitations')
      .send({ email: 'nueva@prueba.invalid' })
      .expect(409);
    expect(dup.body.code).toBe('INVITATION_PENDING');
    await admin.client
      .post('/admin/invitations')
      .send({ email: 'b@prueba.invalid' })
      .expect(201);

    const first = await admin.client
      .get('/admin/invitations?limit=2')
      .expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await admin.client
      .get('/admin/invitations?limit=2&cursor=' + first.body.nextCursor)
      .expect(200);
    const ids = [...first.body.items, ...second.body.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(3);
    expect(second.body.nextCursor).toBeNull();

    const revoked = await admin.client
      .post('/admin/invitations/' + created.body.id + '/revoke')
      .expect(200);
    expect(revoked.body.status).toBe('REVOKED');
    const again = await admin.client
      .post('/admin/invitations/' + created.body.id + '/revoke')
      .expect(409);
    expect(again.body.code).toBe('INVITATION_CLOSED');
    await admin.client
      .post('/admin/invitations/' + randomUUID() + '/revoke')
      .expect(404);

    const audits = await h.db.auditLog.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(['invitation.created', 'invitation.revoked']),
    );
    expect(JSON.stringify(audits)).not.toContain('@');
  });

  test('valida entrada estricta y rechaza campos desconocidos', async () => {
    const admin = await h.member('ADMIN');
    const res = await admin.client
      .post('/admin/invitations')
      .send({ email: 'no-es-email', expiresInDays: 90, extra: true })
      .expect(400);
    expect(res.body.fields).toEqual(
      expect.arrayContaining(['email', 'expiresInDays', 'extra']),
    );
    await admin.client.get('/admin/invitations?limit=500').expect(400);
  });
});
