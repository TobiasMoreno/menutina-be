import { RuleViolation } from '../../shared/errors.js';
import { Rational } from '../../shared/rational.js';

export const UNITS = ['G', 'KG', 'ML', 'L', 'UNIT'] as const;
export const FOOD_STATES = ['RAW', 'COOKED'] as const;
/**
 * DENSITY: gramos por ml. UNIT_WEIGHT: gramos comestibles por unidad. Ambos en un estado.
 * EDIBLE_FRACTION: parte comestible del peso comprado, en crudo (0 < f ≤ 1).
 * YIELD: peso cocido / peso crudo.
 */
export const FACTOR_KINDS = [
  'DENSITY',
  'UNIT_WEIGHT',
  'EDIBLE_FRACTION',
  'YIELD',
] as const;
/** Aporte por 100 g de porción comestible: kcal y gramos de macronutrientes. */
export const NUTRIENTS = ['KCAL', 'PROTEIN', 'CARBS', 'FAT'] as const;
export type Unit = (typeof UNITS)[number];
export type FoodState = (typeof FOOD_STATES)[number];
export type FactorKind = (typeof FACTOR_KINDS)[number];
export type Nutrient = (typeof NUTRIENTS)[number];
export type MissingReason =
  | 'NO_VALUE'
  | 'NO_DENSITY'
  | 'NO_UNIT_WEIGHT'
  | 'NO_YIELD'
  | 'NO_EDIBLE_FRACTION';

export interface Factor {
  kind: FactorKind;
  fromState: FoodState;
  toState: FoodState;
  value: Rational;
  source: string;
}
export interface NutrientValue {
  nutrient: Nutrient;
  state: FoodState;
  per100g: Rational;
  source: string;
}
export interface Composition {
  factors: Factor[];
  nutrients: NutrientValue[];
}
export interface QuantityLine {
  quantity: Rational;
  unit: Unit;
  state: FoodState;
}
export type Grams = { grams: Rational } | { missing: MissingReason };

const THOUSAND = Rational.int(1000);
const HUNDRED = Rational.int(100);
const findFactor = (
  factors: Factor[],
  kind: FactorKind,
  from: FoodState,
  to: FoodState,
) =>
  factors.find(
    (f) => f.kind === kind && f.fromState === from && f.toState === to,
  );

/** Cantidad real de una línea para la comida: cantidad × porciones / porciones originales. */
export function scaleQuantity(
  quantity: Rational,
  mealServings: number,
  originalServings: number,
): Rational {
  if (
    !Number.isInteger(mealServings) ||
    !Number.isInteger(originalServings) ||
    mealServings < 1 ||
    originalServings < 1
  )
    throw new RuleViolation(
      'INVALID_SERVINGS',
      'Las porciones deben ser enteros positivos.',
    );
  return quantity
    .mul(Rational.int(mealServings))
    .div(Rational.int(originalServings));
}

/** Gramos comestibles en el estado de la línea. g↔kg y ml↔l son exactas. */
export function lineGrams(line: QuantityLine, factors: Factor[]): Grams {
  switch (line.unit) {
    case 'G':
      return { grams: line.quantity };
    case 'KG':
      return { grams: line.quantity.mul(THOUSAND) };
    case 'ML':
    case 'L': {
      const density = findFactor(factors, 'DENSITY', line.state, line.state);
      if (!density) return { missing: 'NO_DENSITY' };
      const ml =
        line.unit === 'L' ? line.quantity.mul(THOUSAND) : line.quantity;
      return { grams: ml.mul(density.value) };
    }
    case 'UNIT': {
      const unit = findFactor(factors, 'UNIT_WEIGHT', line.state, line.state);
      if (!unit) return { missing: 'NO_UNIT_WEIGHT' };
      return { grams: line.quantity.mul(unit.value) };
    }
  }
}

/** Convierte gramos entre crudo y cocido con un rendimiento documentado. */
export function convertState(
  grams: Rational,
  from: FoodState,
  to: FoodState,
  factors: Factor[],
): Grams {
  if (from === to) return { grams };
  const yieldFactor = findFactor(factors, 'YIELD', 'RAW', 'COOKED');
  if (!yieldFactor) return { missing: 'NO_YIELD' };
  return {
    grams:
      from === 'RAW'
        ? grams.mul(yieldFactor.value)
        : grams.div(yieldFactor.value),
  };
}

/** Cantidad a comprar = cantidad comestible cruda / fracción comestible. */
export function purchaseGrams(rawEdible: Rational, factors: Factor[]): Grams {
  const fraction = findFactor(factors, 'EDIBLE_FRACTION', 'RAW', 'RAW');
  if (!fraction) return { missing: 'NO_EDIBLE_FRACTION' };
  return { grams: rawEdible.div(fraction.value) };
}

export interface NutrientTotal {
  /** Decimal exacto como texto; null si falta algún dato. Nunca se asume cero. */
  total: string | null;
  perServing: string | null;
  missing: { ingredientId: string; reason: MissingReason }[];
}
export type Nutrition = Record<Nutrient, NutrientTotal>;

