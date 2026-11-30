import { describe, expect, test } from '@jest/globals';
import {
  searchKey,
  validateIngredient,
} from '../dist/ingredients/domain/ingredient.js';
import {
  dietAccepts,
  findCycle,
  reachableIds,
  resolveEvidence,
} from '../dist/ingredients/domain/evidence.js';

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  throw new Error('Se esperaba un error de regla.');
};

const ingredient = (overrides = {}) => ({
  id: 'morron-rojo',
  name: 'Morrón rojo',
  form: 'FRESH',
  shoppingCategory: 'verduleria',
  perishability: 'PERISHABLE',
  available: true,
  source: 'Editorial Menutina',
  aliases: ['Pimiento rojo', 'ají morrón rojo'],
  allergens: [],
  components: [],
  dietClass: 'VEGAN',
  coverageReviewed: true,
  ...overrides,
});

describe('normalización de alimentos (F3.1)', () => {
  test('la clave de búsqueda ignora tildes, eñe, mayúsculas y espacios', () => {
    expect(searchKey('  Morrón   ROJO ')).toBe('morron rojo');
    expect(searchKey('Ñoquis de calabaza')).toBe('noquis de calabaza');
    expect(searchKey('Pingüino')).toBe('pinguino');
  });
  test('valida el documento y normaliza alias', () => {
    const valid = validateIngredient(ingredient());
    expect(valid.aliases).toEqual([
      { alias: 'ají morrón rojo', searchKey: 'aji morron rojo' },
      { alias: 'Pimiento rojo', searchKey: 'pimiento rojo' },
    ]);
    expect(valid.searchKey).toBe('morron rojo');
  });
  test('alias repetidos o iguales al nombre son contradictorios', () => {
    expect(
      code(() =>
        validateIngredient(ingredient({ aliases: ['Pimiento', 'pimiento'] })),
      ),
    ).toBe('DUPLICATED_ALIAS');
    expect(
      code(() => validateIngredient(ingredient({ aliases: ['MORRON ROJO'] }))),
    ).toBe('DUPLICATED_ALIAS');
  });
  test.each([
    [{ id: 'Morron Rojo' }, 'INVALID_INGREDIENT_ID'],
    [{ id: '-morron' }, 'INVALID_INGREDIENT_ID'],
    [{ name: ' ' }, 'INVALID_INGREDIENT_NAME'],
    [{ aliases: ['x'] }, 'INVALID_ALIAS'],
    [
      { aliases: Array.from({ length: 21 }, (_, i) => 'alias ' + i) },
      'INVALID_ALIAS',
    ],
    [{ source: '' }, 'INVALID_SOURCE'],
  ])('rechaza %j', (overrides, expected) => {
    expect(code(() => validateIngredient(ingredient(overrides)))).toBe(
      expected,
    );
  });
});

