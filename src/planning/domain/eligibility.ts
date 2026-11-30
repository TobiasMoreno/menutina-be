import type { Evidence } from '../../ingredients/domain/evidence.js';
import { dietAccepts } from '../../ingredients/domain/evidence.js';
import type { Nutrient } from '../../ingredients/domain/composition.js';
import type { Restrictions } from '../../preferences/domain/preferences.js';

/** Versión accesible preparada para planificar: evidencia y aporte precalculados. */
export interface Candidate {
  versionId: string;
  recipeId: string;
  title: string;
  group: string;
  favorite: boolean;
  /** IDs de las líneas. */
  ingredientIds: string[];
  /** IDs alcanzables por el grafo de derivados, incluidas las líneas. */
  reachable: string[];
  /** Líneas con alimentos no disponibles. */
  unavailable: string[];
  evidence: Evidence;
  /** Aporte por porción como decimal exacto; null si es desconocido. */
  perServing: Record<Nutrient, string | null>;
}

export const EXCLUSION_REASONS = [
  'UNAVAILABLE_INGREDIENT',
  'INCOMPLETE_RECIPE',
  'INSUFFICIENT_EVIDENCE',
  'REJECTED_INGREDIENT',
  'ALLERGEN',
  'DIET',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/**
 * Motivos por los que la versión no puede planificarse; vacío si es elegible.
 * Se calcula antes de puntuar y no depende de cuántas candidatas queden: ninguna
 * restricción se relaja por falta de recetas.
 */
export function exclusionReasons(
  c: Candidate,
  r: Restrictions,
): ExclusionReason[] {
  const reasons = new Set<ExclusionReason>();
  if (c.unavailable.length) reasons.add('UNAVAILABLE_INGREDIENT');
  // Un ciclo o un alimento inexistente vuelve incompleta la receta para cualquier persona.
  if (c.evidence.gaps.some((g) => g.kind === 'UNKNOWN' || g.kind === 'CYCLE'))
    reasons.add('INCOMPLETE_RECIPE');
  const restricted =
    r.diet !== 'OMNIVORE' || r.restrictions.length > 0 || r.rejected.length > 0;
  // "Sin declarar" no equivale a "revisado sin coincidencias": ante la duda, excluir.
  if (restricted && !c.evidence.complete) reasons.add('INSUFFICIENT_EVIDENCE');
  if (c.reachable.some((id) => r.rejected.includes(id)))
    reasons.add('REJECTED_INGREDIENT');
  if (r.restrictions.some((x) => c.evidence.allergens.includes(x.allergen)))
    reasons.add('ALLERGEN');
  if (
    r.diet !== 'OMNIVORE' &&
    c.evidence.complete &&
    !dietAccepts(r.diet, c.evidence.dietClass)
  )
    reasons.add('DIET');
  return EXCLUSION_REASONS.filter((x) => reasons.has(x));
}

export interface ExclusionSummary {
  candidates: number;
  eligible: number;
  /** Recetas excluidas por cada motivo; una receta puede sumar en varios. */
  reasons: Partial<Record<ExclusionReason, number>>;
}
export function summarizeExclusions(
  perCandidate: ExclusionReason[][],
): ExclusionSummary {
  const reasons: Partial<Record<ExclusionReason, number>> = {};
  for (const list of perCandidate)
    for (const reason of list) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return {
    candidates: perCandidate.length,
    eligible: perCandidate.filter((l) => l.length === 0).length,
    reasons,
  };
}
