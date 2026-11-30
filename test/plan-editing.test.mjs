import { describe, expect, test } from '@jest/globals';
import {
  applyPatch,
  assertActivatable,
  countItems,
  dayTotals,
  swapContents,
} from '../dist/planning/domain/editing.js';

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  throw new Error('Se esperaba un error de regla.');
};
const planned = (overrides = {}) => ({
  status: 'PLANNED',
  versionId: 'v1',
  servings: 2,
  reason: null,
  score: { total: 0.5 },
  manual: false,
  ...overrides,
});
const unfilled = {
  status: 'UNFILLED',
  versionId: null,
  servings: null,
  reason: 'REPEAT_INTERVAL',
  score: null,
  manual: false,
};

describe('edición de comidas (F6.2–F6.3)', () => {
  test('ajustar porciones conserva la receta', () => {
    expect(applyPatch(planned(), { servings: 4 }, 2)).toEqual({
      content: planned({ servings: 4 }),
      needsCompatibility: false,
    });
    expect(code(() => applyPatch(planned(), { servings: 13 }, 2))).toBe(
      'INVALID_SERVINGS',
    );
    expect(code(() => applyPatch(unfilled, { servings: 2 }, 2))).toBe(
      'NO_RECIPE',
    );
  });
  test('elegir una receta la deja planificada, manual y a validar', () => {
    expect(applyPatch(unfilled, { recipeVersionId: 'v9' }, 3)).toEqual({
      content: {
        status: 'PLANNED',
        versionId: 'v9',
        servings: 3,
        reason: null,
        score: null,
        manual: true,
      },
      needsCompatibility: true,
    });
    expect(
      code(() =>
        applyPatch(planned(), { recipeVersionId: 'v9', status: 'AWAY' }, 2),
      ),
    ).toBe('INVALID_PATCH');
  });
  test('comer afuera o eliminar conserva la receta para poder restaurarla', () => {
    const away = applyPatch(planned(), { status: 'AWAY' }, 2);
    expect(away).toEqual({
      content: planned({ status: 'AWAY' }),
      needsCompatibility: false,
    });
    expect(applyPatch(unfilled, { status: 'AWAY' }, 2).content).toMatchObject({
      status: 'AWAY',
      versionId: null,
      reason: null,
    });
    expect(applyPatch(away.content, { status: 'PLANNED' }, 2)).toEqual({
      content: planned(),
      needsCompatibility: true,
    });
    expect(code(() => applyPatch(unfilled, { status: 'PLANNED' }, 2))).toBe(
      'NO_RECIPE',
    );
    expect(code(() => applyPatch(planned(), {}, 2))).toBe('INVALID_PATCH');
  });
  test('intercambiar mueve contenidos y respeta la unicidad fecha/turno', () => {
    const [a, b] = swapContents(planned(), unfilled);
    expect(a).toEqual(unfilled);
    expect(b).toEqual(planned());
  });
});

describe('conteo y totales (sólo cuenta una comida vigente)', () => {
  const items = [
    {
      date: '2027-03-01',
      ...planned(),
      compatible: true,
      perServing: { KCAL: '500', PROTEIN: '20', CARBS: null, FAT: null },
    },
    {
      date: '2027-03-01',
      ...planned({ status: 'AWAY' }),
      compatible: true,
      perServing: { KCAL: '900', PROTEIN: '1', CARBS: null, FAT: null },
    },
    {
      date: '2027-03-02',
      ...planned(),
      compatible: false,
      perServing: { KCAL: '700', PROTEIN: '1', CARBS: null, FAT: null },
    },
    { date: '2027-03-02', ...unfilled, compatible: null, perServing: null },
  ];
  test('cuenta estados e incompatibles', () => {
    expect(countItems(items)).toEqual({
      planned: 2,
      unfilled: 1,
      removed: 0,
      away: 1,
      incompatible: 1,
    });
  });
  test('AC-009: fuera de casa e incompatibles no suman; un faltante no es cero', () => {
    expect(dayTotals(items)).toEqual([
      {
        date: '2027-03-01',
        meals: 1,
        totals: { KCAL: '500', PROTEIN: '20', CARBS: null, FAT: null },
      },
      {
        date: '2027-03-02',
        meals: 0,
        totals: { KCAL: '0', PROTEIN: '0', CARBS: '0', FAT: '0' },
      },
    ]);
  });
});

describe('activación (F6.1)', () => {
  const base = {
    planned: 10,
    unfilled: 0,
    incompatible: 0,
    confirmPartial: false,
  };
  test('exige comidas, compatibilidad y confirmación de parciales', () => {
    expect(() => assertActivatable(base)).not.toThrow();
    expect(
      code(() => assertActivatable({ ...base, planned: 0, unfilled: 14 })),
    ).toBe('EMPTY_PLAN');
    expect(code(() => assertActivatable({ ...base, incompatible: 1 }))).toBe(
      'INCOMPATIBLE_ITEMS',
    );
    expect(code(() => assertActivatable({ ...base, unfilled: 4 }))).toBe(
      'PARTIAL_CONFIRMATION_REQUIRED',
    );
    expect(() =>
      assertActivatable({ ...base, unfilled: 4, confirmPartial: true }),
    ).not.toThrow();
  });
});