describe('derivados, cobertura y alérgenos heredados (F3.2)', () => {
  const node = (id, overrides = {}) => ({
    id,
    reviewed: true,
    dietClass: 'VEGAN',
    allergens: [],
    components: [],
    ...overrides,
  });
  const graph = (...nodes) => new Map(nodes.map((n) => [n.id, n]));
  const catalog = graph(
    node('harina-trigo', { allergens: ['gluten'] }),
    node('huevo', { allergens: ['huevo'], dietClass: 'VEGETARIAN' }),
    node('aceite'),
    node('mayonesa', { components: ['huevo', 'aceite'] }),
    node('pan-rallado', { components: ['harina-trigo'] }),
    node('rebozador', { components: ['pan-rallado', 'mayonesa'] }),
    node('merluza', { allergens: ['pescado'], dietClass: 'PESCATARIAN' }),
    node('sin-revisar', { reviewed: false, dietClass: null }),
    node('ciclo-a', { components: ['ciclo-b'] }),
    node('ciclo-b', { components: ['ciclo-a'] }),
    node('con-fantasma', { components: ['no-existe'] }),
  );

  test('hereda alérgenos y clase de dieta por varios niveles', () => {
    expect(resolveEvidence(['rebozador'], catalog)).toEqual({
      allergens: ['gluten', 'huevo'],
      dietClass: 'VEGETARIAN',
      complete: true,
      gaps: [],
    });
    expect(resolveEvidence(['merluza', 'pan-rallado'], catalog).dietClass).toBe(
      'PESCATARIAN',
    );
  });
  test('un componente desconocido, sin revisar o un ciclo vuelven incompleta la evidencia', () => {
    expect(resolveEvidence(['con-fantasma'], catalog)).toMatchObject({
      complete: false,
      gaps: [{ kind: 'UNKNOWN', ingredientIds: ['no-existe'] }],
    });
    expect(resolveEvidence(['sin-revisar', 'huevo'], catalog)).toMatchObject({
      allergens: ['huevo'],
      complete: false,
      gaps: [{ kind: 'UNREVIEWED', ingredientIds: ['sin-revisar'] }],
    });
    const cycle = resolveEvidence(['ciclo-a'], catalog);
    expect(cycle.complete).toBe(false);
    expect(cycle.gaps).toEqual([
      { kind: 'CYCLE', ingredientIds: ['ciclo-a', 'ciclo-b'] },
    ]);
    expect(resolveEvidence(['desconocido'], catalog).gaps).toEqual([
      { kind: 'UNKNOWN', ingredientIds: ['desconocido'] },
    ]);
  });
  test('"sin declarar" no equivale a "revisado sin alérgenos"', () => {
    const undeclared = resolveEvidence(['sin-revisar'], catalog);
    expect(undeclared.allergens).toEqual([]);
    expect(undeclared.complete).toBe(false);
    expect(undeclared.dietClass).toBeNull();
    expect(resolveEvidence(['aceite'], catalog)).toMatchObject({
      allergens: [],
      complete: true,
    });
  });
  test('detecta el ciclo que introduciría una edición', () => {
    const edges = new Map([...catalog].map(([id, n]) => [id, n.components]));
    expect(findCycle(edges, 'harina-trigo', ['rebozador'])).toEqual([
      'harina-trigo',
      'rebozador',
      'pan-rallado',
      'harina-trigo',
    ]);
    expect(findCycle(edges, 'aceite', ['aceite'])).toEqual([
      'aceite',
      'aceite',
    ]);
    expect(findCycle(edges, 'rebozador', ['huevo', 'harina-trigo'])).toBeNull();
  });
  test('lista todo lo alcanzable aun con ciclos', () => {
    expect(reachableIds(['rebozador'], catalog)).toEqual([
      'aceite',
      'harina-trigo',
      'huevo',
      'mayonesa',
      'pan-rallado',
      'rebozador',
    ]);
    expect(reachableIds(['ciclo-a'], catalog)).toEqual(['ciclo-a', 'ciclo-b']);
  });
  test('una dieta acepta clases iguales o menos restrictivas', () => {
    expect(dietAccepts('VEGETARIAN', 'VEGAN')).toBe(true);
    expect(dietAccepts('VEGETARIAN', 'PESCATARIAN')).toBe(false);
    expect(dietAccepts('OMNIVORE', 'PESCATARIAN')).toBe(true);
    expect(dietAccepts('VEGAN', null)).toBe(false);
  });
  test('la cobertura revisada exige clase de dieta y componentes válidos', () => {
    const base = {
      id: 'mayonesa',
      name: 'Mayonesa',
      form: 'PROCESSED',
      shoppingCategory: 'almacen',
      perishability: 'SHELF_STABLE',
      available: true,
      source: 'Editorial',
      aliases: [],
      allergens: [],
      components: ['huevo'],
      dietClass: null,
      coverageReviewed: true,
    };
    expect(code(() => validateIngredient(base))).toBe('DIET_CLASS_REQUIRED');
    expect(
      code(() => validateIngredient({ ...base, components: ['mayonesa'] })),
    ).toBe('COMPONENT_CYCLE');
    expect(
      code(() =>
        validateIngredient({
          ...base,
          dietClass: 'VEGAN',
          allergens: ['huevo', 'huevo'],
        }),
      ),
    ).toBe('DUPLICATED_ALLERGEN');
    expect(
      validateIngredient({
        ...base,
        dietClass: 'VEGAN',
        components: ['huevo', 'aceite'],
      }).components,
    ).toEqual(['aceite', 'huevo']);
  });
});
