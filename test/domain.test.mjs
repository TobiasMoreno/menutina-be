import { describe, expect, test } from '@jest/globals';
import {
  assertAdmits,
  expiry,
  invitationStatus,
  normalizeEmail,
} from '../dist/invitations/domain/invitation.js';
import {
  decodeCursor,
  encodeCursor,
} from '../dist/invitations/application/invitations.service.js';
import {
  normalizePreferences,
  normalizedWeights,
  restrictionsChanged,
  restrictionsOf,
} from '../dist/preferences/domain/preferences.js';
import {
  energyConsistency,
  mealTargets,
  validateGoals,
} from '../dist/nutrition/domain/goals.js';
import {
  ESTIMATION_ENABLED,
  restingEnergyMifflin,
} from '../dist/nutrition/domain/estimation.js';
import { assertTimeZone } from '../dist/users/application/account.service.js';

const now = new Date('2026-11-28T12:00:00Z');
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  throw new Error('Se esperaba un error de regla.');
};

describe('invitaciones', () => {
  test('normaliza el email y rechaza formatos inválidos', () => {
    expect(normalizeEmail('  Ana.Perez@Example.COM ')).toBe(
      'ana.perez@example.com',
    );
    expect(code(() => normalizeEmail('sin-arroba'))).toBe('INVALID_EMAIL');
  });
  test('sólo una invitación pendiente y vigente admite', () => {
    const base = { revokedAt: null, consumedAt: null };
    const future = { ...base, expiresAt: new Date('2026-12-01T00:00:00Z') };
    expect(() => assertAdmits(future, now)).not.toThrow();
    expect(code(() => assertAdmits(null, now))).toBe('INVITATION_REQUIRED');
    expect(
      code(() =>
        assertAdmits(
          { ...base, expiresAt: new Date('2026-11-28T12:00:00Z') },
          now,
        ),
      ),
    ).toBe('INVITATION_EXPIRED');
    expect(code(() => assertAdmits({ ...future, revokedAt: now }, now))).toBe(
      'INVITATION_REQUIRED',
    );
    expect(code(() => assertAdmits({ ...future, consumedAt: now }, now))).toBe(
      'INVITATION_REQUIRED',
    );
    expect(invitationStatus({ ...future, revokedAt: now }, now)).toBe(
      'REVOKED',
    );
  });
  test('la vigencia se limita a 1–60 días', () => {
    expect(expiry(now, 14).toISOString()).toBe('2026-12-12T12:00:00.000Z');
    expect(code(() => expiry(now, 0))).toBe('INVALID_EXPIRY');
    expect(code(() => expiry(now, 61))).toBe('INVALID_EXPIRY');
  });
  test('el cursor es opaco, reversible y validado', () => {
    const cursor = {
      createdAt: now,
      id: '9324b542-01ba-40e2-9c3f-77a35f8577be',
    };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(code(() => decodeCursor('basura'))).toBe('INVALID_CURSOR');
  });
});

const prefs = (overrides = {}) => ({
  people: 2,
  diet: 'OMNIVORE',
  minRepeatDays: 7,
  preset: 'BALANCED',
  ingredients: [
    { ingredientId: 'papa', kind: 'FAVORITE' },
    { ingredientId: 'morron-rojo', kind: 'REJECTED' },
  ],
  restrictions: [{ allergen: 'mani', kind: 'ALLERGY' }],
  groupFrequencies: [{ group: 'pescado', perWeek: 2 }],
  ...overrides,
});

describe('preferencias y restricciones', () => {
  test('completa pesos del preset y ordena selecciones', () => {
    const p = normalizePreferences(prefs({ preset: 'FITNESS' }));
    expect(p.weights).toEqual({ taste: 1, nutrition: 3, shopping: 1 });
    expect(p.ingredients.map((i) => i.ingredientId)).toEqual([
      'morron-rojo',
      'papa',
    ]);
  });
  test('un ingrediente no puede ser favorito y rechazado a la vez', () => {
    expect(
      code(() =>
        normalizePreferences(
          prefs({
            ingredients: [
              { ingredientId: 'papa', kind: 'FAVORITE' },
              { ingredientId: 'papa', kind: 'REJECTED' },
            ],
          }),
        ),
      ),
    ).toBe('CONTRADICTORY_INGREDIENTS');
  });
  test.each([
    [{ people: 0 }, 'INVALID_PEOPLE'],
    [{ people: 13 }, 'INVALID_PEOPLE'],
    [{ minRepeatDays: 31 }, 'INVALID_REPEAT'],
    [
      {
        restrictions: [
          { allergen: 'mani', kind: 'ALLERGY' },
          { allergen: 'mani', kind: 'INTOLERANCE' },
        ],
      },
      'DUPLICATED_RESTRICTION',
    ],
    [
      {
        groupFrequencies: [
          { group: 'pollo', perWeek: 10 },
          { group: 'pescado', perWeek: 5 },
        ],
      },
      'FREQUENCIES_EXCEED_WEEK',
    ],
    [{ preset: 'CUSTOM' }, 'INVALID_WEIGHTS'],
    [
      { preset: 'CUSTOM', weights: { taste: 0, nutrition: 0, shopping: 0 } },
      'INVALID_WEIGHTS',
    ],
    [
      { preset: 'CUSTOM', weights: { taste: 11, nutrition: 1, shopping: 1 } },
      'INVALID_WEIGHTS',
    ],
    [
      {
        preset: 'CUSTOM',
        weights: { taste: 1.0001, nutrition: 1, shopping: 1 },
      },
      'INVALID_WEIGHTS',
    ],
    [
      { weights: { taste: 1, nutrition: 1, shopping: 1 } },
      'WEIGHTS_WITH_PRESET',
    ],
  ])('rechaza %j', (overrides, expected) => {
    expect(code(() => normalizePreferences(prefs(overrides)))).toBe(expected);
  });
  test('normaliza pesos y omite nutrición sin objetivo', () => {
    expect(
      normalizedWeights({ taste: 1, nutrition: 3, shopping: 1 }, true),
    ).toEqual({
      taste: 0.2,
      nutrition: 0.6,
      shopping: 0.2,
    });
    expect(
      normalizedWeights({ taste: 1, nutrition: 3, shopping: 1 }, false),
    ).toEqual({
      taste: 0.5,
      nutrition: 0,
      shopping: 0.5,
    });
  });
  test('sólo alimentación, rechazados y alergias cambian las restricciones', () => {
    const before = restrictionsOf(normalizePreferences(prefs()));
    const sameTaste = restrictionsOf(
      normalizePreferences(
        prefs({
          people: 4,
          ingredients: [
            { ingredientId: 'morron-rojo', kind: 'REJECTED' },
            { ingredientId: 'zapallo', kind: 'FAVORITE' },
          ],
        }),
      ),
    );
    expect(restrictionsChanged(before, sameTaste)).toBe(false);
    for (const change of [
      { diet: 'VEGAN' },
      { ingredients: [] },
      { restrictions: [{ allergen: 'mani', kind: 'INTOLERANCE' }] },
      { restrictions: [] },
    ])
      expect(
        restrictionsChanged(
          before,
          restrictionsOf(normalizePreferences(prefs(change))),
        ),
      ).toBe(true);
  });
});

