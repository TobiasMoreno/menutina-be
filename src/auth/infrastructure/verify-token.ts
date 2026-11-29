import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { Identity } from '../application/identity.js';
export class InvalidIdentity extends Error {}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Momento del último ingreso real según `amr` de Supabase. Renovar el token no lo cambia. */
function authenticatedAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .map((entry: unknown) =>
      entry && typeof entry === 'object' && 'timestamp' in entry
        ? entry.timestamp
        : null,
    )
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
  return times.length ? Math.max(...times) : null;
}
export function createVerifier(issuer: string) {
  const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
    timeoutDuration: 3000,
  });
  return async (token: string): Promise<Identity> => {
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: 'authenticated',
        algorithms: ['ES256', 'RS256'],
        requiredClaims: ['sub', 'exp', 'iss', 'aud'],
      });
      const meta = payload.app_metadata as { provider?: unknown } | undefined;
      if (
        typeof payload.sub !== 'string' ||
        !uuid.test(payload.sub) ||
        payload.role !== 'authenticated' ||
        meta?.provider !== 'google'
      )
        throw new InvalidIdentity();
      return {
        subject: payload.sub.toLowerCase(),
        authenticatedAt: authenticatedAt(payload.amr),
      };
    } catch (error) {
      if (error instanceof errors.JWKSTimeout) throw error;
      if (
        error instanceof InvalidIdentity ||
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JOSEAlgNotAllowed ||
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWSSignatureVerificationFailed
      )
        throw new InvalidIdentity();
      throw error;
    }
  };
}
