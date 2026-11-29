import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { importJWK, SignJWT } from 'jose';
import { createSupabaseAdmin } from '../dist/auth/infrastructure/supabase-admin.js';
const issuer = 'http://127.0.0.1:55431/auth/v1';
const api = 'http://127.0.0.1:' + (process.env.PORT ?? 4100) + '/api/v1';
const jwks = await fetch(issuer + '/.well-known/jwks.json');
assert.ok(jwks.ok);
const [key] = JSON.parse(
  await readFile('.local/supabase/signing_keys.json', 'utf8'),
);
assert.ok((await jwks.json()).keys.some((p) => p.kid === key.kid));
const signingKey = await importJWK({ ...key, key_ops: ['sign'] }, 'ES256');
const sign = (subject) =>
  new SignJWT({
    role: 'authenticated',
    app_metadata: { provider: 'google' },
    amr: [{ method: 'oauth', timestamp: Math.floor(Date.now() / 1000) }],
  })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('1m')
    .setProtectedHeader({ alg: 'ES256', kid: key.kid })
    .sign(signingKey);

// 1. La API valida la firma del proyecto local y sólo devuelve el subject.
const subject = '9324b542-01ba-40e2-9c3f-77a35f8577be';
const session = await fetch(api + '/session', {
  headers: { Authorization: 'Bearer ' + (await sign(subject)) },
});
assert.equal(session.status, 200);
assert.deepEqual(await session.json(), { subject });

// 2. La API administrativa real responde con la clave secreta del servidor.
const secret = process.env.SUPABASE_SECRET_KEY;
assert.ok(secret, 'Falta SUPABASE_SECRET_KEY');
const headers = {
  apikey: secret,
  Authorization: 'Bearer ' + secret,
  'Content-Type': 'application/json',
};
const created = await fetch(issuer + '/admin/users', {
  method: 'POST',
  headers,
  body: JSON.stringify({
    email: 'check-' + randomUUID().slice(0, 8) + '@prueba.invalid',
    email_confirm: true,
  }),
});
assert.equal(created.status, 200);
const { id } = await created.json();
const admin = createSupabaseAdmin(issuer, secret);
try {
  // Una identidad sin proveedor Google nunca cuenta como email verificado por Google.
  assert.equal(await admin.verifiedGoogleEmail(id), null);
  const admission = await fetch(api + '/admission', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await sign(id)) },
  });
  assert.equal(admission.status, 403);
  assert.equal((await admission.json()).code, 'INVITATION_REQUIRED');
} finally {
  await admin.deleteUser(id);
}
const gone = await fetch(issuer + '/admin/users/' + id, { headers });
assert.equal(gone.status, 404);
await admin.deleteUser(id); // idempotente
console.log(
  'JWKS, API y Supabase Auth admin verificados con identidades efímeras.',
);
