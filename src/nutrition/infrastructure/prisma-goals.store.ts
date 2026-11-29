import { isUniqueViolation, type Db } from '../../db/prisma.js';
import type { GoalsInput } from '../domain/goals.js';
import {
  goalsConflict,
  type GoalsStore,
  type StoredGoals,
} from '../application/goals.service.js';

type Row = NonNullable<Awaited<ReturnType<Db['nutritionGoals']['findUnique']>>>;
function toStored(row: Row): StoredGoals {
  return {
    kcal: row.kcal,
    proteinG: row.proteinG?.toNumber() ?? null,
    carbsG: row.carbsG?.toNumber() ?? null,
    fatG: row.fatG?.toNumber() ?? null,
    coveragePct: row.coveragePct,
    lunchSharePct: row.lunchSharePct,
    revision: row.revision,
    updatedAt: row.updatedAt,
  };
}
const data = (g: GoalsInput) => ({
  kcal: g.kcal,
  proteinG: g.proteinG,
  carbsG: g.carbsG,
  fatG: g.fatG,
  coveragePct: g.coveragePct,
  lunchSharePct: g.lunchSharePct,
});

export class PrismaGoalsStore implements GoalsStore {
  constructor(private readonly db: Db) {}
  async get(userId: string) {
    const row = await this.db.nutritionGoals.findUnique({ where: { userId } });
    return row ? toStored(row) : null;
  }
  async create(userId: string, goals: GoalsInput) {
    try {
      return toStored(
        await this.db.nutritionGoals.create({
          data: { userId, ...data(goals) },
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw goalsConflict();
      throw error;
    }
  }
  async update(userId: string, expectedRevision: number, goals: GoalsInput) {
    const { count } = await this.db.nutritionGoals.updateMany({
      where: { userId, revision: expectedRevision },
      data: { ...data(goals), revision: { increment: 1 } },
    });
    return count ? this.get(userId) : null;
  }
  async delete(userId: string) {
    const { count } = await this.db.nutritionGoals.deleteMany({
      where: { userId },
    });
    return count > 0;
  }
}
