import { isUniqueViolation, type Db, type Tx } from '../../db/prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../../audit/audit.js';
import { Conflict } from '../../shared/errors.js';
import type { Diet } from '../../preferences/domain/preferences.js';
import type { Ingredient } from '../domain/ingredient.js';
import type { EvidenceNode } from '../domain/evidence.js';
import type { Composition } from '../domain/composition.js';
import { Rational } from '../../shared/rational.js';
import type {
  CompositionStore,
  EvidenceReader,
  GraphCheck,
  IngredientFilter,
  IngredientRecord,
  IngredientStore,
  MissingIngredientReferences,
} from '../application/ingredients.service.js';

const include = {
  aliases: {
    select: { alias: true, searchKey: true },
    orderBy: { searchKey: 'asc' },
  },
  allergens: { select: { allergenCode: true } },
  components: { select: { componentId: true } },
} as const;
type Row = Prisma.IngredientGetPayload<{ include: typeof include }>;
function toRecord(row: Row): IngredientRecord {
  return {
    id: row.id,
    name: row.name,
    searchKey: row.searchKey,
    form: row.form,
    shoppingCategory: row.shoppingCategory,
    perishability: row.perishability,
    available: row.available,
    source: row.source,
    aliases: row.aliases,
    allergens: row.allergens.map((a) => a.allergenCode).sort(),
    components: row.components.map((c) => c.componentId).sort(),
    dietClass: row.dietClass,
    coverageReviewed: row.coverageReviewedAt !== null,
    coverageReviewedAt: row.coverageReviewedAt,
    revision: row.revision,
    updatedAt: row.updatedAt,
  };
}
function scalars(i: Ingredient, now: Date) {
  return {
    name: i.name,
    searchKey: i.searchKey,
    form: i.form,
    shoppingCategory: i.shoppingCategory,
    perishability: i.perishability,
    available: i.available,
    source: i.source,
    dietClass: i.dietClass,
    // Guardar con cobertura revisada renueva la constancia de revisión.
    coverageReviewedAt: i.coverageReviewed ? now : null,
  };
}
/** Serializa las ediciones del grafo; el trigger de la base toma el mismo bloqueo. */
async function lockGraph(tx: Tx, check: GraphCheck) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('app.ingredient_components'))`;
  const rows = await tx.ingredientComponent.findMany({
    select: { parentId: true, componentId: true },
  });
  const edges = new Map<string, string[]>();
  for (const { parentId, componentId } of rows)
    edges.set(parentId, [...(edges.get(parentId) ?? []), componentId]);
  check(edges);
}
async function replaceRelations(tx: Tx, i: Ingredient) {
  await tx.ingredientAlias.deleteMany({ where: { ingredientId: i.id } });
  await tx.ingredientAllergen.deleteMany({ where: { ingredientId: i.id } });
  await tx.ingredientComponent.deleteMany({ where: { parentId: i.id } });
  await tx.ingredientAlias.createMany({
    data: i.aliases.map((a) => ({ ingredientId: i.id, ...a })),
  });
  await tx.ingredientAllergen.createMany({
    data: i.allergens.map((allergenCode) => ({
      ingredientId: i.id,
      allergenCode,
    })),
  });
  await tx.ingredientComponent.createMany({
    data: i.components.map((componentId) => ({
      parentId: i.id,
      componentId,
    })),
  });
}

export class PrismaIngredientStore
  implements IngredientStore, EvidenceReader, CompositionStore
{
  constructor(private readonly db: Db) {}

  async search(
    filter: IngredientFilter,
    limit: number,
    after: [string, string] | null,
  ) {
    const where: Prisma.IngredientWhereInput[] = [];
    if (!filter.includeUnavailable) where.push({ available: true });
    if (filter.form) where.push({ form: filter.form });
    if (filter.category) where.push({ shoppingCategory: filter.category });
    if (filter.key)
      where.push({
        OR: [
          { searchKey: { contains: filter.key } },
          { aliases: { some: { searchKey: { contains: filter.key } } } },
        ],
      });
    if (after)
      where.push({
        OR: [
          { searchKey: { gt: after[0] } },
          { searchKey: after[0], id: { gt: after[1] } },
        ],
      });
    const rows = await this.db.ingredient.findMany({
      where: { AND: where },
      include,
      orderBy: [{ searchKey: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(toRecord);
  }

  async byIds(ids: string[]) {
    const rows = await this.db.ingredient.findMany({
      where: { id: { in: ids } },
      include,
      orderBy: [{ searchKey: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toRecord);
  }

  async get(id: string) {
    const row = await this.db.ingredient.findUnique({ where: { id }, include });
    return row ? toRecord(row) : null;
  }

  async missingReferences(i: Ingredient): Promise<MissingIngredientReferences> {
    const [category, allergens, components] = await this.db.$transaction([
      this.db.shoppingCategory.count({ where: { code: i.shoppingCategory } }),
      this.db.allergen.findMany({
        where: { code: { in: i.allergens } },
        select: { code: true },
      }),
      this.db.ingredient.findMany({
        where: { id: { in: i.components } },
        select: { id: true },
      }),
    ]);
    const found = (list: string[]) => (x: string) => !list.includes(x);
    return {
      category: category === 0,
      allergens: i.allergens.filter(found(allergens.map((a) => a.code))),
      components: i.components.filter(found(components.map((c) => c.id))),
    };
  }

  async create(actorId: string, i: Ingredient, check: GraphCheck, now: Date) {
    try {
      return await this.db.$transaction(async (tx) => {
        await lockGraph(tx, check);
        await tx.ingredient.create({ data: { id: i.id, ...scalars(i, now) } });
        await replaceRelations(tx, i);
        await audit(tx, {
          actorId,
          action: 'ingredient.created',
          targetType: 'ingredient',
          targetId: i.id,
        });
        return toRecord(
          await tx.ingredient.findUniqueOrThrow({
            where: { id: i.id },
            include,
          }),
        );
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new Conflict(
          'INGREDIENT_EXISTS',
          'Ya existe un alimento con ese ID.',
        );
      throw error;
    }
  }

  async update(
    actorId: string,
    expectedRevision: number,
    i: Ingredient,
    check: GraphCheck,
    now: Date,
  ) {
    return this.db.$transaction(async (tx) => {
      await lockGraph(tx, check);
      const { count } = await tx.ingredient.updateMany({
        where: { id: i.id, revision: expectedRevision },
        data: { ...scalars(i, now), revision: { increment: 1 } },
      });
      if (count === 0) return null;
      await replaceRelations(tx, i);
      await audit(tx, {
        actorId,
        action: 'ingredient.updated',
        targetType: 'ingredient',
        targetId: i.id,
      });
      return toRecord(
        await tx.ingredient.findUniqueOrThrow({ where: { id: i.id }, include }),
      );
    });
  }

  /** Nodos alcanzables desde las raíces. UNION evita recorrer ciclos indefinidamente. */
  async nodes(rootIds: string[]): Promise<Map<string, EvidenceNode>> {
    if (rootIds.length === 0) return new Map();
    const rows = await this.db.$queryRaw<
      {
        id: string;
        diet_class: Diet | null;
        reviewed: boolean;
        allergens: string[];
        components: string[];
      }[]
    >`WITH RECURSIVE reach(id) AS (
        SELECT unnest(${rootIds}::text[])
        UNION
        SELECT c.component_id FROM app.ingredient_components c JOIN reach r ON c.parent_id = r.id
      )
      SELECT i.id, i.diet_class::text AS diet_class, i.coverage_reviewed_at IS NOT NULL AS reviewed,
        COALESCE((SELECT array_agg(a.allergen_code ORDER BY a.allergen_code)
          FROM app.ingredient_allergens a WHERE a.ingredient_id = i.id), '{}') AS allergens,
        COALESCE((SELECT array_agg(c.component_id ORDER BY c.component_id)
          FROM app.ingredient_components c WHERE c.parent_id = i.id), '{}') AS components
      FROM app.ingredients i JOIN reach r ON r.id = i.id`;
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          reviewed: r.reviewed,
          dietClass: r.diet_class,
          allergens: r.allergens,
          components: r.components,
        },
      ]),
    );
  }

  async compositions(ids: string[]): Promise<Map<string, Composition>> {
    const [nutrients, factors] = await this.db.$transaction([
      this.db.ingredientNutrient.findMany({
        where: { ingredientId: { in: ids } },
        orderBy: [{ nutrient: 'asc' }, { state: 'asc' }],
      }),
      this.db.ingredientFactor.findMany({
        where: { ingredientId: { in: ids } },
        orderBy: [{ kind: 'asc' }, { fromState: 'asc' }, { toState: 'asc' }],
      }),
    ]);
    const result = new Map<string, Composition>();
    const entry = (id: string) => {
      let found = result.get(id);
      if (!found) result.set(id, (found = { nutrients: [], factors: [] }));
      return found;
    };
    for (const n of nutrients)
      entry(n.ingredientId).nutrients.push({
        nutrient: n.nutrient,
        state: n.state,
        per100g: Rational.parse(n.per100g.toFixed()),
        source: n.source,
      });
    for (const f of factors)
      entry(f.ingredientId).factors.push({
        kind: f.kind,
        fromState: f.fromState,
        toState: f.toState,
        value: Rational.parse(f.value.toFixed()),
        source: f.source,
      });
    return result;
  }

  async saveComposition(
    actorId: string,
    id: string,
    expectedRevision: number,
    composition: Composition,
  ) {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.ingredient.updateMany({
        where: { id, revision: expectedRevision },
        data: { revision: { increment: 1 } },
      });
      if (count === 0) return null;
      await tx.ingredientNutrient.deleteMany({ where: { ingredientId: id } });
      await tx.ingredientFactor.deleteMany({ where: { ingredientId: id } });
      await tx.ingredientNutrient.createMany({
        data: composition.nutrients.map((n) => ({
          ingredientId: id,
          nutrient: n.nutrient,
          state: n.state,
          per100g: n.per100g.toDecimal(4),
          source: n.source,
        })),
      });
      await tx.ingredientFactor.createMany({
        data: composition.factors.map((f) => ({
          ingredientId: id,
          kind: f.kind,
          fromState: f.fromState,
          toState: f.toState,
          value: f.value.toDecimal(6),
          source: f.source,
        })),
      });
      await audit(tx, {
        actorId,
        action: 'ingredient.composition_updated',
        targetType: 'ingredient',
        targetId: id,
      });
      return expectedRevision + 1;
    });
  }
}
