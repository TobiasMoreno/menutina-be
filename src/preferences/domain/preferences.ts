import { RuleViolation } from '../../shared/errors.js';

export const DIETS = [
  'OMNIVORE',
  'PESCATARIAN',
  'VEGETARIAN',
  'VEGAN',
] as const;
export const INGREDIENT_KINDS = ['FAVORITE', 'ACCEPTED', 'REJECTED'] as const;
export const RESTRICTION_KINDS = ['ALLERGY', 'INTOLERANCE'] as const;
export const PRESETS = [
  'BALANCED',
  'FITNESS',
  'VARIETY',
  'EFFICIENT_SHOPPING',
  'CUSTOM',
] as const;
export type Diet = (typeof DIETS)[number];
export type IngredientKind = (typeof INGREDIENT_KINDS)[number];
export type RestrictionKind = (typeof RESTRICTION_KINDS)[number];
export type Preset = (typeof PRESETS)[number];
export interface Weights {
  taste: number;
  nutrition: number;
  shopping: number;
}
/** Pesos gustos/variedad, nutrición y compras de BUSINESS_RULES.md. */
export const PRESET_WEIGHTS: Record<Exclude<Preset, 'CUSTOM'>, Weights> = {
  BALANCED: { taste: 1, nutrition: 1, shopping: 1 },
  FITNESS: { taste: 1, nutrition: 3, shopping: 1 },
  VARIETY: { taste: 3, nutrition: 1, shopping: 1 },
  EFFICIENT_SHOPPING: { taste: 1, nutrition: 1, shopping: 3 },
};
export const LIMITS = {
  people: [1, 12],
  minRepeatDays: [0, 30],
  weight: [0, 10],
  perWeek: [0, 14],
  /** Turnos semanales de almuerzo y cena. */
  slotsPerWeek: 14,
} as const;

export interface PreferencesInput {
  people: number;
  diet: Diet;
  minRepeatDays: number;
  preset: Preset;
  weights?: Weights;
  ingredients: { ingredientId: string; kind: IngredientKind }[];
  restrictions: { allergen: string; kind: RestrictionKind }[];
  groupFrequencies: { group: string; perWeek: number }[];
}
export type Preferences = Omit<PreferencesInput, 'weights'> & {
  weights: Weights;
};
/** Restricciones obligatorias: nunca se flexibilizan automáticamente. */
export interface Restrictions {
  diet: Diet;
  rejected: string[];
  restrictions: { allergen: string; kind: RestrictionKind }[];
}

const violation = (code: string, message: string) =>
  new RuleViolation(code, message);
function inRange(value: number, [min, max]: readonly [number, number]) {
  return Number.isInteger(value) && value >= min && value <= max;
}
function assertUnique(values: string[], code: string, message: string) {
  if (new Set(values).size !== values.length) throw violation(code, message);
}
/** Tres decimales como máximo para que la persistencia NUMERIC(6,3) sea exacta. */
function validWeight(value: number) {
  return (
    Number.isFinite(value) &&
    value >= LIMITS.weight[0] &&
    value <= LIMITS.weight[1] &&
    Math.abs(Math.round(value * 1000) - value * 1000) < 1e-9
  );
}

/** Valida y completa pesos. No consulta catálogos: eso es responsabilidad de la aplicación. */
export function normalizePreferences(input: PreferencesInput): Preferences {
  if (!inRange(input.people, LIMITS.people))
    throw violation('INVALID_PEOPLE', 'Indicá entre 1 y 12 personas.');
  if (!inRange(input.minRepeatDays, LIMITS.minRepeatDays))
    throw violation(
      'INVALID_REPEAT',
      'La repetición mínima debe estar entre 0 y 30 días.',
    );
  assertUnique(
    input.ingredients.map((i) => i.ingredientId),
    'CONTRADICTORY_INGREDIENTS',
    'Cada ingrediente puede tener una sola preferencia.',
  );
  assertUnique(
    input.restrictions.map((r) => r.allergen),
    'DUPLICATED_RESTRICTION',
    'Cada alérgeno puede declararse una sola vez.',
  );
  assertUnique(
    input.groupFrequencies.map((g) => g.group),
    'DUPLICATED_FREQUENCY',
    'Cada grupo puede tener una sola frecuencia.',
  );
  let total = 0;
  for (const { perWeek } of input.groupFrequencies) {
    if (!inRange(perWeek, LIMITS.perWeek))
      throw violation(
        'INVALID_FREQUENCY',
        'La frecuencia semanal debe estar entre 0 y 14.',
      );
    total += perWeek;
  }
  if (total > LIMITS.slotsPerWeek)
    throw violation(
      'FREQUENCIES_EXCEED_WEEK',
      'Las frecuencias suman más que los 14 almuerzos y cenas de una semana.',
    );
  let weights: Weights;
  if (input.preset === 'CUSTOM') {
    const w = input.weights;
    if (
      !w ||
      ![w.taste, w.nutrition, w.shopping].every(validWeight) ||
      w.taste + w.nutrition + w.shopping <= 0
    )
      throw violation(
        'INVALID_WEIGHTS',
        'Los pesos personalizados van de 0 a 10 y al menos uno debe ser mayor que 0.',
      );
    weights = { ...w };
  } else {
    if (input.weights)
      throw violation(
        'WEIGHTS_WITH_PRESET',
        'Los pesos sólo se indican con la prioridad personalizada.',
      );
    weights = { ...PRESET_WEIGHTS[input.preset] };
  }
  return {
    people: input.people,
    diet: input.diet,
    minRepeatDays: input.minRepeatDays,
    preset: input.preset,
    weights,
    ingredients: [...input.ingredients].sort((a, b) =>
      a.ingredientId.localeCompare(b.ingredientId),
    ),
    restrictions: [...input.restrictions].sort((a, b) =>
      a.allergen.localeCompare(b.allergen),
    ),
    groupFrequencies: [...input.groupFrequencies].sort((a, b) =>
      a.group.localeCompare(b.group),
    ),
  };
}

/** Ponderaciones normalizadas que suman 1. Sin objetivo nutricional se omite ese componente. */
export function normalizedWeights(w: Weights, hasNutritionGoal: boolean) {
  const nutrition = hasNutritionGoal ? w.nutrition : 0;
  const sum = w.taste + nutrition + w.shopping;
  if (sum <= 0) return { taste: 0.5, nutrition: 0, shopping: 0.5 };
  return {
    taste: w.taste / sum,
    nutrition: nutrition / sum,
    shopping: w.shopping / sum,
  };
}

export function restrictionsOf(p: Preferences): Restrictions {
  return {
    diet: p.diet,
    rejected: p.ingredients
      .filter((i) => i.kind === 'REJECTED')
      .map((i) => i.ingredientId)
      .sort(),
    restrictions: [...p.restrictions].sort((a, b) =>
      a.allergen.localeCompare(b.allergen),
    ),
  };
}
/** Un cambio en alimentación, rechazados o alergias exige revalidar planes (F6.4). */
export function restrictionsChanged(
  before: Restrictions | null,
  after: Restrictions,
): boolean {
  if (!before) return true;
  const key = (r: Restrictions) =>
    JSON.stringify([
      r.diet,
      [...r.rejected].sort(),
      [...r.restrictions].map((x) => x.allergen + ':' + x.kind).sort(),
    ]);
  return key(before) !== key(after);
}
