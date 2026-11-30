import { randomUUID } from 'node:crypto';
import { NotFound, RuleViolation, Conflict } from '../../shared/errors.js';
import { decodeKeys, encodeKeys } from '../../shared/cursor.js';
import { searchKey } from '../../ingredients/domain/ingredient.js';
import type { Role } from '../../auth/application/identity.js';
import type { RecipeContent, RecipeInput } from '../domain/recipe.js';
import {
  IMAGE_LIMITS,
  assertImage,
  nextStatus,
  requiresCompleteEvidence,
  type EditorialAction,
  type ImageLicense,
  type RecipeStatus,
} from '../domain/editorial.js';
import {
  notFound,
  type RecipesService,
  type VersionRecord,
} from './recipes.service.js';

export interface EditorialEvent {
  fromStatus: RecipeStatus | null;
  toStatus: RecipeStatus;
  reason: string | null;
  actorId: string | null;
  createdAt: Date;
}
export interface EditorialVersion {
  version: number;
  status: RecipeStatus;
  createdAt: Date;
  imageId: string | null;
  events: EditorialEvent[];
}
export interface EditorialRecipe {
  recipeId: string;
  publishedVersion: number | null;
  versions: EditorialVersion[];
  latest: VersionRecord;
}
export interface EditorialSummary {
  recipeId: string;
  title: string;
  searchKey: string;
  group: string;
  latestVersion: number;
  latestStatus: RecipeStatus;
  publishedVersion: number | null;
}
export interface EditorialStore {
  imageExists(imageId: string): Promise<boolean>;
  createCatalog(
    actorId: string,
    content: RecipeContent,
    imageId: string | null,
  ): Promise<{ recipeId: string }>;
  /** Archiva la versión en curso (si hay) y crea un borrador nuevo. */
  addDraft(
    actorId: string,
    recipeId: string,
    expectedLatest: number,
    content: RecipeContent,
    imageId: string | null,
  ): Promise<'OK' | 'NOT_FOUND' | 'CONFLICT'>;
  version(
    recipeId: string,
    version: number,
  ): Promise<{ status: RecipeStatus; record: VersionRecord } | null>;
  /** Aplica la transición si el estado sigue siendo `from`. Publicar archiva la publicada anterior. */
  transition(
    actorId: string,
    recipeId: string,
    version: number,
    from: RecipeStatus,
    to: RecipeStatus,
    action: EditorialAction,
    reason: string | null,
  ): Promise<boolean>;
  detail(recipeId: string): Promise<EditorialRecipe | null>;
  list(
    filter: { status?: RecipeStatus; key?: string },
    limit: number,
    after: [string, string] | null,
  ): Promise<EditorialSummary[]>;
}

export interface ImageMeta {
  format: string | undefined;
  width: number | undefined;
  height: number | undefined;
}
/** Decodifica la imagen real y la re-codifica sin metadatos personales. */
export interface ImageProcessor {
  inspect(bytes: Buffer): Promise<ImageMeta>;
  toWebp(
    bytes: Buffer,
    maxSide: number,
  ): Promise<{ bytes: Buffer; width: number; height: number }>;
}
export interface ImageStorage {
  put(path: string, bytes: Buffer, contentType: string): Promise<void>;
  get(path: string): Promise<Buffer | null>;
  remove(path: string): Promise<void>;
}
export interface ImageRecord {
  id: string;
  storagePath: string;
  contentType: string;
  width: number;
  height: number;
  bytes: number;
  license: ImageLicense;
  credit: string;
  createdAt: Date;
}
export interface ImageStore {
  insert(actorId: string, image: ImageRecord): Promise<void>;
  /** ADMIN accede a todas; el resto sólo a imágenes de versiones publicadas. */
  find(imageId: string, role: Role): Promise<ImageRecord | null>;
}

const imageNotFound = () =>
  new NotFound('IMAGE_NOT_FOUND', 'No encontramos la imagen.');

