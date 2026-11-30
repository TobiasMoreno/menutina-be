import { Rational } from '../../shared/rational.js';
import {
  lineGrams,
  type Factor,
  type FoodState,
  type Unit,
} from '../../ingredients/domain/composition.js';

/** Tipo de unidad de compra: masa en g, volumen en ml o unidades. */
export type UnitKind = 'G' | 'ML' | 'UNIT';
export const UNIT_KINDS: readonly UnitKind[] = ['G', 'ML', 'UNIT'];

/** Línea de una comida que computa, ya escalada a sus porciones, con su semana del plan. */
export interface UsageLine {
  week: number;
  month: string;
  ingredientId: string;
  quantity: Rational;
  unit: Unit;
  state: FoodState;
}
export interface IngredientInfo {
  name: string;
  category: string;
  categoryLabel: string;
  perishable: boolean;
  /** Parte comestible del peso comprado, en crudo; null si no hay factor documentado. */
  edibleFraction: Rational | null;
  /** Peso cocido / peso crudo; null si no hay factor documentado. */
  yield: Rational | null;
  factors: Factor[];
}
export interface Requirement {
  week: number;
  month: string;
  ingredientId: string;
  unit: UnitKind;
  state: FoodState;
  required: Rational;
  /** Masa cruda sin fracción comestible: es la porción comestible, sin desperdicio. */
  ediblePortionOnly: boolean;
}

const THOUSAND = Rational.int(1000);
export const keyOf = (r: {
  week: number;
  month: string;
  ingredientId: string;
  unit: UnitKind;
  state: FoodState;
}) => [r.week, r.ingredientId, r.unit, r.state, r.month].join('|');

/** g↔kg y ml↔l son exactas; las unidades se compran tal cual. */
function toBase(quantity: Rational, unit: Unit): [UnitKind, Rational] {
  switch (unit) {
    case 'G':
      return ['G', quantity];
    case 'KG':
      return ['G', quantity.mul(THOUSAND)];
    case 'ML':
      return ['ML', quantity];
    case 'L':
      return ['ML', quantity.mul(THOUSAND)];
    case 'UNIT':
      return ['UNIT', quantity];
  }
}

/**
 * Requerido por semana, alimento, tipo de unidad y estado. Lo cocido en masa pasa a crudo
 * con rendimiento documentado; la masa cruda se lleva a cantidad de compra con la fracción
 * comestible. Sin factor, la línea queda separada o rotulada: nunca se suman cosas distintas.
 */
export function aggregate(
  lines: UsageLine[],
  info: ReadonlyMap<string, IngredientInfo>,
): Requirement[] {
  const totals = new Map<string, Requirement>();
  for (const line of lines) {
    const ingredient = info.get(line.ingredientId);
    const grams = lineGrams(line, ingredient?.factors ?? []);
    const [unit, base] =
      'grams' in grams
        ? ['G' as const, grams.grams]
        : toBase(line.quantity, line.unit);
    let amount = base;
    let state = line.state;
    if (state === 'COOKED' && unit === 'G' && ingredient?.yield) {
      amount = amount.div(ingredient.yield);
      state = 'RAW';
    }
    const fraction =
      unit === 'G' && state === 'RAW'
        ? (ingredient?.edibleFraction ?? null)
        : null;
    if (fraction) amount = amount.div(fraction);
    const entry: Requirement = {
      week: line.week,
      month: line.month,
      ingredientId: line.ingredientId,
      unit,
      state,
      required: amount,
      ediblePortionOnly: unit === 'G' && state === 'RAW' && !fraction,
    };
    const key = keyOf(entry);
    const previous = totals.get(key);
    totals.set(
      key,
      previous
        ? { ...previous, required: previous.required.add(amount) }
        : entry,
    );
  }
  return [...totals.values()]
    .map((r) => ({
      ...r,
      // La compra y el requerido comparten la precisión de la base al comparar el saldo.
      required: r.required.rounded(6),
    }))
    .sort(
      (a, b) =>
        a.week - b.week ||
        a.ingredientId.localeCompare(b.ingredientId) ||
        UNIT_KINDS.indexOf(a.unit) - UNIT_KINDS.indexOf(b.unit) ||
        a.state.localeCompare(b.state),
    );
}

export type ShoppingView =
  | { period: 'week'; week: number }
  | { period: 'month'; month: string }
  | { period: 'plan' };
