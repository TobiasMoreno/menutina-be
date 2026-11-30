import { Prisma } from '../../generated/prisma/client.js';
import { isUniqueViolation, type Db, type Tx } from '../../db/prisma.js';
import { Rational } from '../../shared/rational.js';
import type { RecipeContent } from '../domain/recipe.js';
import type {
  AccessibleRecipe,
  RecipeFilter,
  RecipeReferences,
  RecipeStore,
  RecipeSummaryRecord,
  VersionRecord,
} from '../application/recipes.service.js';

export const versionInclude = {
  lines: {
    orderBy: { position: 'asc' },
    include: { ingredient: { select: { name: true, available: true } } },
  },
} as const;
type VersionRow = Prisma.RecipeVersionGetPayload<{
  include: typeof versionInclude;
}>;
export function toVersionRecord(v: VersionRow): VersionRecord {
  return {
    id: v.id,
    recipeId: v.recipeId,
    version: v.version,
    createdAt: v.createdAt,
    imageId: v.imageId,
    title: v.title,
    searchKey: v.searchKey,
    description: v.description,
    steps: v.steps,
    servings: v.servings,
    group: v.groupCode,
    tags: v.tags,
    lines: v.lines.map((l) => ({
      ingredientId: l.ingredientId,
      quantity: Rational.parse(l.quantity.toFixed()),
      unit: l.unit,
      state: l.state,
      note: l.note,
    })),
    ingredients: new Map(v.lines.map((l) => [l.ingredientId, l.ingredient])),
  };
}
/** Inserta una versión inmutable con sus líneas. */
export async function insertVersion(
  tx: Tx,
  recipeId: string,
  version: number,
  content: RecipeContent,
  createdBy: string,
  extra: Partial<Prisma.RecipeVersionUncheckedCreateInput> = {},
) {
  const created = await tx.recipeVersion.create({
    data: {
      recipeId,
      version,
      title: content.title,
      searchKey: content.searchKey,
      description: content.description,
      steps: content.steps,
      servings: content.servings,
      groupCode: content.group,
      tags: content.tags,
      createdBy,
      ...extra,
    },
    select: { id: true },
  });
  await tx.recipeLine.createMany({
    data: content.lines.map((l, position) => ({
      versionId: created.id,
      position,
      ingredientId: l.ingredientId,
      quantity: l.quantity.toDecimal(6),
      unit: l.unit,
      state: l.state,
      note: l.note,
    })),
  });
  return created.id;
}

/**
 * Versión accesible por receta para una persona: la vigente de sus recetas privadas o la
 * publicada del catálogo. Se aplica antes de paginar: nunca se cuentan recetas ajenas.
 */
export const accessibleVersion = (userId: string) => Prisma.sql`(
  (r.visibility = 'PRIVATE' AND r.owner_id = ${userId}::uuid AND r.deleted_at IS NULL
    AND r.current_version_id IS NOT NULL)
  OR (r.visibility = 'CATALOG' AND r.published_version_id IS NOT NULL))`;
export const visibleVersionId = Prisma.sql`CASE WHEN r.visibility = 'PRIVATE'
  THEN r.current_version_id ELSE r.published_version_id END`;

export class PrismaRecipeStore implements RecipeStore {
  constructor(private readonly db: Db) {}

  async references(content: RecipeContent): Promise<RecipeReferences> {
    const ids = [...new Set(content.lines.map((l) => l.ingredientId))];
    const [group, found] = await this.db.$transaction([
      this.db.recipeGroup.count({ where: { code: content.group } }),
      this.db.ingredient.findMany({
        where: { id: { in: ids } },
        select: { id: true, available: true },
      }),
    ]);
    return {
      groupExists: group > 0,
      missing: ids.filter((id) => !found.some((f) => f.id === id)),
      unavailable: found.filter((f) => !f.available).map((f) => f.id),
    };
  }

  async createPrivate(
    ownerId: string,
    content: RecipeContent,
    maxOwned: number,
  ) {
    return this.db.$transaction(async (tx) => {
      // El bloqueo de la persona serializa altas simultáneas contra el límite del plan.
      await tx.$queryRaw`SELECT id FROM app.users WHERE id = ${ownerId}::uuid FOR UPDATE`;
      const owned = await tx.recipe.count({
        where: { ownerId, visibility: 'PRIVATE', deletedAt: null },
      });
      if (owned >= maxOwned) return null;
      const recipe = await tx.recipe.create({
        data: { visibility: 'PRIVATE', origin: 'USER', ownerId },
        select: { id: true },
      });
      const versionId = await insertVersion(tx, recipe.id, 1, content, ownerId);
      await tx.recipe.update({
        where: { id: recipe.id },
        data: { currentVersionId: versionId },
      });
      return { recipeId: recipe.id };
    });
  }

