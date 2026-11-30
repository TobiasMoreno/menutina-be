import { Conflict, NotFound, RuleViolation } from '../../shared/errors.js';
import { decodeKeys, encodeKeys } from '../../shared/cursor.js';
import {
  searchKey,
  validateIngredient,
  type Ingredient,
  type IngredientForm,
  type IngredientInput,
} from '../domain/ingredient.js';
import {
  findCycle,
  reachableIds,
  resolveEvidence,
  type Evidence,
  type EvidenceNode,
} from '../domain/evidence.js';
import {
  validateComposition,
  type Composition,
  type CompositionInput,
} from '../domain/composition.js';

export interface IngredientRecord extends Ingredient {
  revision: number;
  updatedAt: Date;
  coverageReviewedAt: Date | null;
}
export interface IngredientFilter {
  /** Clave normalizada: coincide con nombre o alias. */
  key?: string;
  form?: IngredientForm;
  category?: string;
  includeUnavailable: boolean;
}
export interface MissingIngredientReferences {
  category: boolean;
  allergens: string[];
  components: string[];
}
/** Recibe el grafo vigente con el bloqueo tomado y rechaza la escritura si no corresponde. */
export type GraphCheck = (edges: ReadonlyMap<string, string[]>) => void;
export interface IngredientStore {
  search(
    filter: IngredientFilter,
    limit: number,
    after: [string, string] | null,
  ): Promise<IngredientRecord[]>;
  byIds(ids: string[]): Promise<IngredientRecord[]>;
  get(id: string): Promise<IngredientRecord | null>;
  missingReferences(i: Ingredient): Promise<MissingIngredientReferences>;
  /** Lanza Conflict si el ID ya existe. */
  create(
    actorId: string,
    ingredient: Ingredient,
    check: GraphCheck,
    now: Date,
  ): Promise<IngredientRecord>;
  /** null si la revisión esperada ya no es la vigente. */
  update(
    actorId: string,
    expectedRevision: number,
    ingredient: Ingredient,
    check: GraphCheck,
    now: Date,
  ): Promise<IngredientRecord | null>;
}
/** Ficha de composición vigente por alimento. */
export interface CompositionStore {
  compositions(ids: string[]): Promise<Map<string, Composition>>;
  /** Reemplaza la ficha y sube la revisión del alimento. null si la revisión cambió. */
  saveComposition(
    actorId: string,
    id: string,
    expectedRevision: number,
    composition: Composition,
  ): Promise<number | null>;
}
/** Lectura de la composición alcanzable desde un conjunto de alimentos. */
export interface EvidenceReader {
  nodes(rootIds: string[]): Promise<Map<string, EvidenceNode>>;
}
export interface IngredientPage {
  items: IngredientRecord[];
  nextCursor: string | null;
}
export type WithEvidence<T> = T & { evidence: Evidence };

const notFound = () =>
  new NotFound('INGREDIENT_NOT_FOUND', 'No encontramos el alimento.');
export const revisionConflict = () =>
  new Conflict(
    'REVISION_CONFLICT',
    'El alimento cambió en otra sesión. Recargá antes de guardar.',
  );
const noCycle: (i: Ingredient) => GraphCheck = (i) => (edges) => {
  const cycle = findCycle(edges, i.id, i.components);
  if (cycle)
    throw new RuleViolation(
      'COMPONENT_CYCLE',
      'Los componentes formarían un ciclo: ' + cycle.join(' → ') + '.',
    );
};

