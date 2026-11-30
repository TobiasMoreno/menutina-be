import { Prisma } from '../../generated/prisma/client.js';
import { isUniqueViolation, type Db } from '../../db/prisma.js';
import { Rational } from '../../shared/rational.js';
import type { FoodState, Unit } from '../../ingredients/domain/composition.js';
import {
  accessibleVersion,
  visibleVersionId,
} from '../../recipes/infrastructure/prisma-recipes.store.js';
import type { ExclusionSummary } from '../domain/eligibility.js';
import type { Slot } from '../domain/scoring.js';
import { MAX_CANDIDATES } from '../application/planning.service.js';
import type {
  CandidateReader,
  CandidateVersion,
  ItemChange,
  NewPlan,
  PlanStatus,
  PlanStore,
  PlanSummary,
  RawPlan,
  StoredScore,
} from '../application/ports.js';

const toDate = (civil: string) => new Date(civil + 'T00:00:00Z');
const toCivil = (date: Date) => date.toISOString().slice(0, 10);
const json = (value: unknown) =>
  value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);

const planSelect = {
  id: true,
  status: true,
  startDate: true,
  days: true,
  people: true,
  preset: true,
  weightTaste: true,
  weightNutrition: true,
  weightShopping: true,
  seed: true,
  algorithmVersion: true,
  preferencesRevision: true,
  restrictionsRevision: true,
  filledCount: true,
  unfilledCount: true,
  revision: true,
  createdAt: true,
  activatedAt: true,
  archivedAt: true,
  sourcePlanId: true,
} as const;
type PlanRow = Prisma.MealPlanGetPayload<{ select: typeof planSelect }>;
function toSummary(p: PlanRow): PlanSummary {
  return {
    id: p.id,
    status: p.status,
    startDate: toCivil(p.startDate),
    days: p.days,
    people: p.people,
    preset: p.preset,
    weights: {
      taste: p.weightTaste.toNumber(),
      nutrition: p.weightNutrition.toNumber(),
      shopping: p.weightShopping.toNumber(),
    },
    seed: p.seed,
    algorithmVersion: p.algorithmVersion,
    preferencesRevision: p.preferencesRevision,
    restrictionsRevision: p.restrictionsRevision,
    filledCount: p.filledCount,
    unfilledCount: p.unfilledCount,
    revision: p.revision,
    createdAt: p.createdAt,
    activatedAt: p.activatedAt,
    archivedAt: p.archivedAt,
    sourcePlanId: p.sourcePlanId,
  };
}

export class PrismaPlanningStore implements PlanStore, CandidateReader {
  constructor(private readonly db: Db) {}

