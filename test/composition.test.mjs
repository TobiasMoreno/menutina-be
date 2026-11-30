import { describe, expect, test } from '@jest/globals';
import { Rational } from '../dist/shared/rational.js';
import {
  lineGrams,
  nutritionOf,
  purchaseGrams,
  scaleQuantity,
  validateComposition,
} from '../dist/ingredients/domain/composition.js';

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  throw new Error('Se esperaba un error de regla.');
};
const r = (text) => Rational.parse(text);
// Valores sintéticos identificados, no provienen de una tabla de composición.
const src = 'Ficha sintética de prueba';
const factor = (kind, fromState, toState, value) => ({
  kind,
  fromState,
  toState,
  value: r(value),
  source: src,
});

describe('aritmética exacta', () => {
  test('suma, multiplica y divide sin error binario', () => {
    expect(r('0.1').add(r('0.2')).toDecimal()).toBe('0.3');
    expect(r('200').add(r('300')).add(r('500')).toDecimal()).toBe('1000');
    expect(r('1').div(r('3')).mul(r('3')).toDecimal()).toBe('1');
    expect(r('2').div(r('3')).toDecimal(6)).toBe('0.666667');
    expect(r('-1.5').toDecimal()).toBe('-1.5');
  });
  test.each(['1e3', '', '1.', '.5', 'NaN', '1,5'])(
    'rechaza %p como decimal',
    (bad) => {
      expect(() => r(bad)).toThrow();
    },
  );
});

describe('cantidades y porciones (F3.3)', () => {
  test('escala exacta: cantidad × porciones de la comida / porciones originales', () => {
    expect(scaleQuantity(r('200'), 4, 2).toDecimal()).toBe('400');
    expect(scaleQuantity(r('150'), 1, 3).toDecimal()).toBe('50');
    expect(scaleQuantity(r('100'), 2, 3).toDecimal(6)).toBe('66.666667');
  });
  test('g↔kg y ml↔l son exactas; ml exige densidad y unidades exigen peso unitario', () => {
    expect(
      lineGrams(
        { quantity: r('1.25'), unit: 'KG', state: 'RAW' },
        [],
      ).grams.toDecimal(),
    ).toBe('1250');
    expect(
      lineGrams({ quantity: r('250'), unit: 'ML', state: 'RAW' }, []),
    ).toEqual({ missing: 'NO_DENSITY' });
    expect(
      lineGrams({ quantity: r('2'), unit: 'UNIT', state: 'RAW' }, []),
    ).toEqual({ missing: 'NO_UNIT_WEIGHT' });
    const factors = [
      factor('DENSITY', 'RAW', 'RAW', '1.03'),
      factor('UNIT_WEIGHT', 'RAW', 'RAW', '50'),
    ];
    expect(
      lineGrams(
        { quantity: r('0.5'), unit: 'L', state: 'RAW' },
        factors,
      ).grams.toDecimal(),
    ).toBe('515');
    expect(
      lineGrams(
        { quantity: r('3'), unit: 'UNIT', state: 'RAW' },
        factors,
      ).grams.toDecimal(),
    ).toBe('150');
    // La densidad del estado crudo no sirve para el mismo alimento cocido.
    expect(
      lineGrams({ quantity: r('100'), unit: 'ML', state: 'COOKED' }, factors),
    ).toEqual({ missing: 'NO_DENSITY' });
  });
  test('compra = cantidad comestible cruda / fracción comestible', () => {
    const factors = [factor('EDIBLE_FRACTION', 'RAW', 'RAW', '0.8')];
    expect(purchaseGrams(r('400'), factors).grams.toDecimal()).toBe('500');
    expect(purchaseGrams(r('400'), [])).toEqual({
      missing: 'NO_EDIBLE_FRACTION',
    });
  });
});

