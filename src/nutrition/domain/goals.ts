import { RuleViolation } from '../../shared/errors.js';

/**
 * Rangos técnicos provisionales para evitar objetivos extremos. No son recomendaciones
 * nutricionales y requieren revisión profesional antes de la beta (ROADMAP.md).
 */
export const GOAL_LIMITS = {
  kcal: [1200, 4000],
  proteinG: [0, 300],
  carbsG: [0, 700],
  fatG: [0, 250],
  coveragePct: [1, 100],
  lunchSharePct: [1, 99],
} as const;
export const MACROS = ['kcal', 'proteinG', 'carbsG', 'fatG'] as const;
export type Macro = (typeof MACROS)[number];
export type MacroValues = Record<Macro, number | null>;
export interface GoalsInput extends MacroValues {
  /** Porcentaje del objetivo diario que cubren almuerzo y cena juntos. */
  coveragePct: number;
  /** Parte del almuerzo; la cena recibe el resto hasta 100. */
  lunchSharePct: number;
}
/** Decimales exactos como texto. El redondeo pertenece a la presentación. */
export type MealTargets = Record<Macro, string | null>;

function tenths(value: number): number | null {
  const scaled = Math.round(value * 10);
  return Math.abs(scaled - value * 10) < 1e-9 ? scaled : null;
}
export function validateGoals(input: GoalsInput): GoalsInput {
  const fail = (code: string, message: string) => {
    throw new RuleViolation(code, message);
  };
  if (MACROS.every((m) => input[m] === null))
    fail(
      'EMPTY_GOALS',
      'Indicá al menos un objetivo o eliminá la configuración.',
    );
  for (const macro of MACROS) {
    const value = input[macro];
    if (value === null) continue;
    const [min, max] = GOAL_LIMITS[macro];
    const precise =
      macro === 'kcal' ? Number.isInteger(value) : tenths(value) !== null;
    if (!Number.isFinite(value) || !precise || value < min || value > max)
      fail(
        'GOAL_OUT_OF_RANGE',
        'Cada objetivo debe estar dentro del rango permitido.',
      );
  }
  for (const key of ['coveragePct', 'lunchSharePct'] as const) {
    const [min, max] = GOAL_LIMITS[key];
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max)
      fail(
        'INVALID_DISTRIBUTION',
        'La cobertura va de 1 a 100% y el almuerzo de 1 a 99%.',
      );
  }
  return input;
}

/** valor × cobertura × parte / 10000, exacto sobre décimas. */
function share(value: number, coveragePct: number, partPct: number): string {
  const numerator = (tenths(value) ?? 0) * coveragePct * partPct; // escala 10^5
  const whole = Math.trunc(numerator / 100_000);
  const fraction = String(numerator % 100_000)
    .padStart(5, '0')
    .replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : String(whole);
}
/** Objetivo por persona para cada turno. Ej.: 2000 kcal × 60% × 50% = 600 kcal. */
export function mealTargets(goals: GoalsInput): {
  lunch: MealTargets;
  dinner: MealTargets;
} {
  const build = (part: number) =>
    Object.fromEntries(
      MACROS.map((m) => {
        const value = goals[m];
        return [
          m,
          value === null ? null : share(value, goals.coveragePct, part),
        ];
      }),
    ) as MealTargets;
  return {
    lunch: build(goals.lunchSharePct),
    dinner: build(100 - goals.lunchSharePct),
  };
}
/**
 * Coherencia entre calorías y macronutrientes con factores de Atwater 4/4/9.
 * Sólo informa: la persona decide.
 */
export function energyConsistency(goals: GoalsInput): {
  macroKcal: number;
  deviationPct: number;
  consistent: boolean;
} | null {
  const { kcal, proteinG, carbsG, fatG } = goals;
  if (kcal === null || proteinG === null || carbsG === null || fatG === null)
    return null;
  const macroKcal =
    Math.round((4 * proteinG + 4 * carbsG + 9 * fatG) * 10) / 10;
  const deviationPct = Math.round(((macroKcal - kcal) / kcal) * 1000) / 10;
  return { macroKcal, deviationPct, consistent: Math.abs(deviationPct) <= 10 };
}
