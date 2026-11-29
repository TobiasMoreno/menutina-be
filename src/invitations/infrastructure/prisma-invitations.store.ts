import type { Db } from '../../db/prisma.js';
import { isUniqueViolation } from '../../db/prisma.js';
import { audit } from '../../audit/audit.js';
import type { Member, Role } from '../../auth/application/identity.js';
import { Conflict, NotFound } from '../../shared/errors.js';
import type { InvitationState } from '../domain/invitation.js';
import type {
  InvitationRecord,
  InvitationStore,
} from '../application/invitations.service.js';

type Cursor = { createdAt: Date; id: string };
const columns = {
  id: true,
  email: true,
  role: true,
  createdAt: true,
  expiresAt: true,
  revokedAt: true,
  consumedAt: true,
} as const;

export class PrismaInvitationStore implements InvitationStore {
  constructor(private readonly db: Db) {}

  async findMember(subject: string): Promise<Member | null> {
    return this.db.user.findUnique({
      where: { id: subject },
      select: { id: true, role: true },
    });
  }
  async deletionPending(subject: string): Promise<boolean> {
    const row = await this.db.accountDeletion.findUnique({
      where: { userId: subject },
      select: { completedAt: true },
    });
    return Boolean(row && !row.completedAt);
  }

  /**
   * Consume la invitación pendiente del email y crea el usuario en una transacción.
   * `check` aplica la regla de dominio sobre la fila bloqueada.
   */
  async admit(
    subject: string,
    email: string,
    now: Date,
    check: (invitation: InvitationState | null) => void,
  ): Promise<Member> {
    return this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        {
          id: string;
          role: Role;
          expires_at: Date;
          revoked_at: Date | null;
          consumed_at: Date | null;
        }[]
      >`SELECT id, role::text AS role, expires_at, revoked_at, consumed_at
        FROM app.beta_invitations
        WHERE email = ${email} AND revoked_at IS NULL AND consumed_at IS NULL
        FOR UPDATE`;
      // Otra sesión pudo consumirla mientras esperábamos el bloqueo.
      const existing = await tx.user.findUnique({
        where: { id: subject },
        select: { id: true, role: true },
      });
      if (existing) return existing;
      const row = locked[0];
      check(
        row
          ? {
              expiresAt: row.expires_at,
              revokedAt: row.revoked_at,
              consumedAt: row.consumed_at,
            }
          : null,
      );
      if (!row) throw new Error('Regla de admisión no aplicada.');
      const user = await tx.user.create({
        data: { id: subject, role: row.role },
        select: { id: true, role: true },
      });
      await tx.betaInvitation.update({
        where: { id: row.id },
        data: { consumedAt: now, consumedBy: subject },
      });
      await audit(tx, {
        actorId: subject,
        action: 'invitation.consumed',
        targetType: 'invitation',
        targetId: row.id,
      });
      return user;
    });
  }

  async create(
    actorId: string,
    input: { email: string; role: Role; expiresAt: Date },
  ): Promise<InvitationRecord> {
    try {
      return await this.db.$transaction(async (tx) => {
        const created = await tx.betaInvitation.create({
          data: { ...input, createdBy: actorId },
          select: columns,
        });
        await audit(tx, {
          actorId,
          action: 'invitation.created',
          targetType: 'invitation',
          targetId: created.id,
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new Conflict(
          'INVITATION_PENDING',
          'Ya existe una invitación pendiente para ese email.',
        );
      throw error;
    }
  }

  async list(
    limit: number,
    after: Cursor | null,
  ): Promise<{ items: InvitationRecord[]; next: Cursor | null }> {
    const rows = await this.db.betaInvitation.findMany({
      select: columns,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      where: after
        ? {
            OR: [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ],
          }
        : undefined,
    });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      next:
        rows.length > limit && last
          ? { createdAt: last.createdAt, id: last.id }
          : null,
    };
  }

  async revoke(
    actorId: string,
    id: string,
    now: Date,
  ): Promise<InvitationRecord> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.betaInvitation.updateMany({
        where: { id, revokedAt: null, consumedAt: null },
        data: { revokedAt: now },
      });
      const row = await tx.betaInvitation.findUnique({
        where: { id },
        select: columns,
      });
      if (!row)
        throw new NotFound('INVITATION_NOT_FOUND', 'La invitación no existe.');
      if (count === 0)
        throw new Conflict(
          'INVITATION_CLOSED',
          'La invitación ya fue usada o revocada.',
        );
      await audit(tx, {
        actorId,
        action: 'invitation.revoked',
        targetType: 'invitation',
        targetId: id,
      });
      return row;
    });
  }
}
