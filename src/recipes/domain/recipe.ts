import { RuleViolation } from '../../shared/errors.js';
import { Rational } from '../../shared/rational.js';
import { searchKey } from '../../ingredients/domain/ingredient.js';
import type { FoodState, Unit } from '../../ingredients/domain/composition.js';

export const RECIPE_LIMITS = {
  title: [3, 120],
  description: [0, 1000],
  steps: [1, 30],
  step: [3, 1000],
  servings: [1, 24],
  tags: 10,
  tag: [2, 32],
  lines: [1, 40],
  note: 120,
} as const;

export interface RecipeLineInput {
  ingredientId: string;
  /** Decimal positivo como texto, hasta 6 decimales (NUMERIC(16,6)). */
  quantity: string;
  unit: Unit;
  state: FoodState;
  note: string | null;
}
export interface RecipeInput {
  title: string;
  description: string;
  steps: string[];
  servings: number;
  group: string;
  tags: string[];
  lines: RecipeLineInput[];
}
export interface RecipeLine {
  ingredientId: string;
  quantity: Rational;
  unit: Unit;
  state: FoodState;
  note: string | null;
}
/** Contenido inmutable de una versión. */
export interface RecipeContent {
  title: string;
  searchKey: string;
  description: string;
  steps: string[];
  servings: number;
  group: string;
  tags: string[];
  lines: RecipeLine[];
}

const fail = (code: string, message: string): never => {
  throw new RuleViolation(code, message);
};
const clean = (text: string) => text.trim().replace(/\s+/g, ' ');
const within = (
  value: { length: number },
  [min, max]: readonly [number, number],
) => value.length >= min && value.length <= max;

export function validateRecipe(input: RecipeInput): RecipeContent {
  const title = clean(input.title);
  if (!within(title, RECIPE_LIMITS.title))
    fail('INVALID_TITLE', 'El título debe tener entre 3 y 120 caracteres.');
  const description = input.description.trim();
  if (!within(description, RECIPE_LIMITS.description))
    fail('INVALID_DESCRIPTION', 'La descripción admite hasta 1000 caracteres.');
  const [minServings, maxServings] = RECIPE_LIMITS.servings;
  if (
    !Number.isInteger(input.servings) ||
    input.servings < minServings ||
    input.servings > maxServings
  )
    fail('INVALID_SERVINGS', 'Las porciones originales van de 1 a 24.');
  const steps = input.steps.map((s) => s.trim());
  if (
    !within(steps, RECIPE_LIMITS.steps) ||
    steps.some((s) => !within(s, RECIPE_LIMITS.step))
  )
    fail(
      'INVALID_STEPS',
      'Indicá de 1 a 30 pasos de 3 a 1000 caracteres cada uno.',
    );
  const tags = input.tags.map(clean);
  const tagKeys = new Set(tags.map(searchKey));
  if (
    tags.length > RECIPE_LIMITS.tags ||
    tagKeys.size !== tags.length ||
    tags.some((t) => !within(t, RECIPE_LIMITS.tag))
  )
    fail('INVALID_TAGS', 'Hasta 10 etiquetas distintas de 2 a 32 caracteres.');
  if (!within(input.lines, RECIPE_LIMITS.lines))
    fail('INVALID_LINES', 'Una receta lleva de 1 a 40 ingredientes.');
  const lines = input.lines.map((line) => {
    if (!Rational.isDecimal(line.quantity, 6, 10))
      fail(
        'INVALID_QUANTITY',
        'Cada cantidad es un número positivo con hasta 6 decimales.',
      );
    const quantity = Rational.parse(line.quantity);
    if (!quantity.isPositive())
      fail(
        'INVALID_QUANTITY',
        'Cada cantidad es un número positivo con hasta 6 decimales.',
      );
    const note = line.note === null ? null : clean(line.note) || null;
    if (note && note.length > RECIPE_LIMITS.note)
      fail('INVALID_NOTE', 'Cada aclaración admite hasta 120 caracteres.');
    return {
      ingredientId: line.ingredientId,
      quantity,
      unit: line.unit,
      state: line.state,
      note,
    };
  });
  return {
    title,
    searchKey: searchKey(title),
    description,
    steps,
    servings: input.servings,
    group: input.group,
    tags: tags.sort((a, b) => searchKey(a).localeCompare(searchKey(b))),
    lines,
  };
}
