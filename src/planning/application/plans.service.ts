import { Conflict, NotFound, RuleViolation } from '../../shared/errors.js';
import { decodeKeys, encodeKeys } from '../../shared/cursor.js';
import {
  nutritionOf,
  scaleQuantity,
  type Nutrient,
} from '../../ingredients/domain/composition.js';
import type { PreferencesService } from '../../preferences/application/preferences.service.js';
import type { GoalsService } from '../../nutrition/application/goals.service.js';
import { daysBetween } from '../domain/dates.js';
import {
  exclusionReasons,
  type Candidate,
  type ExclusionReason,
} from '../domain/eligibility.js';
import {
  applyPatch,
  assertActivatable,
  countItems,
  dayTotals,
  swapContents,
  type EvaluatedItem,
  type ItemContent,
  type ItemPatch,
} from '../domain/editing.js';
import { scoreCandidate, seededRank } from '../domain/scoring.js';
import {
  CandidateBuilder,
  loadContext,
  type PlanningContext,
} from './context.js';
import { planNotFound } from './planning.service.js';
import type {
  PlanStatus,
  PlanStore,
  RawItem,
  RawPlan,
  StoredScore,
} from './ports.js';

export interface PlanItemView extends RawItem {
  /** Compatibilidad con las restricciones actuales; null si no hay receta. */
  compatible: boolean | null;
  incompatibleReasons: ExclusionReason[];
  perServing: Record<Nutrient, string | null> | null;
}
export type PlanView = Omit<RawPlan, 'items'> & {
  currentRestrictionsRevision: number;
  items: PlanItemView[];
  counts: ReturnType<typeof countItems>;
  dayTotals: ReturnType<typeof dayTotals>;
  /** Las restricciones cambiaron desde que se creó el plan. */
  restrictionsOutdated: boolean;
};

export const MAX_ALTERNATIVES = 3;
const itemNotFound = () =>
  new NotFound('ITEM_NOT_FOUND', 'No encontramos esa comida en el plan.');
const revisionConflict = () =>
  new Conflict(
    'PLAN_REVISION_CONFLICT',
    'El menú cambió en otra sesión. Recargá antes de volver a editar.',
  );
const reasonText: Record<ExclusionReason, string> = {
  UNAVAILABLE_INGREDIENT: 'tiene ingredientes no disponibles',
  INCOMPLETE_RECIPE: 'tiene datos incompletos',
  INSUFFICIENT_EVIDENCE:
    'no tiene información suficiente para tus restricciones',
  REJECTED_INGREDIENT: 'contiene algo que no comés',
  ALLERGEN: 'contiene un alérgeno declarado',
  DIET: 'no es compatible con tu alimentación',
};

/** Sólo los campos editables de un turno. */
const content = (i: ItemContent) => ({
  status: i.status,
  versionId: i.versionId,
  servings: i.servings,
  reason: i.reason,
  score: i.score as StoredScore | null,
  manual: i.manual,
});

/** Lectura, activación y edición de planes propios (F6). */
export class PlansService {
  constructor(
    private readonly store: PlanStore,
    private readonly builder: CandidateBuilder,
    private readonly preferences: PreferencesService,
    private readonly goals: GoalsService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * La compatibilidad se evalúa en cada lectura contra las restricciones vigentes:
   * un cambio de alergias o rechazados se refleja de inmediato (AC-023).
   */
  async get(userId: string, id: string): Promise<PlanView> {
    const plan = await this.store.get(userId, id);
    if (!plan) throw planNotFound();
    const ctx = await loadContext(this.preferences, this.goals, userId);
    return this.evaluate(userId, plan, ctx);
  }

  async active(userId: string) {
    const id = await this.store.activeId(userId);
    if (!id)
      throw new NotFound('NO_ACTIVE_PLAN', 'Todavía no activaste un menú.');
    return this.get(userId, id);
  }

  async list(
    userId: string,
    status: PlanStatus | undefined,
    cursor: string | undefined,
    limit: number,
  ) {
    const after = decodeKeys(cursor, 2) as [string, string] | null;
    const rows = await this.store.list(userId, status, limit + 1, after);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? encodeKeys([last.createdAt.toISOString(), last.id])
          : null,
    };
  }

