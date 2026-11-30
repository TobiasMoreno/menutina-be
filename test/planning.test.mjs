import { describe, expect, test } from '@jest/globals';
import {
  addDays,
  daysBetween,
  isCivilDate,
} from '../dist/planning/domain/dates.js';
import {
  exclusionReasons,
  summarizeExclusions,
} from '../dist/planning/domain/eligibility.js';
import { scoreCandidate, seededRank } from '../dist/planning/domain/scoring.js';
import { generatePlan } from '../dist/planning/domain/generator.js';

const complete = (overrides = {}) => ({
  allergens: [],
  dietClass: 'VEGAN',
  complete: true,
  gaps: [],
  ...overrides,
});
const candidate = (id, overrides = {}) => ({
  versionId: 'v-' + id,
  recipeId: id,
  title: 'Receta ' + id,
  group: 'vegetariana',
  favorite: false,
  ingredientIds: ['papa'],
  reachable: ['papa'],
  unavailable: [],
  evidence: complete(),
  perServing: { KCAL: '600', PROTEIN: '30', CARBS: null, FAT: null },
  ...overrides,
});
const omnivore = { diet: 'OMNIVORE', rejected: [], restrictions: [] };

describe('fechas civiles', () => {
  test('suma días sin husos horarios y cruza meses y años', () => {
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2027-03-01', '2027-03-31')).toBe(30);
    expect(isCivilDate('2027-02-29')).toBe(false);
    expect(isCivilDate('2028-02-29')).toBe(true);
  });
});

describe('elegibilidad (F4.1)', () => {
  test('sin restricciones, una receta con evidencia sin revisar es elegible', () => {
    const c = candidate('a', {
      evidence: complete({
        complete: false,
        dietClass: null,
        gaps: [{ kind: 'UNREVIEWED', ingredientIds: ['salsa'] }],
      }),
    });
    expect(exclusionReasons(c, omnivore)).toEqual([]);
  });
  test('AC-004: excluye un rechazado aunque esté dentro de un derivado', () => {
    const c = candidate('a', {
      ingredientIds: ['mayonesa'],
      reachable: ['aceite', 'huevo', 'mayonesa'],
    });
    expect(exclusionReasons(c, { ...omnivore, rejected: ['huevo'] })).toEqual([
      'REJECTED_INGREDIENT',
    ]);
  });
  test('AC-005: una alergia excluye la receta que hereda el alérgeno', () => {
    const c = candidate('a', { evidence: complete({ allergens: ['huevo'] }) });
    const restrictions = [{ allergen: 'huevo', kind: 'ALLERGY' }];
    expect(exclusionReasons(c, { ...omnivore, restrictions })).toEqual([
      'ALLERGEN',
    ]);
    expect(
      exclusionReasons(c, {
        ...omnivore,
        restrictions: [{ allergen: 'mani', kind: 'ALLERGY' }],
      }),
    ).toEqual([]);
  });
  test('AC-006: información insuficiente excluye ante cualquier restricción', () => {
    const unreviewed = candidate('a', {
      evidence: complete({
        complete: false,
        dietClass: null,
        gaps: [{ kind: 'UNREVIEWED', ingredientIds: ['salsa'] }],
      }),
    });
    for (const restrictions of [
      { ...omnivore, diet: 'VEGETARIAN' },
      {
        ...omnivore,
        restrictions: [{ allergen: 'mani', kind: 'INTOLERANCE' }],
      },
      { ...omnivore, rejected: ['cebolla'] },
    ])
      expect(exclusionReasons(unreviewed, restrictions)).toContain(
        'INSUFFICIENT_EVIDENCE',
      );
  });
  test('la alimentación exige una clase compatible', () => {
    const fish = candidate('a', {
      evidence: complete({ dietClass: 'PESCATARIAN' }),
    });
    expect(exclusionReasons(fish, { ...omnivore, diet: 'VEGETARIAN' })).toEqual(
      ['DIET'],
    );
    expect(
      exclusionReasons(fish, { ...omnivore, diet: 'PESCATARIAN' }),
    ).toEqual([]);
  });
  test('ciclos, desconocidos y alimentos no disponibles excluyen siempre', () => {
    const broken = candidate('a', {
      unavailable: ['papa'],
      evidence: complete({
        complete: false,
        dietClass: null,
        gaps: [{ kind: 'CYCLE', ingredientIds: ['x', 'y'] }],
      }),
    });
    expect(exclusionReasons(broken, omnivore)).toEqual([
      'UNAVAILABLE_INGREDIENT',
      'INCOMPLETE_RECIPE',
    ]);
  });
  test('resume motivos por receta sin contar dos veces', () => {
    const summary = summarizeExclusions([
      [],
      ['ALLERGEN'],
      ['ALLERGEN', 'DIET'],
    ]);
    expect(summary).toEqual({
      candidates: 3,
      eligible: 1,
      reasons: { ALLERGEN: 2, DIET: 1 },
    });
  });
});