  async timeZone(userId: string) {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { timeZone: true },
    });
    return user.timeZone;
  }

  /** Versiones accesibles para la persona, con favorito y disponibilidad por línea. */
  async accessibleVersions(userId: string): Promise<CandidateVersion[]> {
    const rows = await this.db.$queryRaw<{ version_id: string }[]>`
      SELECT v.id AS version_id
      FROM app.recipes r
      JOIN app.recipe_versions v ON v.id = ${visibleVersionId}
      WHERE ${accessibleVersion(userId)}
      ORDER BY v.id
      LIMIT ${MAX_CANDIDATES}`;
    return this.versionsById(
      userId,
      rows.map((r) => r.version_id),
    );
  }

  /**
   * Versiones por ID, sin filtrar acceso: sólo se usa con IDs ya planificados por la
   * persona o previamente validados como accesibles.
   */
  async versionsById(userId: string, ids: string[]) {
    if (!ids.length) return [];
    const versions = await this.db.recipeVersion.findMany({
      where: { id: { in: ids } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        recipeId: true,
        version: true,
        title: true,
        groupCode: true,
        servings: true,
        recipe: {
          select: {
            favorites: { where: { userId }, select: { userId: true } },
          },
        },
        lines: {
          orderBy: { position: 'asc' },
          select: {
            ingredientId: true,
            quantity: true,
            unit: true,
            state: true,
            ingredient: { select: { name: true, available: true } },
          },
        },
      },
    });
    return versions.map((v): CandidateVersion => ({
      versionId: v.id,
      recipeId: v.recipeId,
      version: v.version,
      title: v.title,
      group: v.groupCode,
      servings: v.servings,
      favorite: v.recipe.favorites.length > 0,
      lines: v.lines.map((l) => ({
        ingredientId: l.ingredientId,
        name: l.ingredient.name,
        quantity: Rational.parse(l.quantity.toFixed()),
        unit: l.unit as Unit,
        state: l.state as FoodState,
        available: l.ingredient.available,
      })),
    }));
  }

  async findByKey(userId: string, key: string) {
    return this.db.mealPlan.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
      select: { id: true, requestHash: true },
    });
  }

  async create(userId: string, plan: NewPlan) {
    try {
      return await this.db.$transaction(async (tx) => {
        // Bloquea las preferencias hasta confirmar: un cambio concurrente espera o invalida.
        const current = await tx.$queryRaw<{ revision: number }[]>`
          SELECT revision FROM app.user_preferences WHERE user_id = ${userId}::uuid FOR SHARE`;
        if (current[0]?.revision !== plan.preferencesRevision)
          return 'STALE' as const;
        const filled = plan.items.filter((i) => i.status === 'PLANNED').length;
        const created = await tx.mealPlan.create({
          data: {
            userId,
            startDate: toDate(plan.startDate),
            days: plan.days,
            people: plan.people,
            preset: plan.preset,
            weightTaste: plan.weights.taste,
            weightNutrition: plan.weights.nutrition,
            weightShopping: plan.weights.shopping,
            seed: plan.seed,
            algorithmVersion: plan.algorithmVersion,
            preferencesRevision: plan.preferencesRevision,
            restrictionsRevision: plan.restrictionsRevision,
            idempotencyKey: plan.idempotencyKey,
            requestHash: plan.requestHash,
            exclusions: plan.exclusions as unknown as Prisma.InputJsonValue,
            filledCount: filled,
            unfilledCount: plan.items.length - filled,
            sourcePlanId: plan.sourcePlanId,
          },
          select: { id: true },
        });
        await tx.mealPlanItem.createMany({
          data: plan.items.map((item) => ({
            planId: created.id,
            localDate: toDate(item.date),
            slot: item.slot,
            status: item.status,
            recipeVersionId: item.versionId,
            servings: item.servings,
            unfilledReason: item.reason,
            score: json(item.score),
            manual: item.manual,
          })),
        });
        return { id: created.id };
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'DUPLICATE' as const;
      throw error;
    }
  }

  async get(userId: string, id: string): Promise<RawPlan | null> {
    const plan = await this.db.mealPlan.findFirst({
      where: { id, userId },
      select: {
        ...planSelect,
        exclusions: true,
        items: {
          orderBy: [{ localDate: 'asc' }, { slot: 'asc' }],
          select: {
            id: true,
            localDate: true,
            slot: true,
            status: true,
            recipeVersionId: true,
            servings: true,
            unfilledReason: true,
            score: true,
            manual: true,
            recipeVersion: {
              select: {
                recipeId: true,
                version: true,
                title: true,
                groupCode: true,
              },
            },
          },
        },
      },
    });
    if (!plan) return null;
    return {
      ...toSummary(plan),
      exclusions: plan.exclusions as unknown as ExclusionSummary,
      items: plan.items.map((i) => ({
        id: i.id,
        date: toCivil(i.localDate),
        slot: i.slot as Slot,
        status: i.status,
        versionId: i.recipeVersionId,
        servings: i.servings,
        reason: i.unfilledReason,
        score: i.score as unknown as StoredScore | null,
        manual: i.manual,
        recipe: i.recipeVersion
          ? {
              recipeId: i.recipeVersion.recipeId,
              version: i.recipeVersion.version,
              title: i.recipeVersion.title,
              group: i.recipeVersion.groupCode,
            }
          : null,
      })),
    };
  }

  async activeId(userId: string) {
    const plan = await this.db.mealPlan.findFirst({
      where: { userId, status: 'ACTIVE' },
      select: { id: true },
    });
    return plan?.id ?? null;
  }

  async list(
    userId: string,
    status: PlanStatus | undefined,
    limit: number,
    after: [string, string] | null,
  ) {
    const rows = await this.db.mealPlan.findMany({
      where: {
        userId,
        ...(status ? { status } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: new Date(after[0]) } },
                { createdAt: new Date(after[0]), id: { lt: after[1] } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: planSelect,
    });
    return rows.map(toSummary);
  }

  async activate(
    userId: string,
    planId: string,
    expectedRevision: number,
    expectedActiveId: string | null,
    now: Date,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        // Serializa las activaciones del titular.
        await tx.$queryRaw`SELECT id FROM app.users WHERE id = ${userId}::uuid FOR UPDATE`;
        const active = await tx.mealPlan.findFirst({
          where: { userId, status: 'ACTIVE' },
          select: { id: true },
        });
        if ((active?.id ?? null) !== expectedActiveId)
          return 'ACTIVE_CHANGED' as const;
        if (active)
          await tx.mealPlan.update({
            where: { id: active.id },
            data: {
              status: 'ARCHIVED',
              archivedAt: now,
              revision: { increment: 1 },
            },
          });
        const { count } = await tx.mealPlan.updateMany({
          where: {
            id: planId,
            userId,
            status: 'PROPOSED',
            revision: expectedRevision,
          },
          data: {
            status: 'ACTIVE',
            activatedAt: now,
            revision: { increment: 1 },
          },
        });
        if (count === 0) throw new Error('STALE_PLAN');
        return 'OK' as const;
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'STALE_PLAN')
        return 'CONFLICT' as const;
      // El índice único parcial rechaza un segundo activo aun sin el bloqueo.
      if (isUniqueViolation(error)) return 'ACTIVE_CHANGED' as const;
      throw error;
    }
  }

  async updateItems(
    userId: string,
    planId: string,
    expectedRevision: number,
    changes: ItemChange[],
  ) {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.mealPlan.updateMany({
        where: {
          id: planId,
          userId,
          revision: expectedRevision,
          status: { in: ['PROPOSED', 'ACTIVE'] },
        },
        data: { revision: { increment: 1 } },
      });
      if (count === 0) return 'CONFLICT' as const;
      for (const c of changes)
        await tx.mealPlanItem.update({
          where: { id: c.itemId, planId },
          data: {
            status: c.status,
            recipeVersionId: c.versionId,
            servings: c.servings,
            unfilledReason: c.reason,
            score: json(c.score),
            manual: c.manual,
          },
        });
      return 'OK' as const;
    });
  }
}
