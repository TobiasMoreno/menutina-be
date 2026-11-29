import { Conflict, NotFound, RuleViolation } from '../../shared/errors.js';
import {
  normalizePreferences,
  restrictionsChanged,
  restrictionsOf,
  type Preferences,
  type PreferencesInput,
} from '../domain/preferences.js';

export interface StoredPreferences extends Preferences {
  revision: number;
  restrictionsRevision: number;
  onboardingCompletedAt: Date | null;
  updatedAt: Date;
}
export interface MissingReferences {
  ingredients: string[];
  allergens: string[];
  groups: string[];
}
export interface PreferencesStore {
  get(userId: string): Promise<StoredPreferences | null>;
  missingReferences(p: Preferences): Promise<MissingReferences>;
  /** Lanza Conflict si ya existe configuración. */
  create(
    userId: string,
    p: Preferences,
    completeOnboarding: boolean,
    now: Date,
  ): Promise<StoredPreferences>;
  /** Devuelve null si la revisión esperada ya no es la vigente. */
  update(
    userId: string,
    expectedRevision: number,
    p: Preferences,
    bumpRestrictions: boolean,
    completeOnboarding: boolean,
    now: Date,
  ): Promise<StoredPreferences | null>;
}
export const revisionConflict = () =>
  new Conflict(
    'REVISION_CONFLICT',
    'Tus preferencias cambiaron en otra sesión. Recargá antes de guardar.',
  );

export class PreferencesService {
  constructor(
    private readonly store: PreferencesStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async get(userId: string): Promise<StoredPreferences> {
    const found = await this.store.get(userId);
    if (!found)
      throw new NotFound(
        'PREFERENCES_NOT_SET',
        'Todavía no configuraste tus preferencias.',
      );
    return found;
  }

  /**
   * Guarda el documento completo. `expectedRevision` null crea la configuración inicial.
   * Cambiar restricciones incrementa `restrictionsRevision` para revalidar planes.
   */
  async save(
    userId: string,
    input: PreferencesInput,
    expectedRevision: number | null,
    completeOnboarding: boolean,
  ): Promise<{ preferences: StoredPreferences; restrictionsChanged: boolean }> {
    const next = normalizePreferences(input);
    const missing = await this.store.missingReferences(next);
    if (
      missing.ingredients.length ||
      missing.allergens.length ||
      missing.groups.length
    )
      throw new RuleViolation(
        'UNKNOWN_REFERENCE',
        'Algunos ingredientes, alérgenos o grupos ya no están disponibles.',
      );
    const now = this.clock();
    if (expectedRevision === null)
      return {
        preferences: await this.store.create(
          userId,
          next,
          completeOnboarding,
          now,
        ),
        restrictionsChanged: true,
      };
    const current = await this.store.get(userId);
    if (!current || current.revision !== expectedRevision)
      throw revisionConflict();
    const changed = restrictionsChanged(
      restrictionsOf(current),
      restrictionsOf(next),
    );
    const saved = await this.store.update(
      userId,
      expectedRevision,
      next,
      changed,
      completeOnboarding,
      now,
    );
    if (!saved) throw revisionConflict();
    return { preferences: saved, restrictionsChanged: changed };
  }
}
