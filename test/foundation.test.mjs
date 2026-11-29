import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { createServer } from 'node:http';
import { once } from 'node:events';
import request from 'supertest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../dist/app.js';

const subject = '9324b542-01ba-40e2-9c3f-77a35f8577be';
let app,
  server,
  issuer,
  key,
  ready = true;
beforeAll(async () => {
  key = await generateKeyPair('ES256');
  const jwk = {
    ...(await exportJWK(key.publicKey)),
    kid: 'unit',
    alg: 'ES256',
  };
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  issuer = 'http://127.0.0.1:' + server.address().port + '/auth/v1';
  app = await createApp({
    issuer,
    // Estas pruebas no alcanzan rutas con base ni Auth administrativa.
    db: {},
    authAdmin: {},
    origin: 'http://127.0.0.1:5173',
    probe: async () => {
      if (!ready) throw Error('private db detail');
    },
  });
  await app.init();
});
afterAll(async () => {
  await app?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});
function token(overrides = {}, signingKey = key.privateKey) {
  return new SignJWT({
    sub: subject,
    aud: 'authenticated',
    iss: issuer,
    exp: Math.floor(Date.now() / 1000) + 90,
    role: 'authenticated',
    app_metadata: { provider: 'google' },
    ...overrides,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'unit' })
    .sign(signingKey);
}
test('live sigue disponible ante caída de PostgreSQL', async () => {
  const http = request(app.getHttpServer());
  await http.get('/api/v1/health/ready').expect(200, { status: 'ok' });
  ready = false;
  try {
    const res = await http.get('/api/v1/health/ready').expect(503);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    expect(JSON.stringify(res.body)).not.toContain('private db');
    await http.get('/api/v1/health/live').expect(200, { status: 'ok' });
  } finally {
    ready = true;
  }
});
test('identidad firmada y respuesta privada sin caché', async () => {
  const res = await request(app.getHttpServer())
    .get('/api/v1/session')
    .set('Authorization', 'Bearer ' + (await token()))
    .expect(200, { subject });
  expect(res.headers['cache-control']).toContain('no-store');
});
test.each([
  { iss: 'https://otro.invalid' },
  { aud: 'otro' },
  { exp: 1 },
  { exp: undefined },
  { sub: 'incorrecto' },
  { role: 'service_role' },
  { app_metadata: { provider: 'email' } },
])('rechaza claims ajenos %j', async (claims) => {
  await request(app.getHttpServer())
    .get('/api/v1/session')
    .set('Authorization', 'Bearer ' + (await token(claims)))
    .expect(401);
});
test('requiere token y firma de la clave confiable', async () => {
  const http = request(app.getHttpServer());
  await http.get('/api/v1/session').expect(401);
  const other = await generateKeyPair('ES256');
  await http
    .get('/api/v1/session')
    .set('Authorization', 'Bearer ' + (await token({}, other.privateKey)))
    .expect(401);
});
test('origen ajeno no recibe permiso CORS', async () => {
  const res = await request(app.getHttpServer())
    .get('/api/v1/health/live')
    .set('Origin', 'https://otro.invalid');
  expect(res.headers['access-control-allow-origin']).not.toBe(
    'https://otro.invalid',
  );
});
test('rechaza un cuerpo por encima del límite con un error del contrato', async () => {
  const res = await request(app.getHttpServer())
    .post('/api/v1/session')
    .send({ content: 'x'.repeat(65536) })
    .expect(413);
  expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  expect(res.body.requestId).toBe(res.headers['x-request-id']);
});
