import { describe, expect, test } from '@jest/globals';
import {
  assertPlanCopies,
  assertPlanDays,
  assertPrivateRecipes,
  assertSimulable,
  assignable,
  latestVersions,
  parseEntitlements,
  resolve,
} from '../dist/subscriptions/domain/entitlements.js';

const plan = (code, version, entitlements, extra = {}) => ({
  code,
  version,
  name: code,
  public: code !== 'BETA',
  position: { FREE: 0, PREMIUM: 1, BETA: 2 }[code],
  entitlements,
  availableUntil: null,
  ...extra,
});
const free = { maxPlanDays: 7, maxPrivateRecipes: 15, planCopies: false };
const premium = { maxPlanDays: 30, maxPrivateRecipes: 200, planCopies: true };
const plans = [
  plan('FREE', 1, free),
  plan('PREMIUM', 1, premium),
  plan('BETA', 1, premium),
];
const now = new Date('2027-03-01T12:00:00Z');
const assignment = (planCode, source = 'SIMULATED', planVersion = 1) => ({
  userId: 'u',
  planCode,
  planVersion,
  source,
  actorId: 'u',
  startsAt: now,
});

describe('configuración versionada (F8.3)', () => {
  test('valida la forma de los límites guardados', () => {
    expect(parseEntitlements(free)).toEqual(free);
    for (const bad of [
      null,
      { ...free, maxPlanDays: 31 },
      { ...free, maxPrivateRecipes: -1 },
      { ...free, planCopies: 'sí' },
      { maxPlanDays: 7 },
    ])
      expect(() => parseEntitlements(bad)).toThrow('Configuración');
  });

  test('cada código usa su última versión, en orden de presentación', () => {
    const v2 = plan('FREE', 2, { ...free, maxPrivateRecipes: 20 });
    expect(
      latestVersions([...plans, v2]).map((p) => [p.code, p.version]),
    ).toEqual([
      ['FREE', 2],
      ['PREMIUM', 1],
      ['BETA', 1],
    ]);
  });
});

describe('plan efectivo y excepción de beta (AC-016)', () => {
  test('sin asignación rige Free; con invitación la beta habilita todo', () => {
    const beta = resolve({ plans, assignment: null, betaMember: true, now });
    expect(beta).toMatchObject({
      source: 'DEFAULT',
      beta: { active: true, until: null },
      effectiveFrom: 'BETA',
      effective: premium,
    });
    expect(beta.plan.code).toBe('FREE');
    const outside = resolve({
      plans,
      assignment: null,
      betaMember: false,
      now,
    });
    expect(outside).toMatchObject({ effectiveFrom: 'PLAN', effective: free });
  });

  test('al vencer la beta vuelve el plan asignado', () => {
    const ended = plans.map((p) =>
      p.code === 'BETA' ? { ...p, availableUntil: now } : p,
    );
    expect(
      resolve({ plans: ended, assignment: null, betaMember: true, now }),
    ).toMatchObject({
      beta: { active: false, until: now },
      effective: free,
    });
    expect(
      resolve({
        plans: ended,
        assignment: assignment('PREMIUM'),
        betaMember: true,
        now,
      }),
    ).toMatchObject({ source: 'SIMULATED', effective: premium });
  });

  test('la beta sólo amplía: nunca reduce lo que el plan permite', () => {
    const small = plans.map((p) =>
      p.code === 'BETA'
        ? { ...p, entitlements: { ...free, maxPlanDays: 14 } }
        : p,
    );
    expect(
      resolve({
        plans: small,
        assignment: assignment('PREMIUM', 'ADMIN'),
        betaMember: true,
        now,
      }),
    ).toMatchObject({ effectiveFrom: 'PLAN', effective: premium });
  });

  test('la asignación conserva la versión con la que se hizo', () => {
    const v2 = plan('PREMIUM', 2, { ...premium, maxPrivateRecipes: 500 });
    const r = resolve({
      plans: [...plans, v2],
      assignment: assignment('PREMIUM'),
      betaMember: false,
      now,
    });
    expect(r.plan.version).toBe(1);
    expect(r.effective.maxPrivateRecipes).toBe(200);
  });
});

describe('simular y asignar (F8.4)', () => {
  test('sólo planes públicos en su versión vigente', () => {
    expect(assignable(plans, 'PREMIUM').version).toBe(1);
    for (const code of ['BETA', 'GOLD'])
      expect(() => assignable(plans, code)).toThrow(
        expect.objectContaining({ code: 'PLAN_NOT_AVAILABLE' }),
      );
  });

  test('la persona no deshace un plan asignado por administración', () => {
    expect(() => assertSimulable(null)).not.toThrow();
    expect(() => assertSimulable(assignment('FREE'))).not.toThrow();
    expect(() => assertSimulable(assignment('PREMIUM', 'ADMIN'))).toThrow(
      expect.objectContaining({ code: 'ASSIGNED_BY_ADMIN' }),
    );
  });

  test('los límites comerciales piden Premium con un mensaje claro', () => {
    const denied = expect.objectContaining({ code: 'PLAN_UPGRADE_REQUIRED' });
    expect(() => assertPlanDays(free, 7)).not.toThrow();
    expect(() => assertPlanDays(free, 14)).toThrow(denied);
    expect(() => assertPlanDays(free, 14)).toThrow('hasta 7 días');
    expect(() => assertPlanCopies(free)).toThrow(denied);
    expect(() => assertPlanCopies(premium)).not.toThrow();
    expect(() => assertPrivateRecipes(free, 14)).not.toThrow();
    expect(() => assertPrivateRecipes(free, 15)).toThrow(denied);
  });
});