  /**
   * Activa una propuesta confirmando qué plan activo vio la persona. Archiva el
   * anterior en la misma transacción. Un parcial exige confirmación explícita.
   */
  async activate(
    userId: string,
    id: string,
    expectedActiveId: string | null,
    confirmPartial: boolean,
  ) {
    const plan = await this.get(userId, id);
    if (plan.status !== 'PROPOSED')
      throw new RuleViolation(
        'PLAN_NOT_PROPOSED',
        'Sólo se puede activar una propuesta.',
      );
    assertActivatable({
      planned: plan.counts.planned - plan.counts.incompatible,
      unfilled: plan.counts.unfilled,
      incompatible: plan.counts.incompatible,
      confirmPartial,
    });
    const result = await this.store.activate(
      userId,
      id,
      plan.revision,
      expectedActiveId,
      this.clock(),
    );
    if (result === 'ACTIVE_CHANGED')
      throw new Conflict(
        'ACTIVE_PLAN_CHANGED',
        'Tu menú activo cambió en otra sesión. Revisalo antes de reemplazarlo.',
      );
    if (result === 'CONFLICT') throw revisionConflict();
    return this.get(userId, id);
  }

  /** Porciones, estado o receta elegida de un turno, revalidando compatibilidad. */
  async patchItem(
    userId: string,
    planId: string,
    itemId: string,
    expectedRevision: number,
    patch: ItemPatch,
  ) {
    const { plan, ctx } = await this.editable(userId, planId, expectedRevision);
    const item = plan.items.find((i) => i.id === itemId);
    if (!item) throw itemNotFound();
    const { content: next, needsCompatibility } = applyPatch(
      item,
      patch,
      plan.people,
    );
    if (patch.recipeVersionId !== undefined) {
      const accessible = await this.builder.reader.accessibleVersions(userId);
      if (!accessible.some((v) => v.versionId === patch.recipeVersionId))
        throw new RuleViolation(
          'RECIPE_NOT_AVAILABLE',
          'Esa receta no está disponible para vos.',
        );
    }
    if (needsCompatibility) await this.assertCompatible(userId, next, ctx);
    await this.commit(userId, planId, expectedRevision, [
      { itemId, ...content(next) },
    ]);
    return this.get(userId, planId);
  }

  /** Intercambia dos turnos del plan. Mover a un turno ocupado también es intercambiar. */
  async swap(
    userId: string,
    planId: string,
    expectedRevision: number,
    [aId, bId]: [string, string],
  ) {
    if (aId === bId)
      throw new RuleViolation(
        'INVALID_SWAP',
        'Elegí dos comidas distintas para intercambiar.',
      );
    const { plan } = await this.editable(userId, planId, expectedRevision);
    const a = plan.items.find((i) => i.id === aId);
    const b = plan.items.find((i) => i.id === bId);
    if (!a || !b) throw itemNotFound();
    const [nextA, nextB] = swapContents(a, b);
    await this.commit(userId, planId, expectedRevision, [
      { itemId: aId, ...content(nextA) },
      { itemId: bId, ...content(nextB) },
    ]);
    return this.get(userId, planId);
  }

  /** Detalle de una comida: cantidades escaladas a sus porciones y aporte (AC-007). */
  async item(userId: string, planId: string, itemId: string) {
    const plan = await this.store.get(userId, planId);
    if (!plan) throw planNotFound();
    const item = plan.items.find((i) => i.id === itemId);
    if (!item) throw itemNotFound();
    if (!item.versionId || item.servings === null)
      return { item, lines: [], nutrition: null };
    const [version] = await this.builder.reader.versionsById(userId, [
      item.versionId,
    ]);
    if (!version) throw itemNotFound();
    const servings = item.servings;
    const lines = version.lines.map((l) => ({
      ...l,
      quantity: scaleQuantity(l.quantity, servings, version.servings),
    }));
    const compositions = await this.builder.compositions(
      lines.map((l) => l.ingredientId),
    );
    return {
      item,
      lines,
      nutrition: nutritionOf(lines, compositions, servings),
    };
  }

