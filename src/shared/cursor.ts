import { RuleViolation } from './errors.js';

/** Cursor opaco con las claves de orden de la última fila entregada. */
export function encodeKeys(keys: string[] | null): string | null {
  return keys ? Buffer.from(JSON.stringify(keys)).toString('base64url') : null;
}
export function decodeKeys(
  raw: string | undefined,
  size: number,
): string[] | null {
  if (!raw) return null;
  try {
    const keys: unknown = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    );
    if (
      Array.isArray(keys) &&
      keys.length === size &&
      keys.every((k) => typeof k === 'string' && k.length <= 200)
    )
      return keys as string[];
  } catch {
    // Se informa como cursor inválido.
  }
  throw new RuleViolation('INVALID_CURSOR', 'El cursor no es válido.');
}
