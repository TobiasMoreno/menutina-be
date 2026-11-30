import { AppError } from '../../shared/errors.js';
import {
  nutritionOf,
  type Nutrient,
} from '../../ingredients/domain/composition.js';
import type { Evidence } from '../../ingredients/domain/evidence.js';
import {
  normalizedWeights,
  restrictionsOf,
  type Restrictions,
} from '../../preferences/domain/preferences.js';
import type {
  PreferencesService,
  StoredPreferences,
} from '../../preferences/application/preferences.service.js';
import type { GoalsService } from '../../nutrition/application/goals.service.js';
import type { MealTargets } from '../../nutrition/domain/goals.js';
import type { Candidate } from '../domain/eligibility.js';
import type { NormalizedWeights, Slot, Targets } from '../domain/scoring.js';
import type {
  CandidateReader,
  CandidateVersion,
  PlanningCatalog,
} from './ports.js';

const NUTRIENT_OF: Record<keyof MealTargets, Nutrient> = {
  kcal: 'KCAL',
  proteinG: 'PROTEIN',
  carbsG: 'CARBS',
  fatG: 'FAT',
};
const toTargets = (t: MealTargets): Targets =>
  Object.fromEntries(
    Object.entries(t).map(([k, v]) => [NUTRIENT_OF[k as keyof MealTargets], v]),
  ) as Targets;

/** Preferencias, restricciones vigentes y metas por turno de una persona. */
export interface PlanningContext {
  prefs: StoredPreferences;
  restrictions: Restrictions;
  targets: Record<Slot, Targets> | null;
  weights: NormalizedWeights;
  frequencies: Map<string, number>;
  favoriteIngredients: Set<string>;
}
export async function loadContext(
  preferences: PreferencesService,
  goals: GoalsService,
  userId: string,
): Promise<PlanningContext> {
  const prefs = await preferences.get(userId);
  const goal = await goals.get(userId).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'GOALS_NOT_SET')
      return null;
    throw error;
  });
  const targets = goal
    ? {
        LUNCH: toTargets(goal.perMeal.lunch),
        DINNER: toTargets(goal.perMeal.dinner),
      }
    : null;
  return {
    prefs,
    restrictions: restrictionsOf(prefs),
    targets,
    weights: normalizedWeights(prefs.weights, targets !== null),
    frequencies: new Map(
      prefs.groupFrequencies.map((g) => [g.group, g.perWeek]),
    ),
    favoriteIngredients: new Set(
      prefs.ingredients
        .filter((i) => i.kind === 'FAVORITE')
        .map((i) => i.ingredientId),
    ),
  };
}

/** Prepara evidencia, alcanzables y aporte por porción de cada versión. */
export class CandidateBuilder {
  constructor(
    readonly reader: CandidateReader,
    private readonly catalog: PlanningCatalog,
  ) {}

  async build(versions: CandidateVersion[]): Promise<Candidate[]> {
    const groups = versions.map((v) => [
      ...new Set(v.lines.map((l) => l.ingredientId)),
    ]);
    const [evidence, compositions] = await Promise.all([
      this.catalog.evidenceWithReach(groups),
      this.catalog.compositions([...new Set(groups.flat())]),
    ]);
    return versions.map((v, i) => {
      const nutrition = nutritionOf(v.lines, compositions, v.servings);
      const detail = evidence[i] as { evidence: Evidence; reachable: string[] };
      return {
        versionId: v.versionId,
        recipeId: v.recipeId,
        title: v.title,
        group: v.group,
        favorite: v.favorite,
        ingredientIds: groups[i] as string[],
        reachable: detail.reachable,
        unavailable: [
          ...new Set(
            v.lines.filter((l) => !l.available).map((l) => l.ingredientId),
          ),
        ],
        evidence: detail.evidence,
        perServing: {
          KCAL: nutrition.KCAL.perServing,
          PROTEIN: nutrition.PROTEIN.perServing,
          CARBS: nutrition.CARBS.perServing,
          FAT: nutrition.FAT.perServing,
        },
      };
    });
  }

  compositions(ids: string[]) {
    return this.catalog.compositions(ids);
  }
}
