import { RuleViolation } from '../../shared/errors.js';

/**
 * Estimación del gasto energético en reposo con Mifflin–St Jeor (1990).
 * Fuente: Mifflin MD et al., Am J Clin Nutr 51(2):241-247. https://pubmed.ncbi.nlm.nih.gov/2305711/
 *
 * ESTADO: deshabilitada. No hay endpoint ni interfaz que la use hasta que una revisión
 * profesional valide población, factores de actividad, ajuste por objetivo y reparto
 * de macronutrientes (TASKS.md F2.5). La ecuación sola no define un objetivo diario.
 */
export const ESTIMATION_ENABLED = false;
export type ReferenceGroup = 'MALE' | 'FEMALE';
/**
 * Rango de edad de la muestra original (19 a 78 años). Fuera de él se excluye.
 * Peso y altura son límites técnicos provisionales pendientes de revisión.
 */
export const MIFFLIN_RANGES = {
  ageYears: [19, 78],
  weightKg: [40, 200],
  heightCm: [140, 210],
} as const;
export interface EstimationInput {
  ageYears: number;
  weightKg: number;
  heightCm: number;
  group: ReferenceGroup;
}
export function restingEnergyMifflin(input: EstimationInput): number {
  const { ageYears, weightKg, heightCm, group } = input;
  const [minAge, maxAge] = MIFFLIN_RANGES.ageYears;
  if (!Number.isInteger(ageYears) || ageYears < minAge || ageYears > maxAge)
    throw new RuleViolation(
      'OUT_OF_POPULATION',
      'La estimación automática sólo aplica a adultos de 19 a 78 años.',
    );
  for (const [value, [min, max]] of [
    [weightKg, MIFFLIN_RANGES.weightKg],
    [heightCm, MIFFLIN_RANGES.heightCm],
  ] as const)
    if (!Number.isFinite(value) || value < min || value > max)
      throw new RuleViolation(
        'OUT_OF_POPULATION',
        'Los datos están fuera del rango en el que la estimación es apropiada.',
      );
  const constant = group === 'MALE' ? 5 : -161;
  return 10 * weightKg + 6.25 * heightCm - 5 * ageYears + constant;
}
