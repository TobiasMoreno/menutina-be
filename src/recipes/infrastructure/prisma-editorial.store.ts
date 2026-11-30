import { Prisma } from '../../generated/prisma/client.js';
import { isUniqueViolation, type Db, type Tx } from '../../db/prisma.js';
import { audit, type AuditAction } from '../../audit/audit.js';
import type { Role } from '../../auth/application/identity.js';
import type { RecipeContent } from '../domain/recipe.js';
import type { EditorialAction, RecipeStatus } from '../domain/editorial.js';
import type {
  EditorialStore,
  EditorialSummary,
  ImageRecord,
  ImageStore,
} from '../application/editorial.service.js';
import {
  insertVersion,
  toVersionRecord,
  versionInclude,
} from './prisma-recipes.store.js';

const ACTION_AUDIT: Record<EditorialAction, AuditAction> = {
  SUBMIT: 'recipe.submitted',
  APPROVE: 'recipe.approved',
  REJECT: 'recipe.rejected',
  PUBLISH: 'recipe.published',
  ARCHIVE: 'recipe.archived',
};

/** Bloquea la receta de catálogo: serializa borradores y transiciones. */
async function lockCatalog(tx: Tx, recipeId: string) {
  const rows = await tx.$queryRaw<{ published_version_id: string | null }[]>`
    SELECT published_version_id FROM app.recipes
    WHERE id = ${recipeId}::uuid AND visibility = 'CATALOG' FOR UPDATE`;
  return rows[0] ?? null;
}

export class PrismaEditorialStore implements EditorialStore, ImageStore {
  constructor(private readonly db: Db) {}

  async imageExists(imageId: string) {
    return (await this.db.recipeImage.count({ where: { id: imageId } })) > 0;
  }

  async createCatalog(
    actorId: string,
    content: RecipeContent,
    imageId: string | null,
  ) {
    return this.db.$transaction(async (tx) => {
      const recipe = await tx.recipe.create({
        data: { visibility: 'CATALOG', origin: 'EDITORIAL' },
        select: { id: true },
      });
      const versionId = await insertVersion(
        tx,
        recipe.id,
        1,
        content,
        actorId,
        {
          status: 'DRAFT',
          imageId,
        },
      );
      await tx.recipe.update({
        where: { id: recipe.id },
        data: { currentVersionId: versionId },
      });
      await tx.recipeVersionEvent.create({
        data: { versionId, actorId, toStatus: 'DRAFT' },
      });
      await audit(tx, {
        actorId,
        action: 'recipe.created',
        targetType: 'recipe',
        targetId: recipe.id,
      });
      return { recipeId: recipe.id };
    });
  }

