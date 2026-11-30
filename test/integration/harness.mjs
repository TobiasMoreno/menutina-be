import 'dotenv/config';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../dist/app.js';
import { createDb } from '../../dist/db/client.js';
import { DependencyUnavailable } from '../../dist/shared/errors.js';

/**
 * App Nest real sobre la base *_test, JWKS local y un doble de Supabase Auth admin.
 * El doble es exclusivo de pruebas; la integración real es supabase-admin.ts.
 */
export async function startHarness() {
  if (!process.env.TEST_DATABASE_URL?.match(/_test(\?|$)/))
    throw new Error(
      'Las pruebas de integración requieren TEST_DATABASE_URL *_test.',
    );
  const key = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(key.publicKey)), kid: 'it', alg: 'ES256' };
  const jwks = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  jwks.listen(0, '127.0.0.1');
  await once(jwks, 'listening');
  const issuer = 'http://127.0.0.1:' + jwks.address().port + '/auth/v1';
  const auth = {
    emails: new Map(),
    deleted: [],
    failDeletes: false,
    async verifiedGoogleEmail(subject) {
      return this.emails.get(subject) ?? null;
    },
    async deleteUser(subject) {
      if (this.failDeletes)
        throw new DependencyUnavailable('AUTH_UNAVAILABLE', 'caído');
      this.deleted.push(subject);
    },
  };
  // Doble de Supabase Storage en memoria. La integración real se prueba con storage:check.
  const storage = {
    objects: new Map(),
    async put(path, bytes, contentType) {
      if (this.objects.has(path)) throw new Error('Objeto existente.');
      this.objects.set(path, { bytes: Buffer.from(bytes), contentType });
    },
    async get(path) {
      return this.objects.get(path)?.bytes ?? null;
    },
    async remove(path) {
      this.objects.delete(path);
    },
  };
  const db = createDb(process.env.TEST_DATABASE_URL);
  const app = await createApp({
    issuer,
    origin: 'http://127.0.0.1:5173',
    probe: async () => {},
    db,
    authAdmin: auth,
    storage,
  });
  await app.init();
  const http = () => request(app.getHttpServer());
  const token = (subject, { authenticatedAt } = {}) =>
    new SignJWT({
      sub: subject,
      aud: 'authenticated',
      iss: issuer,
      role: 'authenticated',
      app_metadata: { provider: 'google' },
      amr: [
        {
          method: 'oauth',
          timestamp: authenticatedAt ?? Math.floor(Date.now() / 1000) - 30,
        },
      ],
    })
      .setExpirationTime('5m')
      .setProtectedHeader({ alg: 'ES256', kid: 'it' })
      .sign(key.privateKey);
  /** Cliente autenticado como `subject`. */
  const as = async (subject, options) => {
    const bearer = 'Bearer ' + (await token(subject, options));
    const wrap = (method) => (path) => {
      const agent = http();
      return agent[method]('/api/v1' + path).set('Authorization', bearer);
    };
    return {
      get: wrap('get'),
      post: wrap('post'),
      put: wrap('put'),
      patch: wrap('patch'),
      delete: wrap('delete'),
    };
  };
  /** Persona con invitación consumida. */
  const member = async (role = 'USER') => {
    const id = randomUUID();
    const email = id.slice(0, 8) + '@prueba.invalid';
    await db.betaInvitation.create({
      data: {
        email,
        role,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    auth.emails.set(id, email);
    const client = await as(id);
    const res = await client.post('/admission');
    if (res.status !== 200) throw new Error('Admisión fallida ' + res.status);
    return { id, email, client };
  };
  const reset = async () => {
    await db.$executeRawUnsafe(
      'TRUNCATE app.users, app.beta_invitations, app.account_deletions, app.audit_logs, app.recipes, app.recipe_images, app.meal_plans, app.purchased_quantities, app.user_subscriptions CASCADE',
    );
    auth.emails.clear();
    auth.deleted.length = 0;
    auth.failDeletes = false;
    storage.objects.clear();
  };
  const close = async () => {
    await app.close();
    await db.$disconnect();
    await new Promise((resolve) => jwks.close(resolve));
  };
  return { app, db, auth, storage, http, as, member, reset, close };
}
