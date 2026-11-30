import { Conflict, NotFound, RuleViolation } from '../../shared/errors.js';
import { decodeKeys, encodeKeys } from '../../shared/cursor.js';
import { searchKey } from '../../ingredients/domain/ingredient.js';
import type { Evidence } from '../../ingredients/domain/evidence.js';
import {
  nutritionOf,
  type Composition,
  type Nutrition,
} from '../../ingredients/domain/composition.js';
import {
  validateRecipe,
  type RecipeContent,
  type RecipeInput,
} from '../domain/recipe.js';
import type { EntitlementGate } from '../../subscriptions/application/subscriptions.service.js';
import { assertPrivateRecipes } from '../../subscriptions/domain/entitlements.js';

export type RecipeVisibility = 'PRIVATE' | 'CATALOG';
export type RecipeOrigin = 'USER' | 'EDITORIAL';
export type RecipeScope = 'mine' | 'catalog' | 'favorites';

export interface LineIngredient {
  name: string;
  available: boolean;
}
export interface VersionRecord extends RecipeContent {
  id: string;
  recipeId: string;
  version: number;
  createdAt: Date;
  imageId: string | null;
  /** Nombre y disponibilidad actuales de cada línea, por ID. */
  ingredients: Map<string, LineIngredient>;
}
export interface AccessibleRecipe {
  recipeId: string;
  visibility: RecipeVisibility;
  origin: RecipeOrigin;
  owned: boolean;
  favorite: boolean;
  /** Versiones del titular para consultar el historial. Vacío en recetas de catálogo. */
  history: number[];
  version: VersionRecord;
}
export interface RecipeSummaryRecord {
  recipeId: string;
  visibility: RecipeVisibility;
  favorite: boolean;
  version: number;
  title: string;
  searchKey: string;
  group: string;
  servings: number;
  tags: string[];
  ingredientIds: string[];
}
export interface RecipeFilter {
  scope: RecipeScope;
  key?: string;
  group?: string;
}
export interface RecipeReferences {
  groupExists: boolean;
  missing: string[];
  unavailable: string[];
}
export interface RecipeStore {
  references(content: RecipeContent): Promise<RecipeReferences>;
  /** null si la persona ya tiene `maxOwned` recetas propias vigentes. */
  createPrivate(
    ownerId: string,
    content: RecipeContent,
    maxOwned: number,
  ): Promise<{ recipeId: string } | null>;
  /** NOT_FOUND si no es del titular o fue borrada; CONFLICT si la versión vigente cambió. */
  updatePrivate(
    ownerId: string,
    recipeId: string,
    expectedVersion: number,
    content: RecipeContent,
  ): Promise<'OK' | 'NOT_FOUND' | 'CONFLICT'>;
  softDelete(ownerId: string, recipeId: string, now: Date): Promise<boolean>;
  /** Versión accesible para la persona: propia vigente o publicada en catálogo. */
  accessible(
    userId: string,
    recipeId: string,
  ): Promise<AccessibleRecipe | null>;
  ownedVersion(
    ownerId: string,
    recipeId: string,
    version: number,
  ): Promise<VersionRecord | null>;
  list(
    userId: string,
    filter: RecipeFilter,
    limit: number,
    after: [string, string] | null,
  ): Promise<RecipeSummaryRecord[]>;
  /** false si la receta no es accesible. Idempotente. */
  addFavorite(userId: string, recipeId: string): Promise<boolean>;
  removeFavorite(userId: string, recipeId: string): Promise<void>;
}
/** Lo que Recetas necesita del catálogo de alimentos. */
export interface IngredientCatalog {
  evidence(ids: string[]): Promise<Evidence>;
  evidenceMany(groups: string[][]): Promise<Evidence[]>;
  compositions(ids: string[]): Promise<Map<string, Composition>>;
}
export interface Evaluation {
  evidence: Evidence;
  nutrition: Nutrition;
  /** Alimentos que dejaron de estar disponibles: la versión no es elegible para planificar. */
  unavailable: string[];
}

export const notFound = () =>
  new NotFound('RECIPE_NOT_FOUND', 'No encontramos la receta.');
