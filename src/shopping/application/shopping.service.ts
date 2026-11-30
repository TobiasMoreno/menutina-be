import { Conflict, RuleViolation } from '../../shared/errors.js';
import { Rational } from '../../shared/rational.js';
import {
  scaleQuantity,
  type Composition,
  type FoodState,
} from '../../ingredients/domain/composition.js';
import type {
  PlansService,
  PlanView,
} from '../../planning/application/plans.service.js';
import type { CandidateReader } from '../../planning/application/ports.js';
import { addDays, daysBetween } from '../../planning/domain/dates.js';
import { isCounted } from '../../planning/domain/editing.js';
import {
  aggregate,
  distribute,
  keyOf,
  project,
  withPreviousPurchases,
  type IngredientInfo,
  type ShoppingRow,
  type ShoppingView,
  type UnitKind,
  type UsageLine,
} from '../domain/projection.js';
import type { RenderableList } from '../domain/render.js';

export interface PurchaseEntry {
  week: number;
  month: string;
  ingredientId: string;
  unit: UnitKind;
  state: FoodState;
  purchased: Rational;
}
export interface PurchaseStore {
  purchases(planId: string): Promise<Map<string, Rational>>;
  /** Fija cantidades compradas en una transacción si el plan sigue activo. */
  setPurchases(
    userId: string,
    planId: string,
    planRevision: number,
    restrictionsRevision: number,
    prepare: (purchases: Map<string, Rational>) => PurchaseEntry[],
  ): Promise<'OK' | 'NOT_ACTIVE' | 'CONFLICT'>;
  categoryLabels(): Promise<Map<string, string>>;
}
/** Lo que Compras necesita del catálogo de alimentos. */
export interface ShoppingCatalog {
  byIds(ids: string[]): Promise<
    {
      id: string;
      name: string;
      shoppingCategory: string;
      perishability: string;
    }[]
  >;
  compositions(ids: string[]): Promise<Map<string, Composition>>;
}
export interface ShoppingQuery {
  period: ShoppingView['period'];
  week?: number;
  month?: string;
  category?: string;
  show: 'pending' | 'all';
}
export interface ShoppingList {
  plan: PlanView;
  view: ShoppingView;
  weeks: { index: number; from: string; to: string }[];
  months: string[];
  categories: { code: string; label: string }[];
  show: 'pending' | 'all';
  rows: ShoppingRow[];
  title: string;
  subtitle: string;
}

