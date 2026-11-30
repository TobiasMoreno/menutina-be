import { Rational } from '../../shared/rational.js';
import {
  NUTRIENTS,
  type Nutrient,
} from '../../ingredients/domain/composition.js';
import type { Candidate } from './eligibility.js';

export const ALGORITHM_VERSION = 'greedy-v1';
export type Slot = 'LUNCH' | 'DINNER';
/** Ponderaciones ya normalizadas: suman 1 y nutrición vale 0 sin objetivo. */
export interface NormalizedWeights {
  taste: number;
  nutrition: number;
  shopping: number;
}
export type Targets = Record<Nutrient, string | null>;

/** Estado acumulado del plan al decidir un turno. Semanas relativas al inicio del plan. */
export interface ScoringContext {
  day: number;
  week: number;
  slot: Slot;
  weights: NormalizedWeights;
  /** Objetivo por persona del turno; null si no hay metas. */
  targets: Targets | null;
  /** Frecuencias semanales declaradas por grupo. */
  frequencies: ReadonlyMap<string, number>;
  favoriteIngredients: ReadonlySet<string>;
  /** Último día en que apareció cada receta. */
  lastUsed: ReadonlyMap<string, number>;
  weekGroups: ReadonlyMap<number, ReadonlyMap<string, number>>;
  weekIngredients: ReadonlyMap<number, ReadonlySet<string>>;
}
export interface Score {
  taste: number;
  /** null si no hay objetivo nutricional: el componente se omite. */
  nutrition: number | null;
  shopping: number;
  total: number;
  /** Aporte por porción − objetivo, exacto. null si el aporte es desconocido. */
  deviations: Partial<Record<Nutrient, string | null>>;
  unknown: Nutrient[];
}

/** Días tras los que una receta vuelve a puntuar como novedad completa. */
const RECENCY_DAYS = 14;
const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / values.length;
const clamp = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Gustos y variedad: favoritos (receta o ingredientes), tiempo desde la última aparición
 * y avance de la frecuencia semanal del grupo. Sin frecuencia declarada el grupo es neutro.
 */
function tasteScore(c: Candidate, ctx: ScoringContext): number {
  const favoriteShare = c.ingredientIds.length
    ? c.ingredientIds.filter((id) => ctx.favoriteIngredients.has(id)).length /
      c.ingredientIds.length
    : 0;
  const favorite = c.favorite ? 1 : favoriteShare;
  const last = ctx.lastUsed.get(c.recipeId);
  const recency =
    last === undefined ? 1 : clamp((ctx.day - last) / RECENCY_DAYS);
  const wanted = ctx.frequencies.get(c.group);
  const done = ctx.weekGroups.get(ctx.week)?.get(c.group) ?? 0;
  const frequency = wanted === undefined ? 0.5 : done < wanted ? 1 : 0;
  return mean([favorite, recency, frequency]);
}

/**
 * Nutrición: 1 − desvío relativo por nutriente con objetivo, promediado. Un aporte
 * desconocido nunca cuenta como cumplimiento: el componente vale 0 y se informa.
 */
function nutritionScore(c: Candidate, targets: Targets) {
  const deviations: Partial<Record<Nutrient, string | null>> = {};
  const unknown: Nutrient[] = [];
  const scores: number[] = [];
  for (const nutrient of NUTRIENTS) {
    const target = targets[nutrient];
    if (target === null) continue;
    const value = c.perServing[nutrient];
    if (value === null) {
      deviations[nutrient] = null;
      unknown.push(nutrient);
      continue;
    }
    const diff = Rational.parse(value).sub(Rational.parse(target));
    deviations[nutrient] = diff.toDecimal();
    const t = Number(target);
    const relative =
      t > 0
        ? Math.abs(Number(diff.toDecimal())) / t
        : Number(value) > 0
          ? 1
          : 0;
    scores.push(clamp(1 - relative));
  }
  return {
    score: unknown.length || !scores.length ? 0 : mean(scores),
    deviations,
    unknown,
  };
}

/** Compras: proporción de ingredientes de la receta ya usados en la misma semana. */
function shoppingScore(c: Candidate, ctx: ScoringContext): number {
  const used = ctx.weekIngredients.get(ctx.week);
  if (!used || !c.ingredientIds.length) return 0;
  return (
    c.ingredientIds.filter((id) => used.has(id)).length / c.ingredientIds.length
  );
}

export function scoreCandidate(c: Candidate, ctx: ScoringContext): Score {
  const taste = tasteScore(c, ctx);
  const shopping = shoppingScore(c, ctx);
  const nutrition = ctx.targets ? nutritionScore(c, ctx.targets) : null;
  const total =
    ctx.weights.taste * taste +
    ctx.weights.shopping * shopping +
    ctx.weights.nutrition * (nutrition?.score ?? 0);
  return {
    taste,
    nutrition: nutrition ? nutrition.score : null,
    shopping,
    total: clamp(total),
    deviations: nutrition?.deviations ?? {},
    unknown: nutrition?.unknown ?? [],
  };
}

/** Desempate reproducible: FNV-1a de 32 bits con mezcla final sobre la semilla registrada y el ID. */
export function seededRank(seed: number, id: string): number {
  let hash = 0x811c9dc5;
  for (const ch of seed + ':' + id) {
    hash ^= ch.codePointAt(0) as number;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Mezcla final (fmix32 de MurmurHash3): semillas cercanas producen órdenes distintos.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}
