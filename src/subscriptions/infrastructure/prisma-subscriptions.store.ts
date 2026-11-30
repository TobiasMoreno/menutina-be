import type { Db } from '../../db/prisma.js';
import { isUniqueViolation } from '../../db/prisma.js';
import { audit } from '../../audit/audit.js';
import { Conflict } from '../../shared/errors.js';
import {
  parseEntitlements,
  type AssignmentRecord,
  type PlanRecord,
} from '../domain/entitlements.js';
import type {
  AssignmentChange,
  SubscriptionStore,
} from '../application/subscriptions.service.js';

const assignmentColumns = {
  userId: true,
  planCode: true,
  planVersion: true,
  source: true,
  actorId: true,
  startsAt: true,
} as const;

export class PrismaSubscriptionStore implements SubscriptionStore {
  constructor(private readonly db: Db) {}

  async plans(): Promise<PlanRecord[]> {
    const rows = await this.db.subscriptionPlan.findMany({
      orderBy: [{ position: 'asc' }, { code: 'asc' }, { version: 'asc' }],
    });
    return rows.map((r) => ({
      code: r.code,
      version: r.version,
      name: r.name,
      public: r.public,
      position: r.position,
      entitlements: parseEntitlements(r.entitlements),
      availableUntil: r.availableUntil,
    }));
  }

  async current(userId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        invitation: { select: { id: true } },
        subscriptions: {
          where: { endsAt: null },
          select: assignmentColumns,
        },
      },
    });
    if (!user) return null;
    return {
      assignment: user.subscriptions[0] ?? null,
      betaMember: user.invitation !== null,
    };
  }

  async change(userId: string, change: AssignmentChange, now: Date) {
    try {
      return await this.db.$transaction(async (tx) => {
        // Serializa cambios de la misma persona; el índice parcial es la última defensa.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM app.users WHERE id = ${userId}::uuid FOR UPDATE`;
        if (locked.length === 0) return null;
        const current = await tx.userSubscription.findFirst({
          where: { userId, endsAt: null },
          select: { id: true, ...assignmentColumns },
        });
        const next = change.decide(current);
        const unchanged = next
          ? current?.planCode === next.code &&
            current.planVersion === next.version &&
            current.source === change.source
          : current === null;
        if (unchanged) return { changed: false };
        if (current)
          await tx.userSubscription.update({
            where: { id: current.id },
            data: { endsAt: now },
          });
        if (next)
          await tx.userSubscription.create({
            data: {
              userId,
              planCode: next.code,
              planVersion: next.version,
              source: change.source,
              actorId: change.actorId,
              startsAt: now,
            },
          });
        await audit(tx, {
          actorId: change.actorId,
          action:
            change.source === 'SIMULATED'
              ? 'subscription.simulated'
              : next
                ? 'subscription.assigned'
                : 'subscription.cleared',
          targetType: 'user',
          targetId: userId,
        });
        return { changed: true };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new Conflict(
          'SUBSCRIPTION_CHANGED',
          'El plan cambió en otra sesión. Recargá y volvé a intentar.',
        );
      throw error;
    }
  }

  async listCurrent(
    limit: number,
    after: [string, string] | null,
  ): Promise<AssignmentRecord[]> {
    const startsAt = after ? new Date(after[0]) : null;
    return this.db.userSubscription.findMany({
      where: {
        endsAt: null,
        ...(after && startsAt
          ? {
              OR: [
                { startsAt: { lt: startsAt } },
                { startsAt, userId: { lt: after[1] } },
              ],
            }
          : {}),
      },
      orderBy: [{ startsAt: 'desc' }, { userId: 'desc' }],
      take: limit,
      select: assignmentColumns,
    });
  }
}
