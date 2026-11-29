import type { Tx } from '../db/prisma.js';
/** Diccionario cerrado de acciones auditadas. Nunca incluye emails, salud ni cuerpos. */
export type AuditAction =
  | 'invitation.created'
  | 'invitation.revoked'
  | 'invitation.consumed'
  | 'account.deletion_requested'
  | 'account.deletion_completed';
/** Registra la acción dentro de la misma transacción que la produce. */
export function audit(
  tx: Tx,
  entry: {
    actorId: string | null;
    action: AuditAction;
    targetType: 'invitation' | 'user';
    targetId: string;
  },
) {
  return tx.auditLog.create({ data: entry });
}
