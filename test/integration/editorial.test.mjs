import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from '@jest/globals';
import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { startHarness } from './harness.mjs';

let h;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h?.close());
beforeEach(async () => {
  await h.reset();
  await h.db.$executeRawUnsafe(
    "DELETE FROM app.ingredients WHERE source = 'Prueba editorial'",
  );
});

const recipe = (overrides = {}) => ({
  title: 'Tarta de zapallitos',
  description: 'Para la vianda.',
  steps: ['Rehogar los zapallitos.', 'Armar y hornear la tarta.'],
  servings: 4,
  group: 'tartas_tortillas',
  tags: ['horno'],
  lines: [
    { ingredientId: 'zapallito', quantity: '600', unit: 'G', state: 'RAW' },
    { ingredientId: 'huevo', quantity: '3', unit: 'UNIT', state: 'RAW' },
    { ingredientId: 'tapa-tarta', quantity: '2', unit: 'UNIT', state: 'RAW' },
  ],
  ...overrides,
});
const act = (client, id, version, action, reason) =>
  client
    .post(`/admin/recipes/${id}/versions/${version}/transitions`)
    .send({ action, ...(reason === undefined ? {} : { reason }) });

/** PNG sintético con EXIF que identifica a una persona y coordenadas GPS. */
async function photo({ width = 2400, height = 1600, format = 'png' } = {}) {
  const image = sharp({
    create: { width, height, channels: 3, background: '#a7c957' },
  }).withExif({
    IFD0: { Artist: 'Persona de prueba', Copyright: 'Privado' },
    IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '31/1 25/1 0/1' },
  });
  return image.toFormat(format).toBuffer();
}