export class EditorialService {
  constructor(
    private readonly store: EditorialStore,
    private readonly recipes: RecipesService,
    private readonly images: ImageStore,
    private readonly processor: ImageProcessor,
    private readonly storage: ImageStorage,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async create(actorId: string, input: RecipeInput, imageId: string | null) {
    const content = await this.recipes.validated(input);
    await this.assertImageId(imageId);
    const { recipeId } = await this.store.createCatalog(
      actorId,
      content,
      imageId,
    );
    return this.detail(recipeId);
  }

  async addDraft(
    actorId: string,
    recipeId: string,
    expectedLatest: number,
    input: RecipeInput,
    imageId: string | null,
  ) {
    const content = await this.recipes.validated(input);
    await this.assertImageId(imageId);
    const result = await this.store.addDraft(
      actorId,
      recipeId,
      expectedLatest,
      content,
      imageId,
    );
    if (result === 'NOT_FOUND') throw notFound();
    if (result === 'CONFLICT')
      throw new Conflict(
        'VERSION_CONFLICT',
        'La receta cambió en otra sesión. Recargá antes de guardar.',
      );
    return this.detail(recipeId);
  }

  async transition(
    actorId: string,
    recipeId: string,
    version: number,
    action: EditorialAction,
    rawReason: string | null,
  ) {
    const found = await this.store.version(recipeId, version);
    if (!found) throw notFound();
    const reason = rawReason?.trim() || null;
    const to = nextStatus(found.status, action, reason);
    if (requiresCompleteEvidence(action)) {
      const evaluation = await this.recipes.evaluate(found.record);
      if (!evaluation.evidence.complete || evaluation.unavailable.length)
        throw new RuleViolation(
          'RECIPE_INCOMPLETE',
          'Para aprobar o publicar, todos los alimentos deben estar disponibles y con alérgenos y alimentación revisados.',
        );
    }
    const applied = await this.store.transition(
      actorId,
      recipeId,
      version,
      found.status,
      to,
      action,
      reason,
    );
    if (!applied)
      throw new Conflict(
        'STATUS_CONFLICT',
        'La versión cambió de estado en otra sesión. Recargá antes de continuar.',
      );
    return this.detail(recipeId);
  }

  async detail(recipeId: string) {
    const found = await this.store.detail(recipeId);
    if (!found) throw notFound();
    return {
      ...found,
      evaluation: await this.recipes.evaluate(found.latest),
    };
  }

  async list(
    query: { status?: RecipeStatus; q?: string; cursor?: string },
    limit: number,
  ) {
    const after = decodeKeys(query.cursor, 2) as [string, string] | null;
    const key = query.q ? searchKey(query.q) : '';
    const rows = await this.store.list(
      { status: query.status, key: key || undefined },
      limit + 1,
      after,
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? encodeKeys([last.searchKey, last.recipeId])
          : null,
    };
  }

  /** Valida el contenido real, re-codifica a WebP sin metadatos y guarda en Storage. */
  async uploadImage(
    actorId: string,
    bytes: Buffer,
    license: ImageLicense,
    rawCredit: string,
  ): Promise<ImageRecord> {
    const credit = rawCredit.trim().replace(/\s+/g, ' ');
    if (credit.length < 2 || credit.length > 200)
      throw new RuleViolation(
        'INVALID_CREDIT',
        'Indicá autoría o procedencia de la imagen (2 a 200 caracteres).',
      );
    if (bytes.length === 0 || bytes.length > IMAGE_LIMITS.inputBytes)
      throw new RuleViolation(
        'INVALID_IMAGE_SIZE',
        'La imagen debe pesar hasta 5 MB.',
      );
    let meta: ImageMeta;
    try {
      meta = await this.processor.inspect(bytes);
    } catch {
      throw new RuleViolation(
        'INVALID_IMAGE_TYPE',
        'La imagen debe ser JPEG, PNG o WebP.',
      );
    }
    assertImage(meta);
    const output = await this.processor.toWebp(bytes, IMAGE_LIMITS.outputSide);
    const id = randomUUID();
    const record: ImageRecord = {
      id,
      storagePath: 'recipes/' + id + '.webp',
      contentType: 'image/webp',
      width: output.width,
      height: output.height,
      bytes: output.bytes.length,
      license,
      credit,
      createdAt: this.clock(),
    };
    await this.storage.put(
      record.storagePath,
      output.bytes,
      record.contentType,
    );
    try {
      await this.images.insert(actorId, record);
    } catch (error) {
      await this.storage.remove(record.storagePath).catch(() => undefined);
      throw error;
    }
    return record;
  }

  async image(imageId: string, role: Role) {
    const record = await this.images.find(imageId, role);
    if (!record) throw imageNotFound();
    const bytes = await this.storage.get(record.storagePath);
    if (!bytes) throw imageNotFound();
    return { record, bytes };
  }

  private async assertImageId(imageId: string | null) {
    if (imageId && !(await this.store.imageExists(imageId)))
      throw new RuleViolation('UNKNOWN_REFERENCE', 'La imagen no existe.');
  }
}
