/** Identidad verificada por firma. No implica admisión a la beta. */
export interface Identity {
  subject: string;
  /** Segundos Unix del último ingreso interactivo, si el token lo informa. */
  authenticatedAt: number | null;
}
export type Role = 'USER' | 'ADMIN';
/** Persona admitida y activa en Menutina. */
export interface Member {
  id: string;
  role: Role;
}
export interface MemberDirectory {
  find(subject: string): Promise<Member | null>;
}
/** Operaciones privilegiadas sobre Supabase Auth, sólo desde el servidor. */
export interface AuthAdmin {
  /** Email verificado por Google para la identidad, o null si no existe. */
  verifiedGoogleEmail(subject: string): Promise<string | null>;
  /** Elimina la identidad. Idempotente: una identidad inexistente cuenta como eliminada. */
  deleteUser(subject: string): Promise<void>;
}
export const MEMBERS = Symbol('members');
export const AUTH_ADMIN = Symbol('auth admin');