export interface ShoppingRow {
  ingredientId: string;
  name: string;
  category: string;
  categoryLabel: string;
  perishable: boolean;
  unit: UnitKind;
  state: FoodState;
  /** Semana del plan; null si la fila consolida varias semanas. */
  week: number | null;
  weeks: number[];
  required: Rational;
  purchased: Rational;
  pending: Rational;
  ediblePortionOnly: boolean;
}

const ZERO = Rational.int(0);
const max0 = (x: Rational) => (x.compare(ZERO) > 0 ? x : ZERO);

/**
 * Conserva las compras previas de un tramo si sus comidas se quitan o pasan a ser incompatibles.
 */
export function withPreviousPurchases(
  requirements: Requirement[],
  purchased: ReadonlyMap<string, Rational>,
) {
  const base = new Map<string, Requirement>();
  for (const r of requirements) base.set(keyOf(r), r);
  for (const [key, amount] of purchased) {
    if (base.has(key) || !amount.isPositive()) continue;
    const [week, ingredientId, unit, state, month] = key.split('|');
    base.set(key, {
      week: Number(week),
      month: month as string,
      ingredientId: ingredientId as string,
      unit: unit as UnitKind,
      state: state as FoodState,
      required: ZERO,
      ediblePortionOnly: false,
    });
  }
  return [...base.values()];
}

/** Suma los saldos de cada tramo de semana y mes; los perecederos conservan su semana. */
export function project(
  requirements: Requirement[],
  purchased: ReadonlyMap<string, Rational>,
  info: ReadonlyMap<string, IngredientInfo>,
  view: ShoppingView,
): ShoppingRow[] {
  const groups = new Map<string, Requirement[]>();
  for (const r of withPreviousPurchases(requirements, purchased)) {
    if (view.period === 'week' && r.week !== view.week) continue;
    if (view.period === 'month' && r.month !== view.month) continue;
    const perishable = info.get(r.ingredientId)?.perishable ?? true;
    const group =
      view.period !== 'week' && !perishable
        ? [r.ingredientId, r.unit, r.state].join('|')
        : [r.week, r.ingredientId, r.unit, r.state].join('|');
    groups.set(group, [...(groups.get(group) ?? []), r]);
  }
  const rows: ShoppingRow[] = [];
  for (const entries of groups.values()) {
    const first = entries[0] as Requirement;
    const ingredient = info.get(first.ingredientId);
    let required = ZERO;
    let bought = ZERO;
    let pending = ZERO;
    for (const e of entries) {
      const p = purchased.get(keyOf(e)) ?? ZERO;
      required = required.add(e.required);
      bought = bought.add(p);
      pending = pending.add(max0(e.required.sub(p)));
    }
    const weeks = [...new Set(entries.map((e) => e.week))].sort(
      (a, b) => a - b,
    );
    rows.push({
      ingredientId: first.ingredientId,
      name: ingredient?.name ?? first.ingredientId,
      category: ingredient?.category ?? 'otros',
      categoryLabel: ingredient?.categoryLabel ?? 'Otros',
      perishable: ingredient?.perishable ?? true,
      unit: first.unit,
      state: first.state,
      week: weeks.length === 1 ? first.week : null,
      weeks,
      required,
      purchased: bought,
      pending,
      ediblePortionOnly: entries.some((e) => e.ediblePortionOnly),
    });
  }
  return rows.sort(
    (a, b) =>
      a.categoryLabel.localeCompare(b.categoryLabel, 'es') ||
      a.name.localeCompare(b.name, 'es') ||
      UNIT_KINDS.indexOf(a.unit) - UNIT_KINDS.indexOf(b.unit) ||
      a.state.localeCompare(b.state) ||
      (a.week ?? -1) - (b.week ?? -1),
  );
}

/**
 * Reparte una cantidad comprada consolidada entre semanas en orden cronológico: cada
 * semana recibe hasta su requerido y la última, el excedente.
 */
export function distribute<
  T extends { week: number; month: string; required: Rational },
>(total: Rational, weeks: T[]): [T, Rational][] {
  const ordered = [...weeks].sort(
    (a, b) => a.week - b.week || a.month.localeCompare(b.month),
  );
  let remaining = total;
  return ordered.map((w, i) => {
    const take =
      i === ordered.length - 1
        ? remaining
        : remaining.compare(w.required) > 0
          ? w.required
          : remaining;
    remaining = remaining.sub(take);
    return [w, take];
  });
}