describe('aporte nutricional', () => {
  const data = new Map([
    [
      'arroz',
      {
        factors: [factor('YIELD', 'RAW', 'COOKED', '2.5')],
        nutrients: [
          { nutrient: 'KCAL', state: 'RAW', per100g: r('360'), source: src },
          { nutrient: 'PROTEIN', state: 'RAW', per100g: r('7'), source: src },
        ],
      },
    ],
    [
      'aceite',
      {
        factors: [],
        nutrients: [
          { nutrient: 'KCAL', state: 'RAW', per100g: r('884'), source: src },
        ],
      },
    ],
  ]);

  test('suma por nutriente y divide por porciones', () => {
    const result = nutritionOf(
      [
        { ingredientId: 'arroz', quantity: r('200'), unit: 'G', state: 'RAW' },
        { ingredientId: 'arroz', quantity: r('300'), unit: 'G', state: 'RAW' },
      ],
      data,
      4,
    );
    expect(result.KCAL).toEqual({
      total: '1800',
      perServing: '450',
      missing: [],
    });
    expect(result.PROTEIN).toEqual({
      total: '35',
      perServing: '8.75',
      missing: [],
    });
  });
  test('convierte cocido a crudo con un rendimiento documentado', () => {
    const result = nutritionOf(
      [
        {
          ingredientId: 'arroz',
          quantity: r('250'),
          unit: 'G',
          state: 'COOKED',
        },
      ],
      data,
      1,
    );
    expect(result.KCAL.total).toBe('360');
  });
  test('un valor o factor ausente marca incompleto y nunca suma cero', () => {
    const result = nutritionOf(
      [
        { ingredientId: 'arroz', quantity: r('100'), unit: 'G', state: 'RAW' },
        { ingredientId: 'aceite', quantity: r('15'), unit: 'ML', state: 'RAW' },
        {
          ingredientId: 'misterio',
          quantity: r('10'),
          unit: 'G',
          state: 'RAW',
        },
      ],
      data,
      2,
    );
    expect(result.KCAL).toEqual({
      total: null,
      perServing: null,
      missing: [
        { ingredientId: 'aceite', reason: 'NO_DENSITY' },
        { ingredientId: 'misterio', reason: 'NO_VALUE' },
      ],
    });
    expect(result.FAT).toMatchObject({ total: null });
    const cookedOil = nutritionOf(
      [
        {
          ingredientId: 'aceite',
          quantity: r('10'),
          unit: 'G',
          state: 'COOKED',
        },
      ],
      data,
      1,
    );
    expect(cookedOil.KCAL.missing).toEqual([
      { ingredientId: 'aceite', reason: 'NO_YIELD' },
    ]);
  });
});

describe('validación de la ficha de composición', () => {
  const ok = {
    nutrients: [
      { nutrient: 'KCAL', state: 'RAW', per100g: '360', source: src },
    ],
    factors: [
      {
        kind: 'YIELD',
        fromState: 'RAW',
        toState: 'COOKED',
        value: '2.5',
        source: src,
      },
    ],
  };
  test('acepta valores con fuente y los convierte en exactos', () => {
    expect(validateComposition(ok).factors[0].value.toDecimal()).toBe('2.5');
  });
  test.each([
    [{ factors: [{ ...ok.factors[0], value: '0' }] }, 'INVALID_FACTOR'],
    [{ factors: [{ ...ok.factors[0], toState: 'RAW' }] }, 'INVALID_FACTOR'],
    [
      {
        factors: [
          {
            kind: 'EDIBLE_FRACTION',
            fromState: 'RAW',
            toState: 'RAW',
            value: '1.2',
            source: src,
          },
        ],
      },
      'INVALID_FACTOR',
    ],
    [{ factors: [ok.factors[0], ok.factors[0]] }, 'DUPLICATED_FACTOR'],
    [{ nutrients: [ok.nutrients[0], ok.nutrients[0]] }, 'DUPLICATED_NUTRIENT'],
    [{ nutrients: [{ ...ok.nutrients[0], source: ' ' }] }, 'INVALID_SOURCE'],
    [
      { nutrients: [{ ...ok.nutrients[0], per100g: '-1' }] },
      'INVALID_NUTRIENT',
    ],
    [
      { nutrients: [{ ...ok.nutrients[0], per100g: '1.1234567' }] },
      'INVALID_NUTRIENT',
    ],
  ])('rechaza %j', (overrides, expected) => {
    expect(code(() => validateComposition({ ...ok, ...overrides }))).toBe(
      expected,
    );
  });
});
