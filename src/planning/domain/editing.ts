import { RuleViolation } from '../../shared/errors.js';
import { Rational } from '../../shared/rational.js';
import {
  NUTRIENTS,
  type Nutrient,
} from '../../ingredients/domain/composition.js';

/**
 * PLANNED: comida vigente. UNFILLED: sin receta apta. REMOVED: eliminada por la persona.
 * AWAY: come fuera de casa. Sólo una comida PLANNED y compatible computa en totales y compras.
 */
export const ITEM_STATUSES = [
  'PLANNED',
  'UNFILLED',
  'REMOVED',
  'AWAY',
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export interface ItemContent {
  status: ItemStatus;
  versionId: string | null;
  servings: number | null;
  reason: string | null;
  score: unknown;
  /** Elegida por la persona: no tiene puntaje del motor. */
  manual: boolean;
}
export interface ItemPatch {
  servings?: number;
  status?: 'PLANNED' | 'REMOVED' | 'AWAY';
  recipeVersionId?: string;
}

const fail = (code: string, message: string): never => {
  throw new RuleViolation(code, message);
};

/**
 * Aplica un cambio a un turno. `needsCompatibility` indica que el resultado debe
 * revalidarse contra las restricciones vigentes antes de guardar.
 */
export function applyPatch(
  item: ItemContent,
  patch: ItemPatch,
  people: number,
): { content: ItemContent; needsCompatibility: boolean } {
  if (
    patch.servings === undefined &&
    patch.status === undefined &&
    patch.recipeVersionId === undefined
  )
    fail('INVALID_PATCH', 'Indicá qué querés cambiar.');
  if (
    patch.servings !== undefined &&
    (!Number.isInteger(patch.servings) ||
      patch.servings < 1 ||
      patch.servings > 12)
  )
    fail('INVALID_SERVINGS', 'Las porciones van de 1 a 12.');
  if (patch.recipeVersionId !== undefined) {
    if (patch.status !== undefined && patch.status !== 'PLANNED')
      fail(
        'INVALID_PATCH',
        'Elegir una receta deja la comida como planificada.',
      );
    return {
      content: {
        status: 'PLANNED',
        versionId: patch.recipeVersionId,
        servings: patch.servings ?? item.servings ?? people,
        reason: null,
        score: null,
        manual: true,
      },
      needsCompatibility: true,
    };
  }
  const status = patch.status ?? item.status;
  if (status === 'PLANNED' && item.versionId === null)
    fail('NO_RECIPE', 'Elegí una receta para este turno.');
  if (patch.servings !== undefined && item.versionId === null)
    fail('NO_RECIPE', 'Este turno no tiene receta para ajustar porciones.');
  // Al dejar de estar sin asignar, el motivo del motor ya no aplica.
  const reason = status === 'UNFILLED' ? item.reason : null;
  return {
    content: {
      ...item,
      status,
      reason,
      servings: patch.servings ?? item.servings,
    },
    needsCompatibility: status === 'PLANNED' && item.status !== 'PLANNED',
  };
}

/** Mover a un turno ocupado es intercambiar contenidos: fecha y turno nunca chocan. */
export function swapContents(
  a: ItemContent,
  b: ItemContent,
): [ItemContent, ItemContent] {
  return [{ ...b }, { ...a }];
}

export interface EvaluatedItem extends ItemContent {
  date: string;
  /** Compatibilidad con las restricciones vigentes; null si no hay receta. */
  compatible: boolean | null;
  perServing: Record<Nutrient, string | null> | null;
}
export const isCounted = (i: EvaluatedItem) =>
  i.status === 'PLANNED' && i.compatible === true;

export function countItems(items: EvaluatedItem[]) {
  const count = (s: ItemStatus) => items.filter((i) => i.status === s).length;
  return {
    planned: count('PLANNED'),
    unfilled: count('UNFILLED'),
    removed: count('REMOVED'),
    away: count('AWAY'),
    incompatible: items.filter(
      (i) => i.status === 'PLANNED' && i.compatible === false,
    ).length,
  };
}

/**
 * Aporte por persona y día: suma el aporte por porción de las comidas que computan.
 * Un dato desconocido deja el nutriente en null para ese día.
 */
export function dayTotals(items: EvaluatedItem[]) {
  const dates = [...new Set(items.map((i) => i.date))].sort();
  return dates.map((date) => {
    const counted = items.filter((i) => i.date === date && isCounted(i));
    const totals = {} as Record<Nutrient, string | null>;
    for (const nutrient of NUTRIENTS) {
      let sum: Rational | null = Rational.int(0);
      for (const item of counted) {
        const value = item.perServing?.[nutrient] ?? null;
        sum = sum && value !== null ? sum.add(Rational.parse(value)) : null;
      }
      totals[nutrient] = sum ? sum.toDecimal() : null;
    }
    return { date, meals: counted.length, totals };
  });
}

/** Activar exige al menos una comida, ninguna incompatible y confirmación si es parcial. */
export function assertActivatable(state: {
  planned: number;
  unfilled: number;
  incompatible: number;
  confirmPartial: boolean;
}) {
  if (state.planned === 0)
    fail('EMPTY_PLAN', 'Un menú sin comidas asignadas no se puede activar.');
  if (state.incompatible > 0)
    fail(
      'INCOMPATIBLE_ITEMS',
      'Hay comidas incompatibles con tus restricciones actuales. Reemplazalas o quitalas antes de activar.',
    );
  if (state.unfilled > 0 && !state.confirmPartial)
    fail(
      'PARTIAL_CONFIRMATION_REQUIRED',
      'El menú tiene turnos sin asignar. Confirmá que querés activarlo así.',
    );
}
