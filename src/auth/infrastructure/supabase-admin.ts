import type { AuthAdmin } from '../application/identity.js';
import { DependencyUnavailable } from '../../shared/errors.js';

const unavailable = () =>
  new DependencyUnavailable(
    'AUTH_UNAVAILABLE',
    'No pudimos comunicarnos con el servicio de identidad.',
  );
/** Adaptador de la API administrativa de Supabase Auth. La clave secreta nunca sale del servidor. */
export function createSupabaseAdmin(
  authUrl: string,
  secretKey: string,
): AuthAdmin {
  const call = async (method: string, subject: string) => {
    try {
      return await fetch(
        authUrl + '/admin/users/' + encodeURIComponent(subject),
        {
          method,
          headers: { apikey: secretKey, Authorization: 'Bearer ' + secretKey },
          signal: AbortSignal.timeout(3000),
        },
      );
    } catch {
      throw unavailable();
    }
  };
  return {
    async verifiedGoogleEmail(subject) {
      const res = await call('GET', subject);
      if (res.status === 404) return null;
      if (!res.ok) throw unavailable();
      const user = (await res.json()) as {
        identities?: {
          provider?: unknown;
          identity_data?: { email?: unknown; email_verified?: unknown };
        }[];
      };
      // identity_data proviene de Google; user_metadata es editable por la persona.
      const google = user.identities?.find((i) => i.provider === 'google');
      const email = google?.identity_data?.email;
      return typeof email === 'string' &&
        google?.identity_data?.email_verified === true
        ? email
        : null;
    },
    async deleteUser(subject) {
      const res = await call('DELETE', subject);
      if (!res.ok && res.status !== 404) throw unavailable();
    },
  };
}