describe('revisión editorial y publicación (F3.5)', () => {
  test('un borrador sólo se publica tras revisión y entonces aparece en el catálogo', async () => {
    const admin = await h.member('ADMIN');
    const user = await h.member();
    const created = await admin.client
      .post('/admin/recipes')
      .send(recipe())
      .expect(201);
    const id = created.body.id;
    expect(created.body).toMatchObject({
      publishedVersion: null,
      versions: [{ version: 1, status: 'DRAFT' }],
      evaluation: { evidence: { complete: true, dietClass: 'OMNIVORE' } },
    });
    await user.client.get('/recipes/' + id).expect(404);
    expect(
      (await user.client.get('/recipes?scope=catalog')).body.items,
    ).toEqual([]);
    await user.client.put('/favorites/' + id).expect(404);

    const early = await act(admin.client, id, 1, 'PUBLISH').expect(422);
    expect(early.body.code).toBe('INVALID_TRANSITION');
    await act(admin.client, id, 1, 'SUBMIT').expect(200);
    await act(admin.client, id, 1, 'APPROVE').expect(200);
    await user.client.get('/recipes/' + id).expect(404);
    const published = await act(admin.client, id, 1, 'PUBLISH').expect(200);
    expect(published.body.publishedVersion).toBe(1);
    expect(published.body.versions[0].events.map((e) => e.toStatus)).toEqual([
      'DRAFT',
      'PENDING_REVIEW',
      'APPROVED',
      'PUBLISHED',
    ]);
    expect(
      published.body.versions[0].events.every((e) => e.actorId === admin.id),
    ).toBe(true);

    const seen = await user.client.get('/recipes/' + id).expect(200);
    expect(seen.body).toMatchObject({
      visibility: 'CATALOG',
      origin: 'EDITORIAL',
      owned: false,
      history: [],
      version: { version: 1, title: 'Tarta de zapallitos' },
    });
    const catalog = await user.client.get('/recipes?scope=catalog').expect(200);
    expect(catalog.body.items.map((i) => i.id)).toEqual([id]);
    await user.client.put('/favorites/' + id).expect(204);
    // Recetas de catálogo no son editables por usuarios ni exponen el historial.
    await user.client
      .put('/recipes/' + id)
      .send({ ...recipe(), expectedVersion: 1 })
      .expect(404);
    await user.client.get('/recipes/' + id + '/versions/1').expect(404);

    const audits = await h.db.auditLog.findMany({
      where: { targetType: 'recipe', targetId: id },
      orderBy: { createdAt: 'asc' },
      select: { action: true, actorId: true },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'recipe.created',
      'recipe.submitted',
      'recipe.approved',
      'recipe.published',
    ]);
  });

  test('rechazar exige motivo y devuelve a borrador; editar crea una versión nueva', async () => {
    const admin = await h.member('ADMIN');
    const user = await h.member();
    const { id } = (
      await admin.client.post('/admin/recipes').send(recipe()).expect(201)
    ).body;
    for (const action of ['SUBMIT', 'APPROVE', 'PUBLISH'])
      await act(admin.client, id, 1, action).expect(200);

    const v2 = await admin.client
      .post(`/admin/recipes/${id}/versions`)
      .send({
        ...recipe({ title: 'Tarta de zapallitos y choclo' }),
        expectedVersion: 1,
      })
      .expect(201);
    expect(v2.body.versions.map((v) => [v.version, v.status])).toEqual([
      [2, 'DRAFT'],
      [1, 'PUBLISHED'],
    ]);
    await act(admin.client, id, 2, 'SUBMIT').expect(200);
    const noReason = await act(admin.client, id, 2, 'REJECT', '  ').expect(422);
    expect(noReason.body.code).toBe('REASON_REQUIRED');
    const rejected = await act(
      admin.client,
      id,
      2,
      'REJECT',
      'Falta indicar el horno.',
    ).expect(200);
    expect(rejected.body.versions[0]).toMatchObject({
      version: 2,
      status: 'DRAFT',
    });
    expect(rejected.body.versions[0].events.at(-1)).toMatchObject({
      fromStatus: 'PENDING_REVIEW',
      toStatus: 'DRAFT',
      reason: 'Falta indicar el horno.',
    });
    // Mientras tanto, la publicada sigue siendo la versión 1.
    expect((await user.client.get('/recipes/' + id)).body.version.version).toBe(
      1,
    );

    const stale = await admin.client
      .post(`/admin/recipes/${id}/versions`)
      .send({ ...recipe(), expectedVersion: 1 })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const v3 = await admin.client
      .post(`/admin/recipes/${id}/versions`)
      .send({
        ...recipe({ title: 'Tarta de zapallitos al horno' }),
        expectedVersion: 2,
      })
      .expect(201);
    expect(v3.body.versions.map((v) => [v.version, v.status])).toEqual([
      [3, 'DRAFT'],
      [2, 'ARCHIVED'],
      [1, 'PUBLISHED'],
    ]);
    for (const action of ['SUBMIT', 'APPROVE', 'PUBLISH'])
      await act(admin.client, id, 3, action).expect(200);
    const after = await admin.client.get('/admin/recipes/' + id).expect(200);
    expect(after.body.publishedVersion).toBe(3);
    expect(after.body.versions.map((v) => v.status)).toEqual([
      'PUBLISHED',
      'ARCHIVED',
      'ARCHIVED',
    ]);
    expect(
      (await user.client.get('/recipes/' + id)).body.version,
    ).toMatchObject({
      version: 3,
      title: 'Tarta de zapallitos al horno',
    });

    await act(admin.client, id, 3, 'ARCHIVE').expect(200);
    await user.client.get('/recipes/' + id).expect(404);
    expect(
      (await user.client.get('/recipes?scope=catalog')).body.items,
    ).toEqual([]);
    const list = await admin.client
      .get('/admin/recipes?status=ARCHIVED')
      .expect(200);
    expect(list.body.items).toMatchObject([
      { id, latestVersion: 3, publishedVersion: null },
    ]);
  });

  test('sin evidencia completa no se aprueba ni publica', async () => {
    const admin = await h.member('ADMIN');
    await admin.client
      .post('/admin/ingredients')
      .send({
        id: 'prueba-salsa-secreta',
        name: 'Salsa secreta',
        form: 'PROCESSED',
        shoppingCategory: 'almacen',
        perishability: 'SHELF_STABLE',
        available: true,
        source: 'Prueba editorial',
        aliases: [],
        allergens: [],
        components: [],
        dietClass: null,
        coverageReviewed: false,
      })
      .expect(201);
    const lines = [
      ...recipe().lines,
      {
        ingredientId: 'prueba-salsa-secreta',
        quantity: '50',
        unit: 'G',
        state: 'RAW',
      },
    ];
    const { id, evaluation } = (
      await admin.client
        .post('/admin/recipes')
        .send(recipe({ lines }))
        .expect(201)
    ).body;
    expect(evaluation.evidence).toMatchObject({
      complete: false,
      gaps: [{ kind: 'UNREVIEWED', ingredientIds: ['prueba-salsa-secreta'] }],
    });
    await act(admin.client, id, 1, 'SUBMIT').expect(200);
    const blocked = await act(admin.client, id, 1, 'APPROVE').expect(422);
    expect(blocked.body.code).toBe('RECIPE_INCOMPLETE');
  });

  test('sólo administración opera el flujo editorial', async () => {
    const admin = await h.member('ADMIN');
    const user = await h.member();
    const { id } = (
      await admin.client.post('/admin/recipes').send(recipe()).expect(201)
    ).body;
    await user.client.post('/admin/recipes').send(recipe()).expect(403);
    await user.client.get('/admin/recipes').expect(403);
    await act(user.client, id, 1, 'SUBMIT').expect(403);
    await user.client
      .post('/admin/recipe-images')
      .field('license', 'OWN')
      .field('credit', 'Equipo')
      .attach('file', await photo(), 'foto.png')
      .expect(403);
  });

  test('la base impide dos publicadas y transiciones o imágenes modificadas por fuera', async () => {
    const admin = await h.member('ADMIN');
    const { id } = (
      await admin.client.post('/admin/recipes').send(recipe()).expect(201)
    ).body;
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.recipe_versions SET status = 'PUBLISHED' WHERE recipe_id = '${id}'`,
      ),
    ).rejects.toThrow(/Transición editorial no permitida/);
    for (const action of ['SUBMIT', 'APPROVE', 'PUBLISH'])
      await act(admin.client, id, 1, action).expect(200);
    await admin.client
      .post(`/admin/recipes/${id}/versions`)
      .send({ ...recipe(), expectedVersion: 1 })
      .expect(201);
    await act(admin.client, id, 2, 'SUBMIT').expect(200);
    await act(admin.client, id, 2, 'APPROVE').expect(200);
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.recipe_versions SET status = 'PUBLISHED' WHERE recipe_id = '${id}' AND version = 2`,
      ),
    ).rejects.toThrow(/recipe_versions_one_published/);
    // Dos publicaciones simultáneas de la misma versión: sólo una se aplica.
    const results = await Promise.all([
      act(admin.client, id, 2, 'PUBLISH'),
      act(admin.client, id, 2, 'PUBLISH'),
    ]);
    // La perdedora recibe 409 si leyó APPROVED antes del bloqueo, o 422 si leyó PUBLISHED.
    const [winner, loser] = results.map((r) => r.status).sort();
    expect(winner).toBe(200);
    expect([409, 422]).toContain(loser);
    const published = await h.db.recipeVersion.count({
      where: { recipeId: id, status: 'PUBLISHED' },
    });
    expect(published).toBe(1);
  });
});