  /** Hasta tres recetas distintas, accesibles y compatibles para un turno. */
  async alternatives(userId: string, planId: string, itemId: string) {
    const plan = await this.store.get(userId, planId);
    if (!plan) throw planNotFound();
    const target = plan.items.find((i) => i.id === itemId);
    if (!target) throw itemNotFound();
    const ctx = await loadContext(this.preferences, this.goals, userId);
    const candidates = (
      await this.builder.build(
        await this.builder.reader.accessibleVersions(userId),
      )
    ).filter((c) => exclusionReasons(c, ctx.restrictions).length === 0);
    const day = daysBetween(plan.startDate, target.date);
    const week = Math.floor(day / 7);
    const others = plan.items.filter(
      (i) => i.id !== itemId && i.status === 'PLANNED' && i.recipe,
    );
    const currentRecipe = target.recipe?.recipeId;
    const byVersion = new Map(candidates.map((c) => [c.versionId, c]));
    const lastUsed = new Map<string, number>();
    const weekGroups = new Map<number, Map<string, number>>([
      [week, new Map()],
    ]);
    const weekIngredients = new Map<number, Set<string>>([[week, new Set()]]);
    const blocked = new Set<string>();
    for (const o of others) {
      const d = daysBetween(plan.startDate, o.date);
      const recipeId = o.recipe?.recipeId as string;
      if (Math.abs(day - d) < ctx.prefs.minRepeatDays) blocked.add(recipeId);
      if (d < day && (lastUsed.get(recipeId) ?? -1) < d)
        lastUsed.set(recipeId, d);
      if (Math.floor(d / 7) === week) {
        const groups = weekGroups.get(week) as Map<string, number>;
        const group = o.recipe?.group as string;
        groups.set(group, (groups.get(group) ?? 0) + 1);
        const c = o.versionId ? byVersion.get(o.versionId) : undefined;
        for (const id of c?.ingredientIds ?? [])
          (weekIngredients.get(week) as Set<string>).add(id);
      }
    }
    const scored = candidates
      .filter((c) => c.recipeId !== currentRecipe && !blocked.has(c.recipeId))
      .map((c) => ({
        candidate: c,
        score: scoreCandidate(c, {
          day,
          week,
          slot: target.slot,
          weights: ctx.weights,
          targets: ctx.targets?.[target.slot] ?? null,
          frequencies: ctx.frequencies,
          favoriteIngredients: ctx.favoriteIngredients,
          lastUsed,
          weekGroups,
          weekIngredients,
        }),
      }))
      .sort(
        (a, b) =>
          b.score.total - a.score.total ||
          seededRank(plan.seed, a.candidate.versionId) -
            seededRank(plan.seed, b.candidate.versionId),
      );
    const seen = new Set<string>();
    const result: typeof scored = [];
    for (const s of scored) {
      if (seen.has(s.candidate.recipeId)) continue;
      seen.add(s.candidate.recipeId);
      result.push(s);
      if (result.length === MAX_ALTERNATIVES) break;
    }
    return result;
  }

  private async editable(
    userId: string,
    planId: string,
    expectedRevision: number,
  ) {
    const plan = await this.store.get(userId, planId);
    if (!plan) throw planNotFound();
    if (plan.status === 'ARCHIVED')
      throw new RuleViolation(
        'PLAN_NOT_EDITABLE',
        'Un menú archivado forma parte del historial y no se edita.',
      );
    if (plan.revision !== expectedRevision) throw revisionConflict();
    const ctx = await loadContext(this.preferences, this.goals, userId);
    return { plan, ctx };
  }

  private async commit(
    userId: string,
    planId: string,
    expectedRevision: number,
    changes: Parameters<PlanStore['updateItems']>[3],
  ) {
    const result = await this.store.updateItems(
      userId,
      planId,
      expectedRevision,
      changes,
    );
    if (result === 'CONFLICT') throw revisionConflict();
  }

  private async assertCompatible(
    userId: string,
    item: ItemContent,
    ctx: PlanningContext,
  ) {
    const [version] = await this.builder.reader.versionsById(userId, [
      item.versionId as string,
    ]);
    if (!version)
      throw new RuleViolation(
        'RECIPE_NOT_AVAILABLE',
        'Esa receta no está disponible para vos.',
      );
    const [candidate] = await this.builder.build([version]);
    const reasons = exclusionReasons(candidate as Candidate, ctx.restrictions);
    if (reasons.length)
      throw new RuleViolation(
        'INCOMPATIBLE_RECIPE',
        'Esa receta ' + reasons.map((r) => reasonText[r]).join(' y ') + '.',
      );
  }

  private async evaluate(
    userId: string,
    plan: RawPlan,
    ctx: PlanningContext,
  ): Promise<PlanView> {
    const ids = [
      ...new Set(plan.items.flatMap((i) => (i.versionId ? [i.versionId] : []))),
    ];
    const candidates = await this.builder.build(
      await this.builder.reader.versionsById(userId, ids),
    );
    const byVersion = new Map(candidates.map((c) => [c.versionId, c]));
    const items: PlanItemView[] = plan.items.map((item) => {
      const c = item.versionId ? byVersion.get(item.versionId) : undefined;
      const reasons = c
        ? exclusionReasons(c, ctx.restrictions)
        : item.versionId
          ? (['INCOMPLETE_RECIPE'] as ExclusionReason[])
          : [];
      return {
        ...item,
        compatible: item.versionId ? reasons.length === 0 : null,
        incompatibleReasons: reasons,
        perServing: c?.perServing ?? null,
      };
    });
    const evaluated: EvaluatedItem[] = items;
    return {
      ...plan,
      items,
      currentRestrictionsRevision: ctx.prefs.restrictionsRevision,
      counts: countItems(evaluated),
      dayTotals: dayTotals(evaluated),
      restrictionsOutdated:
        plan.restrictionsRevision !== ctx.prefs.restrictionsRevision,
    };
  }
}