const goals = (overrides = {}) => ({
  kcal: 2000,
  proteinG: null,
  carbsG: null,
  fatG: null,
  coveragePct: 60,
  lunchSharePct: 50,
  ...overrides,
});
describe('objetivos manuales', () => {
  test('2000 kcal × 60% × 50% = 600 kcal por persona y turno', () => {
    const targets = mealTargets(goals());
    expect(targets.lunch.kcal).toBe('600');
    expect(targets.dinner.kcal).toBe('600');
    expect(targets.lunch.proteinG).toBeNull();
  });
  test('reparte exacto sin redondear y la cena recibe el resto', () => {
    const targets = mealTargets(
      goals({ kcal: 2001, proteinG: 120.5, lunchSharePct: 33 }),
    );
    expect(targets.lunch.kcal).toBe('396.198');
    expect(targets.dinner.kcal).toBe('804.402');
    expect(targets.lunch.proteinG).toBe('23.859');
    expect(targets.dinner.proteinG).toBe('48.441');
  });
  test.each([
    [goals({ kcal: null }), 'EMPTY_GOALS'],
    [goals({ kcal: 900 }), 'GOAL_OUT_OF_RANGE'],
    [goals({ kcal: 2000.5 }), 'GOAL_OUT_OF_RANGE'],
    [goals({ proteinG: 10.25 }), 'GOAL_OUT_OF_RANGE'],
    [goals({ coveragePct: 0 }), 'INVALID_DISTRIBUTION'],
    [goals({ lunchSharePct: 100 }), 'INVALID_DISTRIBUTION'],
  ])('rechaza objetivos inválidos o extremos %#', (input, expected) => {
    expect(code(() => validateGoals(input))).toBe(expected);
  });
  test('informa la incoherencia entre calorías y macros sin bloquear', () => {
    expect(energyConsistency(goals())).toBeNull();
    const energy = energyConsistency(
      goals({ proteinG: 100, carbsG: 250, fatG: 60 }),
    );
    expect(energy).toEqual({
      macroKcal: 1940,
      deviationPct: -3,
      consistent: true,
    });
    expect(
      energyConsistency(goals({ proteinG: 50, carbsG: 100, fatG: 20 }))
        .consistent,
    ).toBe(false);
  });
});

describe('estimación automática (deshabilitada)', () => {
  test('permanece deshabilitada hasta la revisión profesional', () => {
    expect(ESTIMATION_ENABLED).toBe(false);
  });
  test('aplica Mifflin–St Jeor dentro de la población adulta', () => {
    expect(
      restingEnergyMifflin({
        ageYears: 30,
        weightKg: 70,
        heightCm: 175,
        group: 'MALE',
      }),
    ).toBe(1648.75);
    expect(
      restingEnergyMifflin({
        ageYears: 30,
        weightKg: 60,
        heightCm: 165,
        group: 'FEMALE',
      }),
    ).toBe(1320.25);
  });
  test.each([
    { ageYears: 17, weightKg: 60, heightCm: 165 },
    { ageYears: 79, weightKg: 60, heightCm: 165 },
    { ageYears: 30, weightKg: 30, heightCm: 165 },
    { ageYears: 30, weightKg: 60, heightCm: 230 },
  ])('excluye fuera de población %j', (input) => {
    expect(
      code(() => restingEnergyMifflin({ ...input, group: 'FEMALE' })),
    ).toBe('OUT_OF_POPULATION');
  });
});

test('valida zonas horarias IANA', () => {
  expect(assertTimeZone('America/Argentina/Cordoba')).toBe(
    'America/Argentina/Cordoba',
  );
  expect(code(() => assertTimeZone('Marte/Olimpo'))).toBe('INVALID_TIME_ZONE');
  expect(code(() => assertTimeZone('EST'))).toBe('INVALID_TIME_ZONE');
});
