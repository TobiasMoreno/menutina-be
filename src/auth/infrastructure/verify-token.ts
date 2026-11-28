import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
export class InvalidIdentity extends Error {}
export function createVerifier(issuer: string) {
  const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
    timeoutDuration: 3000,
  });
  return async (token: string): Promise<string> => {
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
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.sub) ||
        payload.role !== 'authenticated' ||
        meta?.provider !== 'google'
      )
        throw new InvalidIdentity();
      return payload.sub;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout) throw error;
      if (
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