export class IngredientsService {
  constructor(
    private readonly store: IngredientStore,
    private readonly reader: EvidenceReader,
    private readonly compositionStore: CompositionStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async search(
    query: {
      q?: string;
      form?: IngredientForm;
      category?: string;
      cursor?: string;
    },
    limit: number,
    includeUnavailable = false,
  ) {
    const key = query.q ? searchKey(query.q) : '';
    const after = decodeKeys(query.cursor, 2) as [string, string] | null;
    const rows = await this.store.search(
      {
        key: key || undefined,
        form: query.form,
        category: query.category,
        includeUnavailable,
      },
      limit + 1,
      after,
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items: await this.withEvidence(items),
      nextCursor:
        rows.length > limit && last
          ? encodeKeys([last.searchKey, last.id])
          : null,
    };
  }

  /** Resuelve una selección guardada, incluso alimentos que dejaron de estar disponibles. */
  async byIds(ids: string[]) {
    return this.withEvidence(await this.store.byIds([...new Set(ids)]));
  }

  async get(id: string) {
    const found = await this.store.get(id);
    if (!found) throw notFound();
    return (
      await this.withEvidence([found])
    )[0] as WithEvidence<IngredientRecord>;
  }

  /** Evidencia de alérgenos y alimentación para una combinación de alimentos. */
  async evidence(ids: string[]): Promise<Evidence> {
    return resolveEvidence(ids, await this.reader.nodes(ids));
  }

  /** Evidencia y alimentos alcanzables por combinación, con una sola lectura del grafo. */
  async evidenceWithReach(groups: string[][]) {
    const nodes = await this.reader.nodes([...new Set(groups.flat())]);
    return groups.map((ids) => ({
      evidence: resolveEvidence(ids, nodes),
      reachable: reachableIds(ids, nodes),
    }));
  }

  /** Evidencia de varias combinaciones con una sola lectura del grafo. */
  async evidenceMany(groups: string[][]): Promise<Evidence[]> {
    const nodes = await this.reader.nodes([...new Set(groups.flat())]);
    return groups.map((ids) => resolveEvidence(ids, nodes));
  }

  async create(actorId: string, input: IngredientInput) {
    const ingredient = validateIngredient(input);
    await this.assertReferences(ingredient);
    const saved = await this.store.create(
      actorId,
      ingredient,
      noCycle(ingredient),
      this.clock(),
    );
    return this.get(saved.id);
  }

  async update(
    actorId: string,
    id: string,
    expectedRevision: number,
    input: Omit<IngredientInput, 'id'>,
  ) {
    const ingredient = validateIngredient({ ...input, id });
    const current = await this.store.get(id);
    if (!current) throw notFound();
    if (current.revision !== expectedRevision) throw revisionConflict();
    await this.assertReferences(ingredient);
    const saved = await this.store.update(
      actorId,
      expectedRevision,
      ingredient,
      noCycle(ingredient),
      this.clock(),
    );
    if (!saved) throw revisionConflict();
    return this.get(id);
  }

  async composition(id: string) {
    const { revision } = await this.get(id);
    const composition = (await this.compositionStore.compositions([id])).get(
      id,
    ) ?? { nutrients: [], factors: [] };
    return { revision, ...composition };
  }

  compositions(ids: string[]) {
    return this.compositionStore.compositions([...new Set(ids)]);
  }

  async saveComposition(
    actorId: string,
    id: string,
    expectedRevision: number,
    input: CompositionInput,
  ) {
    const composition = validateComposition(input);
    const current = await this.store.get(id);
    if (!current) throw notFound();
    if (current.revision !== expectedRevision) throw revisionConflict();
    const saved = await this.compositionStore.saveComposition(
      actorId,
      id,
      expectedRevision,
      composition,
    );
    if (saved === null) throw revisionConflict();
    return this.composition(id);
  }

  private async withEvidence(
    records: IngredientRecord[],
  ): Promise<WithEvidence<IngredientRecord>[]> {
    const nodes = await this.reader.nodes(records.map((r) => r.id));
    return records.map((r) => ({
      ...r,
      evidence: resolveEvidence([r.id], nodes),
    }));
  }

  private async assertReferences(i: Ingredient) {
    const missing = await this.store.missingReferences(i);
    if (
      missing.category ||
      missing.allergens.length ||
      missing.components.length
    )
      throw new RuleViolation(
        'UNKNOWN_REFERENCE',
        'El rubro, algún alérgeno o algún componente no existe.',
      );
  }
}