  async updatePrivate(
    ownerId: string,
    recipeId: string,
    expectedVersion: number,
    content: RecipeContent,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        // Bloquea la receta: dos ediciones con la misma versión esperada se serializan.
        // Sin JOIN: tras esperar el bloqueo, la fila se re-evalúa con su valor nuevo.
        const locked = await tx.$queryRaw<{ current_version_id: string }[]>`
          SELECT current_version_id FROM app.recipes
          WHERE id = ${recipeId}::uuid AND owner_id = ${ownerId}::uuid
            AND visibility = 'PRIVATE' AND deleted_at IS NULL
          FOR UPDATE`;
        const versionId = locked[0]?.current_version_id;
        if (!versionId) return 'NOT_FOUND' as const;
        const current = await tx.recipeVersion.findUniqueOrThrow({
          where: { id: versionId },
          select: { version: true },
        });
        if (current.version !== expectedVersion) return 'CONFLICT' as const;
        const nextId = await insertVersion(
          tx,
          recipeId,
          expectedVersion + 1,
          content,
          ownerId,
        );
        await tx.recipe.update({
          where: { id: recipeId },
          data: { currentVersionId: nextId },
        });
        return 'OK' as const;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'CONFLICT' as const;
      throw error;
    }
  }

  async softDelete(ownerId: string, recipeId: string, now: Date) {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.recipe.updateMany({
        where: {
          id: recipeId,
          ownerId,
          visibility: 'PRIVATE',
          deletedAt: null,
        },
        data: { deletedAt: now },
      });
      if (count) await tx.recipeFavorite.deleteMany({ where: { recipeId } });
      return count > 0;
    });
  }

  async accessible(
    userId: string,
    recipeId: string,
  ): Promise<AccessibleRecipe | null> {
    const ids = await this.db.$queryRaw<{ version_id: string }[]>`
      SELECT ${visibleVersionId} AS version_id FROM app.recipes r
      WHERE r.id = ${recipeId}::uuid AND ${accessibleVersion(userId)}`;
    const versionId = ids[0]?.version_id;
    if (!versionId) return null;
    const recipe = await this.db.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      select: {
        visibility: true,
        origin: true,
        ownerId: true,
        favorites: { where: { userId }, select: { userId: true } },
        versions: { select: { version: true }, orderBy: { version: 'asc' } },
      },
    });
    const version = await this.db.recipeVersion.findUniqueOrThrow({
      where: { id: versionId },
      include: versionInclude,
    });
    const owned = recipe.ownerId === userId;
    return {
      recipeId,
      visibility: recipe.visibility,
      origin: recipe.origin,
      owned,
      favorite: recipe.favorites.length > 0,
      history: owned ? recipe.versions.map((v) => v.version) : [],
      version: toVersionRecord(version),
    };
  }

  async ownedVersion(ownerId: string, recipeId: string, version: number) {
    const found = await this.db.recipeVersion.findFirst({
      where: {
        recipeId,
        version,
        recipe: { ownerId, visibility: 'PRIVATE', deletedAt: null },
      },
      include: versionInclude,
    });
    return found ? toVersionRecord(found) : null;
  }

  async list(
    userId: string,
    filter: RecipeFilter,
    limit: number,
    after: [string, string] | null,
  ): Promise<RecipeSummaryRecord[]> {
    const conditions: Prisma.Sql[] = [accessibleVersion(userId)];
    if (filter.scope === 'mine')
      conditions.push(Prisma.sql`r.visibility = 'PRIVATE'`);
    if (filter.scope === 'catalog')
      conditions.push(Prisma.sql`r.visibility = 'CATALOG'`);
    if (filter.scope === 'favorites')
      conditions.push(Prisma.sql`f.user_id IS NOT NULL`);
    if (filter.key)
      conditions.push(
        Prisma.sql`v.search_key LIKE ${'%' + filter.key.replace(/[\\%_]/g, '\\$&') + '%'}`,
      );
    if (filter.group)
      conditions.push(Prisma.sql`v.group_code = ${filter.group}`);
    if (after)
      conditions.push(
        Prisma.sql`(v.search_key, r.id) > (${after[0]}, ${after[1]}::uuid)`,
      );
    const rows = await this.db.$queryRaw<
      {
        recipe_id: string;
        visibility: 'PRIVATE' | 'CATALOG';
        favorite: boolean;
        version: number;
        title: string;
        search_key: string;
        group_code: string;
        servings: number;
        tags: string[];
        ingredient_ids: string[];
      }[]
    >`SELECT r.id AS recipe_id, r.visibility::text AS visibility, f.user_id IS NOT NULL AS favorite,
        v.version, v.title, v.search_key, v.group_code, v.servings, v.tags,
        ARRAY(SELECT DISTINCT l.ingredient_id FROM app.recipe_lines l WHERE l.version_id = v.id ORDER BY 1) AS ingredient_ids
      FROM app.recipes r
      JOIN app.recipe_versions v ON v.id = ${visibleVersionId}
      LEFT JOIN app.recipe_favorites f ON f.recipe_id = r.id AND f.user_id = ${userId}::uuid
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY v.search_key, r.id
      LIMIT ${limit}`;
    return rows.map((r) => ({
      recipeId: r.recipe_id,
      visibility: r.visibility,
      favorite: r.favorite,
      version: r.version,
      title: r.title,
      searchKey: r.search_key,
      group: r.group_code,
      servings: r.servings,
      tags: r.tags,
      ingredientIds: r.ingredient_ids,
    }));
  }

  async addFavorite(userId: string, recipeId: string) {
    // Inserta sólo si la receta es accesible en ese mismo momento.
    const inserted = await this.db.$executeRaw`
      INSERT INTO app.recipe_favorites (user_id, recipe_id)
      SELECT ${userId}::uuid, r.id FROM app.recipes r
      WHERE r.id = ${recipeId}::uuid AND ${accessibleVersion(userId)}
      ON CONFLICT DO NOTHING`;
    if (inserted) return true;
    const existing = await this.db.$queryRaw<unknown[]>`
      SELECT 1 FROM app.recipes r
      WHERE r.id = ${recipeId}::uuid AND ${accessibleVersion(userId)}`;
    return existing.length > 0;
  }

  async removeFavorite(userId: string, recipeId: string) {
    await this.db.recipeFavorite.deleteMany({ where: { userId, recipeId } });
  }
}
