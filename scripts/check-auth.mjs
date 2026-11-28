import 'dotenv/config';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importJWK, SignJWT } from 'jose';
const issuer = 'http://127.0.0.1:55431/auth/v1';
const jwks = await fetch(issuer + '/.well-known/jwks.json');
assert.ok(jwks.ok);
const [key] = JSON.parse(
  await readFile('.local/supabase/signing_keys.json', 'utf8'),
);
assert.ok((await jwks.json()).keys.some((p) => p.kid === key.kid));
const subject = '9324b542-01ba-40e2-9c3f-77a35f8577be';
const jwt = await new SignJWT({
  role: 'authenticated',
  app_metadata: { provider: 'google' },
})
  .setSubject(subject)
  .setIssuer(issuer)
  .setAudience('authenticated')
  .setExpirationTime('1m')
  .setProtectedHeader({ alg: 'ES256', kid: key.kid })
  .sign(await importJWK({ ...key, key_ops: ['sign'] }, 'ES256'));
const response = await fetch(
  'http://127.0.0.1:' + (process.env.PORT ?? 4100) + '/api/v1/session',
  { headers: { Authorization: 'Bearer ' + jwt } },
);
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { subject });
console.log('JWKS local y API verificados con identidad sintética efímera.');
