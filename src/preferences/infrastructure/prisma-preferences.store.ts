import { isUniqueViolation, type Db, type Tx } from '../../db/prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Preferences } from '../domain/preferences.js';
import {
  revisionConflict,
  type MissingReferences,
  type PreferencesStore,
  type StoredPreferences,
} from '../application/preferences.service.js';

const include = {
  user: {
    select: {
      ingredients: { select: { ingredientId: true, kind: true } },
      allergens: { select: { allergenCode: true, kind: true } },
      frequencies: { select: { groupCode: true, perWeek: true } },
    },
  },
} as const;
type Row = Prisma.UserPreferencesGetPayload<{ include: typeof include }>;
function toStored(row: Row): StoredPreferences {
  return {
    people: row.people,
    diet: row.diet,
    minRepeatDays: row.minRepeatDays,
    preset: row.preset,
    weights: {
      taste: row.weightTaste.toNumber(),
      nutrition: row.weightNutrition.toNumber(),
      shopping: row.weightShopping.toNumber(),
    },
    ingredients: row.user.ingredients
      .map((i) => ({ ingredientId: i.ingredientId, kind: i.kind }))
      .sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)),
    restrictions: row.user.allergens
      .map((a) => ({ allergen: a.allergenCode, kind: a.kind }))
      .sort((a, b) => a.allergen.localeCompare(b.allergen)),
    groupFrequencies: row.user.frequencies
      .map((f) => ({ group: f.groupCode, perWeek: f.perWeek }))
      .sort((a, b) => a.group.localeCompare(b.group)),
    revision: row.revision,
    restrictionsRevision: row.restrictionsRevision,
    onboardingCompletedAt: row.onboardingCompletedAt,
    updatedAt: row.updatedAt,
  };
}
function scalars(p: Preferences) {
  return {
    people: p.people,
    diet: p.diet,
    minRepeatDays: p.minRepeatDays,
    preset: p.preset,
    weightTaste: p.weights.taste,
    weightNutrition: p.weights.nutrition,
    weightShopping: p.weights.shopping,
  };
}
async function replaceSelections(tx: Tx, userId: string, p: Preferences) {
  await tx.userIngredientPreference.deleteMany({ where: { userId } });
  await tx.userAllergen.deleteMany({ where: { userId } });
  await tx.userGroupFrequency.deleteMany({ where: { userId } });
  await tx.userIngredientPreference.createMany({
    data: p.ingredients.map((i) => ({ userId, ...i })),
  });
  await tx.userAllergen.createMany({
    data: p.restrictions.map((r) => ({
      userId,
      allergenCode: r.allergen,
      kind: r.kind,
    })),
  });
  await tx.userGroupFrequency.createMany({
    data: p.groupFrequencies.map((g) => ({
      userId,
      groupCode: g.group,
      perWeek: g.perWeek,
    })),
  });
}

export class PrismaPreferencesStore implements PreferencesStore {
  constructor(private readonly db: Db) {}

  async get(userId: string) {
    const row = await this.db.userPreferences.findUnique({
      where: { userId },
      include,
    });
    return row ? toStored(row) : null;
  }

  async missingReferences(p: Preferences): Promise<MissingReferences> {
    const ids = p.ingredients.map((i) => i.ingredientId);
    const codes = p.restrictions.map((r) => r.allergen);
    const groups = p.groupFrequencies.map((g) => g.group);
    const [foundIngredients, foundAllergens, foundGroups] = await Promise.all([
      this.db.ingredient.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      }),
      this.db.allergen.findMany({
        where: { code: { in: codes } },
        select: { code: true },
      }),
      this.db.recipeGroup.findMany({
        where: { code: { in: groups } },
        select: { code: true },
      }),
    ]);
    const missing = (wanted: string[], found: string[]) =>
      wanted.filter((x) => !found.includes(x));
    return {
      ingredients: missing(
        ids,
        foundIngredients.map((i) => i.id),
      ),
      allergens: missing(
        codes,
        foundAllergens.map((a) => a.code),
      ),
      groups: missing(
        groups,
        foundGroups.map((g) => g.code),
      ),
    };
  }

  async create(
    userId: string,
    p: Preferences,
    completeOnboarding: boolean,
    now: Date,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.userPreferences.create({
          data: {
            userId,
            ...scalars(p),
            onboardingCompletedAt: completeOnboarding ? now : null,
          },
        });
        await replaceSelections(tx, userId, p);
        return toStored(
          await tx.userPreferences.findUniqueOrThrow({
            where: { userId },
            include,
          }),
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw revisionConflict();
      throw error;
    }
  }

  async update(
    userId: string,
    expectedRevision: number,
    p: Preferences,
    bumpRestrictions: boolean,
    completeOnboarding: boolean,
    now: Date,
  ) {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.userPreferences.updateMany({
        where: { userId, revision: expectedRevision },
        data: {
          ...scalars(p),
          revision: { increment: 1 },
          ...(bumpRestrictions
            ? { restrictionsRevision: { increment: 1 } }
            : {}),
        },
      });
      if (count === 0) return null;
      if (completeOnboarding)
        await tx.userPreferences.updateMany({
          where: { userId, onboardingCompletedAt: null },
          data: { onboardingCompletedAt: now },
        });
      await replaceSelections(tx, userId, p);
      return toStored(
        await tx.userPreferences.findUniqueOrThrow({
          where: { userId },
          include,
        }),
      );
    });
  }
}