describe('imágenes editoriales (F3.5)', () => {
  const upload = (client, buffer, name = 'foto.png') =>
    client
      .post('/admin/recipe-images')
      .field('license', 'GENERATED')
      .field('credit', 'Ilustración generada para Menutina')
      .attach('file', buffer, name);

  test('re-codifica a WebP, limita el tamaño y elimina metadatos personales', async () => {
    const admin = await h.member('ADMIN');
    const original = await photo();
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const res = await upload(admin.client, original).expect(201);
    expect(res.body).toMatchObject({
      width: 1600,
      height: 1067,
      license: 'GENERATED',
    });
    const [stored] = [...h.storage.objects.values()];
    expect(stored.contentType).toBe('image/webp');
    const meta = await sharp(stored.bytes).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 1600, height: 1067 });
    expect(meta.exif).toBeUndefined();
    expect(stored.bytes.includes(Buffer.from('Persona de prueba'))).toBe(false);
    const audit = await h.db.auditLog.findFirst({
      where: { action: 'recipe_image.uploaded', targetId: res.body.id },
    });
    expect(audit?.actorId).toBe(admin.id);
  });

  test.each([
    ['un GIF', () => photo({ format: 'gif' }), 'INVALID_IMAGE_TYPE'],
    [
      'texto con extensión .png',
      async () => Buffer.from('no soy una imagen'),
      'INVALID_IMAGE_TYPE',
    ],
    [
      'una imagen chica',
      () => photo({ width: 300, height: 300 }),
      'INVALID_IMAGE_SIZE',
    ],
  ])('rechaza %s', async (_, make, expected) => {
    const admin = await h.member('ADMIN');
    const res = await upload(admin.client, await make()).expect(422);
    expect(res.body.code).toBe(expected);
    expect(h.storage.objects.size).toBe(0);
  });

  test('la imagen de un borrador sólo la ve administración; publicada, cualquier persona admitida', async () => {
    const admin = await h.member('ADMIN');
    const user = await h.member();
    const image = (await upload(admin.client, await photo()).expect(201)).body;
    const { id, latest } = (
      await admin.client
        .post('/admin/recipes')
        .send({ ...recipe(), imageId: image.id })
        .expect(201)
    ).body;
    expect(latest.imageId).toBe(image.id);
    await user.client.get('/recipe-images/' + image.id).expect(404);
    const asAdmin = await admin.client
      .get('/recipe-images/' + image.id)
      .expect(200);
    expect(asAdmin.headers['content-type']).toBe('image/webp');
    for (const action of ['SUBMIT', 'APPROVE', 'PUBLISH'])
      await act(admin.client, id, 1, action).expect(200);
    const asUser = await user.client
      .get('/recipe-images/' + image.id)
      .expect(200);
    expect(asUser.headers['cache-control']).toBe('private, max-age=3600');
    expect((await sharp(asUser.body).metadata()).format).toBe('webp');
    expect((await user.client.get('/recipes/' + id)).body.version.imageId).toBe(
      image.id,
    );

    const unknown = await admin.client
      .post('/admin/recipes')
      .send({ ...recipe(), imageId: '00000000-0000-4000-8000-000000000000' })
      .expect(422);
    expect(unknown.body.code).toBe('UNKNOWN_REFERENCE');
    await expect(
      h.db.$executeRawUnsafe(
        `UPDATE app.recipe_versions SET image_id = NULL WHERE recipe_id = '${id}'`,
      ),
    ).rejects.toThrow(/inmutables/);
  });
});