const MONTH_DAY = new Intl.DateTimeFormat('es-AR', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const civil = (date: string) => MONTH_DAY.format(new Date(date + 'T00:00:00Z'));

/** Lista de compras proyectada desde las comidas que computan del plan (F7). */
export class ShoppingService {
  constructor(
    private readonly plans: PlansService,
    private readonly reader: CandidateReader,
    private readonly catalog: ShoppingCatalog,
    private readonly store: PurchaseStore,
  ) {}

  async list(userId: string, planId: string, query: ShoppingQuery) {
    const plan = await this.plans.get(userId, planId);
    const weeks = weeksOf(plan);
    const months = [
      ...new Set(weeks.flatMap((w) => [w.from.slice(0, 7), w.to.slice(0, 7)])),
    ];
    const view = this.view(query, weeks.length, months);
    const bought = await this.store.purchases(planId);
    const { requirements, info } = await this.requirements(
      userId,
      plan,
      bought,
    );
    const rows = project(requirements, bought, info, view);
    const range = view.period === 'week' ? weeks[view.week] : null;
    const list: ShoppingList = {
      plan,
      view,
      weeks,
      months,
      categories: Array.from(
        new Map(rows.map((r) => [r.category, r.categoryLabel])),
        ([code, label]) => ({ code, label }),
      ),
      show: query.show,
      rows: query.category
        ? rows.filter((row) => row.category === query.category)
        : rows,
      title: 'Lista de compras',
      subtitle:
        view.period === 'month'
          ? new Intl.DateTimeFormat('es-AR', {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            }).format(new Date(view.month + '-01T00:00:00Z'))
          : range
            ? `Semana ${range.index + 1}: del ${civil(range.from)} al ${civil(range.to)}`
            : `Menú completo: del ${civil(plan.startDate)} al ${civil(addDays(plan.startDate, plan.days - 1))}`,
    };
    return list;
  }

  renderable(list: ShoppingList): RenderableList {
    return {
      title: list.title,
      subtitle: list.subtitle,
      rows: list.rows,
      show: list.show,
      period: list.view.period,
    };
  }

  /**
   * Fija lo comprado. Con semana, en esa semana; sin semana, la cantidad consolidada se
   * reparte en orden cronológico entre las semanas que la requieren.
   */
  async setPurchased(
    userId: string,
    planId: string,
    entries: {
      ingredientId: string;
      unit: UnitKind;
      state: FoodState;
      week: number | null;
      month?: string;
      purchased: string;
      expectedPurchased?: string;
    }[],
    expectedRevision?: number,
  ) {
    const plan = await this.plans.get(userId, planId);
    if (plan.status !== 'ACTIVE')
      throw new RuleViolation(
        'PLAN_NOT_ACTIVE',
        'Sólo se registran compras del menú activo.',
      );
    const weeks = weeksOf(plan).length;
    const changed = () =>
      new Conflict(
        'SHOPPING_LIST_CHANGED',
        'La lista cambió. Revisá las cantidades y volvé a guardar.',
      );
    if (expectedRevision !== undefined && expectedRevision !== plan.revision)
      throw changed();
    const { requirements } = await this.requirements(userId, plan);
    const result = await this.store.setPurchases(
      userId,
      planId,
      plan.revision,
      plan.currentRestrictionsRevision,
      (bought) => {
        const base = withPreviousPurchases(requirements, bought);
        const writes = new Map<string, PurchaseEntry>();
        for (const e of entries) {
          if (e.week !== null && e.week >= weeks)
            throw new RuleViolation(
              'INVALID_WEEK',
              'La semana no es parte del menú.',
            );
          const required = base.filter(
            (r) =>
              r.ingredientId === e.ingredientId &&
              r.unit === e.unit &&
              r.state === e.state &&
              (e.week === null || e.week === r.week) &&
              (e.month === undefined || e.month === r.month),
          );
          const purchased = Rational.parse(e.purchased);
          if (!required.length && purchased.isPositive())
            throw new RuleViolation(
              'NOT_REQUIRED',
              'Ese alimento no está en la lista del menú.',
            );
          const total = required.reduce(
            (sum, r) => sum.add(bought.get(keyOf(r)) ?? Rational.int(0)),
            Rational.int(0),
          );
          if (
            e.expectedPurchased !== undefined &&
            !total.equals(Rational.parse(e.expectedPurchased))
          )
            throw changed();
          for (const [r, amount] of distribute(purchased, required)) {
            const key = keyOf(r);
            if (writes.has(key))
              throw new RuleViolation(
                'OVERLAPPING_PURCHASES',
                'La misma compra aparece dos veces.',
              );
            writes.set(key, { ...r, purchased: amount });
          }
        }
        return [...writes.values()];
      },
    );
    if (result === 'CONFLICT') throw changed();
    if (result === 'NOT_ACTIVE')
      throw new RuleViolation(
        'PLAN_NOT_ACTIVE',
        'Sólo se registran compras del menú activo.',
      );
  }

  private view(
    query: ShoppingQuery,
    weeks: number,
    months: string[],
  ): ShoppingView {
    if (query.period === 'plan') return { period: 'plan' };
    if (query.period === 'month') {
      const month = query.month ?? months[0];
      if (!month || !months.includes(month))
        throw new RuleViolation(
          'INVALID_MONTH',
          'El mes no es parte del menú.',
        );
      return { period: 'month', month };
    }
    const week = query.week ?? 0;
    if (!Number.isInteger(week) || week < 0 || week >= weeks)
      throw new RuleViolation(
        'INVALID_WEEK',
        'La semana no es parte del menú.',
      );
    return { period: 'week', week };
  }

  /** Requerido por semana desde las comidas PLANNED y compatibles, escaladas a sus porciones. */
  private async requirements(
    userId: string,
    plan: PlanView,
    purchased = new Map<string, Rational>(),
  ) {
    const counted = plan.items.filter(
      (i) => isCounted(i) && i.versionId !== null && i.servings !== null,
    );
    const versions = new Map(
      (
        await this.reader.versionsById(userId, [
          ...new Set(counted.map((i) => i.versionId as string)),
        ])
      ).map((v) => [v.versionId, v]),
    );
    const lines: UsageLine[] = [];
    for (const item of counted) {
      const version = versions.get(item.versionId as string);
      if (!version) continue;
      const week = Math.floor(daysBetween(plan.startDate, item.date) / 7);
      for (const l of version.lines)
        lines.push({
          week,
          month: item.date.slice(0, 7),
          ingredientId: l.ingredientId,
          quantity: scaleQuantity(
            l.quantity,
            item.servings as number,
            version.servings,
          ),
          unit: l.unit,
          state: l.state,
        });
    }
    const ids = [
      ...new Set([
        ...lines.map((l) => l.ingredientId),
        ...[...purchased.keys()].map((k) => k.split('|')[1] as string),
      ]),
    ];
    const [records, compositions, labels] = await Promise.all([
      this.catalog.byIds(ids),
      this.catalog.compositions(ids),
      this.store.categoryLabels(),
    ]);
    const info = new Map<string, IngredientInfo>(
      records.map((r) => {
        const factors = compositions.get(r.id)?.factors ?? [];
        const factor = (kind: string, from: FoodState, to: FoodState) =>
          factors.find(
            (f) => f.kind === kind && f.fromState === from && f.toState === to,
          )?.value ?? null;
        return [
          r.id,
          {
            name: r.name,
            category: r.shoppingCategory,
            categoryLabel: labels.get(r.shoppingCategory) ?? r.shoppingCategory,
            perishable: r.perishability === 'PERISHABLE',
            factors,
            edibleFraction: factor('EDIBLE_FRACTION', 'RAW', 'RAW'),
            yield: factor('YIELD', 'RAW', 'COOKED'),
          },
        ];
      }),
    );
    return { requirements: aggregate(lines, info), info };
  }
}

/** Semanas del plan: bloques de 7 días desde el inicio. */
function weeksOf(plan: PlanView) {
  return Array.from({ length: Math.ceil(plan.days / 7) }, (_, index) => ({
    index,
    from: addDays(plan.startDate, index * 7),
    to: addDays(plan.startDate, Math.min(plan.days, index * 7 + 7) - 1),
  }));
}
