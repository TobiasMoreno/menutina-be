export function trustUrl(value: string | undefined, name: string): string {
  if (!value) throw new Error('Falta ' + name);
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('URL inválida para ' + name);
  return url.href.replace(/\/$/, '');
}

export function readConfig() {
  const issuer = trustUrl(process.env.SUPABASE_ISSUER, 'SUPABASE_ISSUER');
  const origin = trustUrl(process.env.WEB_ORIGIN, 'WEB_ORIGIN');
  if (origin !== new URL(origin).origin)
    throw new Error('WEB_ORIGIN debe ser un origen.');
  if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL');
  const port = Number(process.env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Puerto inválido.');
  return { issuer, origin, port, databaseUrl: process.env.DATABASE_URL };
}
