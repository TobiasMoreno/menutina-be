import type { Db } from '../../db/prisma.js';
import { audit } from '../../audit/audit.js';
import type { AccountStore } from '../application/account.service.js';

export class PrismaAccountStore implements AccountStore {
  constructor(private readonly db: Db) {}

  async profile(userId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        timeZone: true,
        createdAt: true,
        preferences: { select: { onboardingCompletedAt: true } },
        goals: { select: { userId: true } },
      },
    });
    if (!user) return null;
    return {
      id: user.id,
      role: user.role,
      timeZone: user.timeZone,
      createdAt: user.createdAt,
      onboardingCompleted: Boolean(user.preferences?.onboardingCompletedAt),
      hasNutritionGoals: user.goals !== null,
    };
  }

  async updateTimeZone(userId: string, timeZone: string) {
    await this.db.user.update({ where: { id: userId }, data: { timeZone } });
  }

  async exportData(userId: string) {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        timeZone: true,
        createdAt: true,
        updatedAt: true,
        invitation: {
          select: { email: true, createdAt: true, consumedAt: true },
        },
        preferences: {
          omit: { userId: true },
        },
        ingredients: { select: { ingredientId: true, kind: true } },
        allergens: { select: { allergenCode: true, kind: true } },
        frequencies: { select: { groupCode: true, perWeek: true } },
        goals: { omit: { userId: true } },
      },
    });
    return {
      exportedAt: new Date().toISOString(),
      format: 'menutina-export/1',
      account: {
        id: user.id,
        role: user.role,
        timeZone: user.timeZone,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      invitation: user.invitation,
      preferences: user.preferences,
      ingredientPreferences: user.ingredients,
      restrictions: user.allergens,
      groupFrequencies: user.frequencies,
      nutritionGoals: user.goals,
    };
  }

  async beginDeletion(userId: string, now: Date) {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.user.deleteMany({ where: { id: userId } });
      if (count === 0) return false;
      await tx.accountDeletion.upsert({
        where: { userId },
        create: { userId, requestedAt: now },
        update: { requestedAt: now, completedAt: null },
      });
      await audit(tx, {
        actorId: userId,
        action: 'account.deletion_requested',
        targetType: 'user',
        targetId: userId,
      });
      return true;
    });
  }

  async deletionPending(userId: string) {
    const row = await this.db.accountDeletion.findUnique({
      where: { userId },
      select: { completedAt: true },
    });
    return Boolean(row && !row.completedAt);
  }

  async recordPurge(userId: string, result: 'ok' | 'failed', now: Date) {
    await this.db.$transaction(async (tx) => {
      if (result === 'failed') {
        await tx.accountDeletion.update({
          where: { userId },
          data: { attempts: { increment: 1 }, lastFailure: 'AUTH_UNAVAILABLE' },
        });
        return;
      }
      const { count } = await tx.accountDeletion.updateMany({
        where: { userId, completedAt: null },
        data: {
          attempts: { increment: 1 },
          completedAt: now,
          lastFailure: null,
        },
      });
      if (count)
        await audit(tx, {
          actorId: userId,
          action: 'account.deletion_completed',
          targetType: 'user',
          targetId: userId,
        });
    });
  }

  async pendingDeletions(limit: number) {
    const rows = await this.db.accountDeletion.findMany({
      where: { completedAt: null },
      orderBy: { requestedAt: 'asc' },
      take: limit,
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }
}
