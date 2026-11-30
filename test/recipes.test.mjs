import { describe, expect, test } from '@jest/globals';
import { validateRecipe } from '../dist/recipes/domain/recipe.js';
import { assertImage, nextStatus } from '../dist/recipes/domain/editorial.js';

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  throw new Error('Se esperaba un error de regla.');
};
const recipe = (overrides = {}) => ({
  title: '  Arroz con   pollo ',
  description: 'Clásico de entresemana.',
  steps: ['Dorar el pollo.', 'Agregar el arroz y el caldo.'],
  servings: 4,
  group: 'pollo',
  tags: ['rápida', 'olla única'],
  lines: [
    {
      ingredientId: 'pollo-muslo',
      quantity: '800',
      unit: 'G',
      state: 'RAW',
      note: null,
    },
    {
      ingredientId: 'arroz-largo-fino',
      quantity: '0.4',
      unit: 'KG',
      state: 'RAW',
      note: 'lavado',
    },
  ],
  ...overrides,
});

describe('recetas (F3.4)', () => {
  test('normaliza texto y conserva el orden de pasos y líneas', () => {
    const valid = validateRecipe(recipe());
    expect(valid.title).toBe('Arroz con pollo');
    expect(valid.searchKey).toBe('arroz con pollo');
    expect(valid.steps).toEqual([
      'Dorar el pollo.',
      'Agregar el arroz y el caldo.',
    ]);
    expect(valid.lines.map((l) => l.ingredientId)).toEqual([
      'pollo-muslo',
      'arroz-largo-fino',
    ]);
    expect(valid.lines[1].quantity.toDecimal()).toBe('0.4');
    expect(valid.tags).toEqual(['olla única', 'rápida']);
  });
  test.each([
    [{ title: 'Pa' }, 'INVALID_TITLE'],
    [{ servings: 0 }, 'INVALID_SERVINGS'],
    [{ servings: 2.5 }, 'INVALID_SERVINGS'],
    [{ steps: [] }, 'INVALID_STEPS'],
    [{ steps: ['ok'] }, 'INVALID_STEPS'],
    [{ lines: [] }, 'INVALID_LINES'],
    [{ tags: ['Rápida', 'rapida'] }, 'INVALID_TAGS'],
  ])('rechaza %j', (overrides, expected) => {
    expect(code(() => validateRecipe(recipe(overrides)))).toBe(expected);
  });
  test.each(['0', '-1', '1e3', '1.1234567', '12345678901'])(
    'rechaza la cantidad %p',
    (quantity) => {
      const lines = [{ ...recipe().lines[0], quantity }];
      expect(code(() => validateRecipe(recipe({ lines })))).toBe(
        'INVALID_QUANTITY',
      );
    },
  );
});

describe('revisión editorial (F3.5)', () => {
  test.each([
    ['DRAFT', 'SUBMIT', 'PENDING_REVIEW'],
    ['PENDING_REVIEW', 'APPROVE', 'APPROVED'],
    ['PENDING_REVIEW', 'REJECT', 'DRAFT'],
    ['APPROVED', 'PUBLISH', 'PUBLISHED'],
    ['PUBLISHED', 'ARCHIVE', 'ARCHIVED'],
    ['DRAFT', 'ARCHIVE', 'ARCHIVED'],
  ])('%s + %s → %s', (from, action, to) => {
    expect(nextStatus(from, action, 'Motivo')).toBe(to);
  });
  test.each([
    ['DRAFT', 'PUBLISH'],
    ['DRAFT', 'APPROVE'],
    ['PENDING_REVIEW', 'PUBLISH'],
    ['APPROVED', 'SUBMIT'],
    ['PUBLISHED', 'PUBLISH'],
    ['ARCHIVED', 'PUBLISH'],
    ['ARCHIVED', 'ARCHIVE'],
  ])('rechaza %s + %s', (from, action) => {
    expect(code(() => nextStatus(from, action, 'Motivo'))).toBe(
      'INVALID_TRANSITION',
    );
  });
  test('rechazar exige un motivo', () => {
    expect(code(() => nextStatus('PENDING_REVIEW', 'REJECT', '  '))).toBe(
      'REASON_REQUIRED',
    );
    expect(code(() => nextStatus('PENDING_REVIEW', 'REJECT', null))).toBe(
      'REASON_REQUIRED',
    );
  });
});

describe('imágenes editoriales', () => {
  test('acepta JPEG, PNG y WebP dentro de los límites', () => {
    expect(() =>
      assertImage({ format: 'jpeg', width: 1200, height: 800 }),
    ).not.toThrow();
  });
  test.each([
    [{ format: 'gif', width: 1200, height: 800 }, 'INVALID_IMAGE_TYPE'],
    [{ format: 'svg', width: 1200, height: 800 }, 'INVALID_IMAGE_TYPE'],
    [{ format: 'png', width: 300, height: 800 }, 'INVALID_IMAGE_SIZE'],
    [{ format: 'png', width: 7000, height: 800 }, 'INVALID_IMAGE_SIZE'],
  ])('rechaza %j', (meta, expected) => {
    expect(code(() => assertImage(meta))).toBe(expected);
  });
});
