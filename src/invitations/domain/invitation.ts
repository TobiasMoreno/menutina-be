import { AccessDenied, RuleViolation } from '../../shared/errors.js';

export type InvitationStatus = 'PENDING' | 'EXPIRED' | 'REVOKED' | 'CONSUMED';
export interface InvitationState {
  expiresAt: Date;
  revokedAt: Date | null;
  consumedAt: Date | null;
}
export const MAX_INVITATION_DAYS = 60;

/** Forma canónica del identificador: recorta y pasa a minúsculas. */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new RuleViolation('INVALID_EMAIL', 'El email no es válido.');
  return email;
}
export function invitationStatus(
  invitation: InvitationState,
  now: Date,
): InvitationStatus {
  if (invitation.consumedAt) return 'CONSUMED';
  if (invitation.revokedAt) return 'REVOKED';
  return invitation.expiresAt.getTime() <= now.getTime()
    ? 'EXPIRED'
    : 'PENDING';
}
export function expiry(now: Date, days: number): Date {
  if (!Number.isInteger(days) || days < 1 || days > MAX_INVITATION_DAYS)
    throw new RuleViolation(
      'INVALID_EXPIRY',
      'La vigencia debe estar entre 1 y ' + MAX_INVITATION_DAYS + ' días.',
    );
  return new Date(now.getTime() + days * 86_400_000);
}
export const invitationRequired = () =>
  new AccessDenied(
    'INVITATION_REQUIRED',
    'No encontramos una invitación vigente para tu cuenta de Google.',
  );
/** Sólo una invitación pendiente y vigente admite. Revocadas o vencidas nunca. */
export function assertAdmits(invitation: InvitationState | null, now: Date) {
  if (!invitation) throw invitationRequired();
  const status = invitationStatus(invitation, now);
  if (status === 'EXPIRED')
    throw new AccessDenied(
      'INVITATION_EXPIRED',
      'Tu invitación venció. Pedí una nueva a quien te invitó.',
    );
  if (status !== 'PENDING') throw invitationRequired();
}
