import { Conflict, NotFound } from '../../shared/errors.js';
import {
  energyConsistency,
  mealTargets,
  validateGoals,
  type GoalsInput,
} from '../domain/goals.js';

export interface StoredGoals extends GoalsInput {
  revision: number;
  updatedAt: Date;
}
export interface GoalsStore {
  get(userId: string): Promise<StoredGoals | null>;
  /** Lanza Conflict si ya existe. */
  create(userId: string, goals: GoalsInput): Promise<StoredGoals>;
  /** null si la revisión esperada no es la vigente. */
  update(
    userId: string,
    expectedRevision: number,
    goals: GoalsInput,
  ): Promise<StoredGoals | null>;
  /** Devuelve si existía. */
  delete(userId: string): Promise<boolean>;
}
export const goalsConflict = () =>
  new Conflict(
    'REVISION_CONFLICT',
    'Tus objetivos cambiaron en otra sesión. Recargá antes de guardar.',
  );
function view(goals: StoredGoals) {
  return {
    goals,
    perMeal: mealTargets(goals),
    energy: energyConsistency(goals),
  };
}
export type GoalsView = ReturnType<typeof view>;

/** Objetivos nutricionales opcionales y manuales. Omitirlos es válido. */
export class GoalsService {
  constructor(private readonly store: GoalsStore) {}
  async get(userId: string): Promise<GoalsView> {
    const goals = await this.store.get(userId);
    if (!goals)
      throw new NotFound(
        'GOALS_NOT_SET',
        'No configuraste objetivos nutricionales.',
      );
    return view(goals);
  }
  async save(
    userId: string,
    input: GoalsInput,
    expectedRevision: number | null,
  ): Promise<GoalsView> {
    const goals = validateGoals(input);
    if (expectedRevision === null)
      return view(await this.store.create(userId, goals));
    const saved = await this.store.update(userId, expectedRevision, goals);
    if (!saved) throw goalsConflict();
    return view(saved);
  }
  async remove(userId: string): Promise<void> {
    await this.store.delete(userId);
  }
}
