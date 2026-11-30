import { RuleViolation } from '../../shared/errors.js';
import type { Diet } from '../../preferences/domain/preferences.js';

/** Presentación comestible. Conserva, grano, harina y fresco son alimentos distintos. */
export const INGREDIENT_FORMS = [
  'FRESH',
  'FROZEN',
  'CANNED',
  'DRY',
  'FLOUR',
  'PROCESSED',
] as const;
/** Orientativa: decide si la compra se separa por semana. No garantiza conservación. */
export const PERISHABILITY = ['PERISHABLE', 'SHELF_STABLE'] as const;
export type IngredientForm = (typeof INGREDIENT_FORMS)[number];
export type Perishability = (typeof PERISHABILITY)[number];

export const INGREDIENT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_ALIASES = 20;
export const MAX_COMPONENTS = 30;

export interface IngredientInput {
  id: string;
  name: string;
  form: IngredientForm;
  shoppingCategory: string;
  perishability: Perishability;
  available: boolean;
  source: string;
  aliases: string[];
  /** Alérgenos propios. Los de componentes se heredan al evaluar. */
  allergens: string[];
  /** Alimentos que lo componen (grafo de derivados). */
  components: string[];
  dietClass: Diet | null;
  /** Declara completa la cobertura propia: alérgenos, clase de dieta y componentes. */
  coverageReviewed: boolean;
}
export interface Alias {
  alias: string;
  searchKey: string;
}
export type Ingredient = Omit<IngredientInput, 'aliases'> & {
  searchKey: string;
  aliases: Alias[];
};

/**
 * Clave de búsqueda: sin tildes ni diéresis, ñ como n, minúsculas y espacios simples.
 * scripts/seed.mjs replica esta función; db:check verifica que coincidan.
 */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const fail = (code: string, message: string): never => {
  throw new RuleViolation(code, message);
};
const text = (value: string, min: number, max: number) => {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
};

/** Valida el documento editorial de un alimento. Las referencias se validan en la aplicación. */
export function validateIngredient(input: IngredientInput): Ingredient {
  if (input.id.length > 64 || !INGREDIENT_ID.test(input.id))
    fail(
      'INVALID_INGREDIENT_ID',
      'El ID usa minúsculas, números y guiones simples (hasta 64).',
    );
  const name =
    text(input.name, 2, 120) ??
    fail(
      'INVALID_INGREDIENT_NAME',
      'El nombre debe tener entre 2 y 120 caracteres.',
    );
  const source =
    text(input.source, 2, 120) ??
    fail(
      'INVALID_SOURCE',
      'Indicá la fuente del registro (2 a 120 caracteres).',
    );
  if (input.aliases.length > MAX_ALIASES)
    fail('INVALID_ALIAS', 'Hasta 20 alias de 2 a 80 caracteres.');
  const key = searchKey(name);
  const seen = new Set([key]);
  const aliases: Alias[] = [];
  for (const raw of input.aliases) {
    const alias =
      text(raw, 2, 80) ??
      fail('INVALID_ALIAS', 'Hasta 20 alias de 2 a 80 caracteres.');
    const aliasKey = searchKey(alias);
    if (seen.has(aliasKey))
      fail(
        'DUPLICATED_ALIAS',
        'Cada alias debe ser distinto del nombre y de los demás alias.',
      );
    seen.add(aliasKey);
    aliases.push({ alias, searchKey: aliasKey });
  }
  aliases.sort((a, b) => a.searchKey.localeCompare(b.searchKey));
  if (new Set(input.allergens).size !== input.allergens.length)
    fail('DUPLICATED_ALLERGEN', 'Cada alérgeno se declara una sola vez.');
  if (
    new Set(input.components).size !== input.components.length ||
    input.components.length > MAX_COMPONENTS
  )
    fail('INVALID_COMPONENTS', 'Hasta 30 componentes distintos por alimento.');
  if (input.components.includes(input.id))
    fail('COMPONENT_CYCLE', 'Un alimento no puede componerse de sí mismo.');
  if (input.coverageReviewed && input.dietClass === null)
    fail(
      'DIET_CLASS_REQUIRED',
      'Para declarar la cobertura revisada indicá la clase de alimentación.',
    );
  return {
    id: input.id,
    name,
    searchKey: key,
    form: input.form,
    shoppingCategory: input.shoppingCategory,
    perishability: input.perishability,
    available: input.available,
    source,
    aliases,
    allergens: [...input.allergens].sort(),
    components: [...input.components].sort(),
    dietClass: input.dietClass,
    coverageReviewed: input.coverageReviewed,
  };
}