/**
 * Aporte = gramos comestibles en el estado de la ficha × valor / 100, sumado por nutriente.
 * Un dato o factor ausente deja el nutriente incompleto con su motivo.
 */
export function nutritionOf(
  lines: (QuantityLine & { ingredientId: string })[],
  data: ReadonlyMap<string, Composition>,
  servings: number,
): Nutrition {
  const result = {} as Nutrition;
  for (const nutrient of NUTRIENTS) {
    let total = Rational.int(0);
    const missing = new Map<string, MissingReason>();
    for (const line of lines) {
      const composition = data.get(line.ingredientId);
      const fail = (reason: MissingReason) =>
        missing.set(line.ingredientId + ':' + reason, reason);
      if (!composition) {
        fail('NO_VALUE');
        continue;
      }
      const grams = lineGrams(line, composition.factors);
      if ('missing' in grams) {
        fail(grams.missing);
        continue;
      }
      const candidates = composition.nutrients.filter(
        (n) => n.nutrient === nutrient,
      );
      const record =
        candidates.find((n) => n.state === line.state) ?? candidates[0];
      if (!record) {
        fail('NO_VALUE');
        continue;
      }
      const inState = convertState(
        grams.grams,
        line.state,
        record.state,
        composition.factors,
      );
      if ('missing' in inState) {
        fail(inState.missing);
        continue;
      }
      total = total.add(inState.grams.mul(record.per100g).div(HUNDRED));
    }
    const list = [...missing]
      .map(([key, reason]) => ({
        ingredientId: key.slice(0, key.lastIndexOf(':')),
        reason,
      }))
      .sort(
        (a, b) =>
          a.ingredientId.localeCompare(b.ingredientId) ||
          a.reason.localeCompare(b.reason),
      );
    result[nutrient] = list.length
      ? { total: null, perServing: null, missing: list }
      : {
          total: total.toDecimal(),
          perServing: total.div(Rational.int(servings)).toDecimal(),
          missing: [],
        };
  }
  return result;
}

export interface CompositionInput {
  nutrients: {
    nutrient: Nutrient;
    state: FoodState;
    per100g: string;
    source: string;
  }[];
  factors: {
    kind: FactorKind;
    fromState: FoodState;
    toState: FoodState;
    value: string;
    source: string;
  }[];
}
export const MAX_COMPOSITION_ROWS = 20;

const fail = (code: string, message: string): never => {
  throw new RuleViolation(code, message);
};
const sourceOf = (text: string) => {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length >= 2 && trimmed.length <= 160
    ? trimmed
    : fail(
        'INVALID_SOURCE',
        'Cada valor y factor necesita una fuente identificable (2 a 160 caracteres).',
      );
};

/** Valida la ficha: valores con fuente, factores positivos y estados coherentes. */
export function validateComposition(input: CompositionInput): Composition {
  if (
    input.nutrients.length > MAX_COMPOSITION_ROWS ||
    input.factors.length > MAX_COMPOSITION_ROWS
  )
    fail('INVALID_COMPOSITION', 'Hasta 20 valores y 20 factores.');
  const nutrientKeys = new Set<string>();
  const nutrients = input.nutrients.map((n) => {
    if (!Rational.isDecimal(n.per100g, 4, 6))
      fail(
        'INVALID_NUTRIENT',
        'Cada valor por 100 g es un decimal no negativo con hasta 4 decimales.',
      );
    const key = n.nutrient + ':' + n.state;
    if (nutrientKeys.has(key))
      fail(
        'DUPLICATED_NUTRIENT',
        'Cada nutriente admite un solo valor por estado.',
      );
    nutrientKeys.add(key);
    return {
      nutrient: n.nutrient,
      state: n.state,
      per100g: Rational.parse(n.per100g),
      source: sourceOf(n.source),
    };
  });
  const factorKeys = new Set<string>();
  const factors = input.factors.map((f) => {
    const invalid = () =>
      fail(
        'INVALID_FACTOR',
        'Los factores son positivos, con estados coherentes: rendimiento de crudo a cocido y fracción comestible en crudo hasta 1.',
      );
    if (!Rational.isDecimal(f.value, 6, 10)) invalid();
    const value = Rational.parse(f.value);
    if (!value.isPositive()) invalid();
    if (f.kind === 'YIELD' && (f.fromState !== 'RAW' || f.toState !== 'COOKED'))
      invalid();
    if (f.kind !== 'YIELD' && f.fromState !== f.toState) invalid();
    if (
      f.kind === 'EDIBLE_FRACTION' &&
      (f.fromState !== 'RAW' || value.compare(Rational.int(1)) > 0)
    )
      invalid();
    const key = f.kind + ':' + f.fromState + ':' + f.toState;
    if (factorKeys.has(key))
      fail('DUPLICATED_FACTOR', 'Cada factor admite un solo valor por estado.');
    factorKeys.add(key);
    return {
      kind: f.kind,
      fromState: f.fromState,
      toState: f.toState,
      value,
      source: sourceOf(f.source),
    };
  });
  return { nutrients, factors };
}
