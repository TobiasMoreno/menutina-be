import type { Tx } from '../db/prisma.js';
/** Diccionario cerrado de acciones auditadas. Nunca incluye emails, salud ni cuerpos. */
export type AuditAction =
  | 'invitation.created'
  | 'invitation.revoked'
  | 'invitation.consumed'
  | 'account.deletion_requested'
  | 'account.deletion_completed'
  | 'ingredient.created'
  | 'ingredient.updated'
  | 'ingredient.composition_updated'
  | 'recipe.created'
  | 'recipe.version_created'
  | 'recipe.submitted'
  | 'recipe.approved'
  | 'recipe.rejected'
  | 'recipe.published'
  | 'recipe.archived'
  | 'recipe_image.uploaded'
  | 'subscription.simulated'
  | 'subscription.assigned'
  | 'subscription.cleared';
export type AuditTarget =
  'invitation' | 'user' | 'ingredient' | 'recipe' | 'recipe_image';
/** Registra la acción dentro de la misma transacción que la produce. */
export function audit(
  tx: Tx,
  entry: {
    actorId: string | null;
    action: AuditAction;
    targetType: AuditTarget;
    targetId: string;
  },
) {
  return tx.auditLog.create({ data: entry });
}
