import { randomUUID } from 'node:crypto';

/** Publica recetas de catálogo en la base de prueba: count copias numeradas de cada plantilla. */
export async function publish(h, templates, count = 1) {
  const recipes = [];
  const versions = [];
  const lines = [];
  for (let n = 1; n <= count; n++)
    for (const t of templates) {
      const recipeId = randomUUID();
      const versionId = randomUUID();
      const title = t.title + ' ' + n;
      recipes.push({
        id: recipeId,
        visibility: 'CATALOG',
        origin: 'EDITORIAL',
      });
      versions.push({
        id: versionId,
        recipeId,
        version: 1,
        title,
        searchKey: title.toLowerCase(),
        description: '',
        steps: ['Cocinar.'],
        servings: 2,
        groupCode: t.grp,
        tags: [],
        status: 'PUBLISHED',
      });
      t.lines.forEach(([ingredientId, quantity], position) =>
        lines.push({
          versionId,
          position,
          ingredientId,
          quantity: String(quantity),
          unit: 'G',
          state: 'RAW',
        }),
      );
    }
  await h.db.$transaction([
    h.db.recipe.createMany({ data: recipes }),
    h.db.recipeVersion.createMany({ data: versions }),
    h.db.recipeLine.createMany({ data: lines }),
    h.db.$executeRawUnsafe(
      'UPDATE app.recipes r SET current_version_id = v.id, published_version_id = v.id FROM app.recipe_versions v WHERE v.recipe_id = r.id AND r.current_version_id IS NULL',
    ),
  ]);
}
export const safe = (title, grp = 'vegetariana', extra = []) => ({
  title,
  grp,
  lines: [['papa', 300], ['cebolla', 100], ...extra],
});