const versionConflict = () =>
  new Conflict(
    'VERSION_CONFLICT',
    'La receta cambió en otra sesión. Recargá antes de guardar.',
  );

export class RecipesService {
  constructor(
    private readonly store: RecipeStore,
    private readonly catalog: IngredientCatalog,
    private readonly entitlements: EntitlementGate,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Valida contenido y referencias: grupo existente e ingredientes disponibles. */
  async validated(input: RecipeInput): Promise<RecipeContent> {
    const content = validateRecipe(input);
    const refs = await this.store.references(content);
    if (!refs.groupExists || refs.missing.length)
      throw new RuleViolation(
        'UNKNOWN_REFERENCE',
        'El grupo o algún ingrediente no existe.',
      );
    if (refs.unavailable.length)
      throw new RuleViolation(
        'UNAVAILABLE_INGREDIENT',
        'Algún ingrediente ya no está disponible. Reemplazalo antes de guardar.',
      );
    return content;
  }

  async create(ownerId: string, input: RecipeInput) {
    const content = await this.validated(input);
    const limits = await this.entitlements.entitlements(ownerId);
    const created = await this.store.createPrivate(
      ownerId,
      content,
      limits.maxPrivateRecipes,
    );
    if (!created) {
      assertPrivateRecipes(limits, limits.maxPrivateRecipes);
      throw new Error('Límite de recetas no aplicado.');
    }
    return this.get(ownerId, created.recipeId);
  }

  async update(
    ownerId: string,
    recipeId: string,
    expectedVersion: number,
    input: RecipeInput,
  ) {
    const content = await this.validated(input);
    const result = await this.store.updatePrivate(
      ownerId,
      recipeId,
      expectedVersion,
      content,
    );
    if (result === 'NOT_FOUND') throw notFound();
    if (result === 'CONFLICT') throw versionConflict();
    return this.get(ownerId, recipeId);
  }

  async delete(ownerId: string, recipeId: string) {
    if (!(await this.store.softDelete(ownerId, recipeId, this.clock())))
      throw notFound();
  }

  async get(userId: string, recipeId: string) {
    const recipe = await this.store.accessible(userId, recipeId);
    if (!recipe) throw notFound();
    return { ...recipe, evaluation: await this.evaluate(recipe.version) };
  }

  async version(ownerId: string, recipeId: string, version: number) {
    const found = await this.store.ownedVersion(ownerId, recipeId, version);
    if (!found) throw notFound();
    return { version: found, evaluation: await this.evaluate(found) };
  }

  async list(
    userId: string,
    query: { scope: RecipeScope; q?: string; group?: string; cursor?: string },
    limit: number,
  ) {
    const after = decodeKeys(query.cursor, 2) as [string, string] | null;
    const key = query.q ? searchKey(query.q) : '';
    const rows = await this.store.list(
      userId,
      { scope: query.scope, key: key || undefined, group: query.group },
      limit + 1,
      after,
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const evidence = await this.catalog.evidenceMany(
      items.map((i) => i.ingredientIds),
    );
    return {
      items: items.map((item, index) => ({
        ...item,
        evidence: evidence[index] as Evidence,
      })),
      nextCursor:
        rows.length > limit && last
          ? encodeKeys([last.searchKey, last.recipeId])
          : null,
    };
  }

  async favorite(userId: string, recipeId: string) {
    if (!(await this.store.addFavorite(userId, recipeId))) throw notFound();
  }

  unfavorite(userId: string, recipeId: string) {
    return this.store.removeFavorite(userId, recipeId);
  }

  /** Alérgenos heredados, alimentación y aporte por porción con faltantes explícitos. */
  async evaluate(version: VersionRecord): Promise<Evaluation> {
    const ids = [...new Set(version.lines.map((l) => l.ingredientId))];
    const [evidence, compositions] = await Promise.all([
      this.catalog.evidence(ids),
      this.catalog.compositions(ids),
    ]);
    return {
      evidence,
      nutrition: nutritionOf(version.lines, compositions, version.servings),
      unavailable: ids
        .filter((id) => version.ingredients.get(id)?.available !== true)
        .sort(),
    };
  }
}