  async addDraft(
    actorId: string,
    recipeId: string,
    expectedLatest: number,
    content: RecipeContent,
    imageId: string | null,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        if (!(await lockCatalog(tx, recipeId))) return 'NOT_FOUND' as const;
        const latest = await tx.recipeVersion.findFirstOrThrow({
          where: { recipeId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        if (latest.version !== expectedLatest) return 'CONFLICT' as const;
        // Editar crea versión: la versión en curso queda archivada como reemplazada.
        const open = await tx.recipeVersion.findMany({
          where: {
            recipeId,
            status: { in: ['DRAFT', 'PENDING_REVIEW', 'APPROVED'] },
          },
          select: { id: true, status: true },
        });
        for (const o of open) {
          await tx.recipeVersion.update({
            where: { id: o.id },
            data: { status: 'ARCHIVED' },
          });
          await tx.recipeVersionEvent.create({
            data: {
              versionId: o.id,
              actorId,
              fromStatus: o.status,
              toStatus: 'ARCHIVED',
              reason:
                'Reemplazada por la versión ' + (expectedLatest + 1) + '.',
            },
          });
        }
        const versionId = await insertVersion(
          tx,
          recipeId,
          expectedLatest + 1,
          content,
          actorId,
          { status: 'DRAFT', imageId },
        );
        await tx.recipe.update({
          where: { id: recipeId },
          data: { currentVersionId: versionId },
        });
        await tx.recipeVersionEvent.create({
          data: { versionId, actorId, toStatus: 'DRAFT' },
        });
        await audit(tx, {
          actorId,
          action: 'recipe.version_created',
          targetType: 'recipe',
          targetId: recipeId,
        });
        return 'OK' as const;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'CONFLICT' as const;
      throw error;
    }
  }

  async version(recipeId: string, version: number) {
    const found = await this.db.recipeVersion.findFirst({
      where: { recipeId, version, recipe: { visibility: 'CATALOG' } },
      include: versionInclude,
    });
    if (!found?.status) return null;
    return { status: found.status, record: toVersionRecord(found) };
  }

  async transition(
    actorId: string,
    recipeId: string,
    version: number,
    from: RecipeStatus,
    to: RecipeStatus,
    action: EditorialAction,
    reason: string | null,
  ) {
    return this.db.$transaction(async (tx) => {
      const recipe = await lockCatalog(tx, recipeId);
      if (!recipe) return false;
      const target = await tx.recipeVersion.findFirst({
        where: { recipeId, version, status: from },
        select: { id: true },
      });
      if (!target) return false;
      if (action === 'PUBLISH' && recipe.published_version_id) {
        // La publicada anterior se archiva en la misma transacción.
        await tx.recipeVersion.update({
          where: { id: recipe.published_version_id },
          data: { status: 'ARCHIVED' },
        });
        await tx.recipeVersionEvent.create({
          data: {
            versionId: recipe.published_version_id,
            actorId,
            fromStatus: 'PUBLISHED',
            toStatus: 'ARCHIVED',
            reason: 'Reemplazada por la versión ' + version + '.',
          },
        });
      }
      if (action === 'ARCHIVE' && from === 'PUBLISHED')
        await tx.recipe.update({
          where: { id: recipeId },
          data: { publishedVersionId: null },
        });
      await tx.recipeVersion.update({
        where: { id: target.id },
        data: { status: to },
      });
      if (action === 'PUBLISH')
        await tx.recipe.update({
          where: { id: recipeId },
          data: { publishedVersionId: target.id },
        });
      await tx.recipeVersionEvent.create({
        data: {
          versionId: target.id,
          actorId,
          fromStatus: from,
          toStatus: to,
          reason,
        },
      });
      await audit(tx, {
        actorId,
        action: ACTION_AUDIT[action],
        targetType: 'recipe',
        targetId: recipeId,
      });
      return true;
    });
  }

  async detail(recipeId: string) {
    const recipe = await this.db.recipe.findFirst({
      where: { id: recipeId, visibility: 'CATALOG' },
      select: {
        published: { select: { version: true } },
        current: { include: versionInclude },
        versions: {
          orderBy: { version: 'desc' },
          select: {
            version: true,
            status: true,
            createdAt: true,
            imageId: true,
            events: {
              orderBy: { createdAt: 'asc' },
              select: {
                fromStatus: true,
                toStatus: true,
                reason: true,
                actorId: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
    if (!recipe?.current) return null;
    return {
      recipeId,
      publishedVersion: recipe.published?.version ?? null,
      versions: recipe.versions.map((v) => ({
        ...v,
        status: v.status as RecipeStatus,
      })),
      latest: toVersionRecord(recipe.current),
    };
  }

  async list(
    filter: { status?: RecipeStatus; key?: string },
    limit: number,
    after: [string, string] | null,
  ): Promise<EditorialSummary[]> {
    const conditions: Prisma.Sql[] = [Prisma.sql`r.visibility = 'CATALOG'`];
    if (filter.status)
      conditions.push(
        Prisma.sql`v.status = ${filter.status}::app.recipe_status`,
      );
    if (filter.key)
      conditions.push(
        Prisma.sql`v.search_key LIKE ${'%' + filter.key.replace(/[\\%_]/g, '\\$&') + '%'}`,
      );
    if (after)
      conditions.push(
        Prisma.sql`(v.search_key, r.id) > (${after[0]}, ${after[1]}::uuid)`,
      );
    const rows = await this.db.$queryRaw<
      {
        recipe_id: string;
        title: string;
        search_key: string;
        group_code: string;
        version: number;
        status: RecipeStatus;
        published_version: number | null;
      }[]
    >`SELECT r.id AS recipe_id, v.title, v.search_key, v.group_code, v.version, v.status::text AS status,
        p.version AS published_version
      FROM app.recipes r
      JOIN app.recipe_versions v ON v.id = r.current_version_id
      LEFT JOIN app.recipe_versions p ON p.id = r.published_version_id
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY v.search_key, r.id
      LIMIT ${limit}`;
    return rows.map((r) => ({
      recipeId: r.recipe_id,
      title: r.title,
      searchKey: r.search_key,
      group: r.group_code,
      latestVersion: r.version,
      latestStatus: r.status,
      publishedVersion: r.published_version,
    }));
  }

  async insert(actorId: string, image: ImageRecord) {
    await this.db.$transaction(async (tx) => {
      await tx.recipeImage.create({
        data: {
          id: image.id,
          storagePath: image.storagePath,
          contentType: image.contentType,
          width: image.width,
          height: image.height,
          bytes: image.bytes,
          license: image.license,
          credit: image.credit,
          uploadedBy: actorId,
          createdAt: image.createdAt,
        },
      });
      await audit(tx, {
        actorId,
        action: 'recipe_image.uploaded',
        targetType: 'recipe_image',
        targetId: image.id,
      });
    });
  }

  async find(imageId: string, role: Role): Promise<ImageRecord | null> {
    return this.db.recipeImage.findFirst({
      where: {
        id: imageId,
        ...(role === 'ADMIN'
          ? {}
          : { versions: { some: { status: 'PUBLISHED' } } }),
      },
      select: {
        id: true,
        storagePath: true,
        contentType: true,
        width: true,
        height: true,
        bytes: true,
        license: true,
        credit: true,
        createdAt: true,
      },
    });
  }
}
