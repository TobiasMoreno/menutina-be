import { addDays } from './dates.js';
import type { Candidate } from './eligibility.js';
import {
  scoreCandidate,
  seededRank,
  type NormalizedWeights,
  type Score,
  type Slot,
  type Targets,
} from './scoring.js';

export const PLAN_DAYS = [7, 14, 30] as const;
export const SLOTS: readonly Slot[] = ['LUNCH', 'DINNER'];
export type UnfilledReason = 'NO_ELIGIBLE_RECIPES' | 'REPEAT_INTERVAL';

export interface GenerationInput {
  startDate: string;
  days: number;
  /** Sólo candidatas elegibles: la elegibilidad se aplica antes de puntuar. */
  candidates: Candidate[];
  weights: NormalizedWeights;
  targets: Record<Slot, Targets> | null;
  frequencies: ReadonlyMap<string, number>;
  favoriteIngredients: ReadonlySet<string>;
  minRepeatDays: number;
  seed: number;
}
export type PlannedItem =
  | {
      date: string;
      slot: Slot;
      status: 'PLANNED';
      candidate: Candidate;
      scores: Score;
    }
  | { date: string; slot: Slot; status: 'UNFILLED'; reason: UnfilledReason };

const EPSILON = 1e-9;

/**
 * Recorre fechas y turnos en orden estable y elige la mejor candidata de cada turno.
 * El intervalo mínimo de repetición nunca se relaja: si no hay candidata, queda un hueco.
 * Desempate: puntaje, rango con semilla y versión.
 */
export function generatePlan(input: GenerationInput): { items: PlannedItem[] } {
  const lastUsed = new Map<string, number>();
  const weekGroups = new Map<number, Map<string, number>>();
  const weekIngredients = new Map<number, Set<string>>();
  const items: PlannedItem[] = [];
  const ranked = [...input.candidates].sort(
    (a, b) =>
      seededRank(input.seed, a.versionId) -
        seededRank(input.seed, b.versionId) ||
      a.versionId.localeCompare(b.versionId),
  );
  for (let day = 0; day < input.days; day++) {
    const date = addDays(input.startDate, day);
    const week = Math.floor(day / 7);
    for (const slot of SLOTS) {
      const allowed = ranked.filter((c) => {
        const last = lastUsed.get(c.recipeId);
        return last === undefined || day - last >= input.minRepeatDays;
      });
      if (!allowed.length) {
        items.push({
          date,
          slot,
          status: 'UNFILLED',
          reason: ranked.length ? 'REPEAT_INTERVAL' : 'NO_ELIGIBLE_RECIPES',
        });
        continue;
      }
      const context = {
        day,
        week,
        slot,
        weights: input.weights,
        targets: input.targets?.[slot] ?? null,
        frequencies: input.frequencies,
        favoriteIngredients: input.favoriteIngredients,
        lastUsed,
        weekGroups,
        weekIngredients,
      };
      let best: { candidate: Candidate; scores: Score } | null = null;
      // `allowed` ya está en orden de desempate: sólo reemplaza un puntaje mayor.
      for (const candidate of allowed) {
        const scores = scoreCandidate(candidate, context);
        if (!best || scores.total > best.scores.total + EPSILON)
          best = { candidate, scores };
      }
      const chosen = best as { candidate: Candidate; scores: Score };
      items.push({ date, slot, status: 'PLANNED', ...chosen });
      lastUsed.set(chosen.candidate.recipeId, day);
      const groups = weekGroups.get(week) ?? new Map<string, number>();
      groups.set(
        chosen.candidate.group,
        (groups.get(chosen.candidate.group) ?? 0) + 1,
      );
      weekGroups.set(week, groups);
      const used = weekIngredients.get(week) ?? new Set<string>();
      for (const id of chosen.candidate.ingredientIds) used.add(id);
      weekIngredients.set(week, used);
    }
  }
  return { items };
}