describe('puntaje (F4.2)', () => {
  const context = (overrides = {}) => ({
    day: 10,
    week: 1,
    slot: 'LUNCH',
    weights: { taste: 1 / 3, nutrition: 1 / 3, shopping: 1 / 3 },
    targets: { KCAL: '600', PROTEIN: null, CARBS: null, FAT: null },
    frequencies: new Map(),
    favoriteIngredients: new Set(),
    lastUsed: new Map(),
    weekGroups: new Map(),
    weekIngredients: new Map(),
    ...overrides,
  });
  test('componentes en [0,1] con desvío firmado exacto', () => {
    const s = scoreCandidate(
      candidate('a', {
        perServing: { KCAL: '660', PROTEIN: null, CARBS: null, FAT: null },
      }),
      context(),
    );
    expect(s.nutrition).toBeCloseTo(0.9);
    expect(s.deviations).toEqual({ KCAL: '60' });
    expect(s.unknown).toEqual([]);
    for (const value of [s.taste, s.nutrition, s.shopping, s.total]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });
  test('AC-017: un aporte desconocido nunca puntúa como cumplimiento', () => {
    const s = scoreCandidate(
      candidate('a', {
        perServing: { KCAL: null, PROTEIN: '30', CARBS: null, FAT: null },
      }),
      context({
        targets: { KCAL: '600', PROTEIN: '30', CARBS: null, FAT: null },
      }),
    );
    expect(s.nutrition).toBe(0);
    expect(s.unknown).toEqual(['KCAL']);
    expect(s.deviations).toEqual({ KCAL: null, PROTEIN: '0' });
  });
  test('sin objetivo se omite el componente nutricional', () => {
    const s = scoreCandidate(
      candidate('a'),
      context({
        targets: null,
        weights: { taste: 0.5, nutrition: 0, shopping: 0.5 },
      }),
    );
    expect(s.nutrition).toBeNull();
    expect(s.deviations).toEqual({});
  });
  test('compras premia reutilizar ingredientes de la misma semana', () => {
    const c = candidate('a', { ingredientIds: ['papa', 'cebolla'] });
    const reused = scoreCandidate(
      c,
      context({ weekIngredients: new Map([[1, new Set(['papa'])]]) }),
    );
    const other = scoreCandidate(
      c,
      context({ weekIngredients: new Map([[0, new Set(['papa'])]]) }),
    );
    expect(reused.shopping).toBe(0.5);
    expect(other.shopping).toBe(0);
  });
  test('la frecuencia semanal se cumple y luego deja de sumar', () => {
    const frequencies = new Map([['vegetariana', 2]]);
    const below = scoreCandidate(candidate('a'), context({ frequencies }));
    const reached = scoreCandidate(
      candidate('a'),
      context({
        frequencies,
        weekGroups: new Map([[1, new Map([['vegetariana', 2]])]]),
      }),
    );
    expect(below.taste).toBeGreaterThan(reached.taste);
  });
  test('el desempate es reproducible con la semilla y cambia con otra', () => {
    expect(seededRank(42, 'v-a')).toBe(seededRank(42, 'v-a'));
    const order = (seed) =>
      ['v-a', 'v-b', 'v-c', 'v-d', 'v-e']
        .sort((x, y) => seededRank(seed, x) - seededRank(seed, y))
        .join();
    expect(order(1)).toBe(order(1));
    expect(new Set([1, 2, 3, 4, 5].map(order)).size).toBeGreaterThan(1);
  });
});

describe('generación (F4.3)', () => {
  const input = (overrides = {}) => ({
    startDate: '2027-03-01',
    days: 7,
    candidates: Array.from({ length: 20 }, (_, i) =>
      candidate('r' + String(i).padStart(2, '0')),
    ),
    weights: { taste: 0.5, nutrition: 0, shopping: 0.5 },
    targets: null,
    frequencies: new Map(),
    favoriteIngredients: new Set(),
    minRepeatDays: 7,
    seed: 7,
    ...overrides,
  });
  test.each([
    [7, 14],
    [14, 28],
    [30, 60],
  ])(
    'AC-001–003: %i días producen %i comidas con catálogo suficiente',
    (days, meals) => {
      const plan = generatePlan(input({ days }));
      expect(plan.items).toHaveLength(meals);
      expect(plan.items.every((i) => i.status === 'PLANNED')).toBe(true);
      expect(plan.items[0]).toMatchObject({
        date: '2027-03-01',
        slot: 'LUNCH',
      });
      expect(plan.items[1]).toMatchObject({
        date: '2027-03-01',
        slot: 'DINNER',
      });
      expect(plan.items.at(-1).date).toBe(addDays('2027-03-01', days - 1));
    },
  );
  test('respeta el intervalo mínimo de repetición', () => {
    const plan = generatePlan(input({ days: 30 }));
    const last = new Map();
    for (const item of plan.items) {
      const day = daysBetween('2027-03-01', item.date);
      const previous = last.get(item.candidate.recipeId);
      if (previous !== undefined)
        expect(day - previous).toBeGreaterThanOrEqual(7);
      last.set(item.candidate.recipeId, day);
    }
  });
  test('AC-025: sin candidatos suficientes deja huecos explícitos sin relajar el intervalo', () => {
    const plan = generatePlan(
      input({ candidates: input().candidates.slice(0, 5) }),
    );
    const filled = plan.items.filter((i) => i.status === 'PLANNED');
    const gaps = plan.items.filter((i) => i.status === 'UNFILLED');
    expect(filled).toHaveLength(5);
    expect(gaps).toHaveLength(9);
    expect(new Set(gaps.map((g) => g.reason))).toEqual(
      new Set(['REPEAT_INTERVAL']),
    );
    const empty = generatePlan(input({ candidates: [] }));
    expect(empty.items.every((i) => i.reason === 'NO_ELIGIBLE_RECIPES')).toBe(
      true,
    );
  });
  test('misma entrada y semilla reproducen la misma salida', () => {
    const a = generatePlan(input({ days: 14 }));
    const b = generatePlan(input({ days: 14 }));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const other = generatePlan(input({ days: 14, seed: 8 }));
    expect(other.items.map((i) => i.candidate?.recipeId)).not.toEqual(
      a.items.map((i) => i.candidate?.recipeId),
    );
  });
  test('un favorito con evidencia gana el turno cuando el resto empata', () => {
    const candidates = input().candidates.map((c) =>
      c.recipeId === 'r13' ? { ...c, favorite: true } : c,
    );
    const plan = generatePlan(input({ candidates }));
    expect(plan.items[0].candidate.recipeId).toBe('r13');
    expect(plan.items[0].scores.taste).toBeGreaterThan(
      plan.items[1].scores.taste,
    );
  });
});
