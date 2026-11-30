import { AccessDenied, Conflict, RuleViolation } from '../../shared/errors.js';

/**
 * Límites comerciales de un plan. Los límites técnicos (tamaño de cuerpo, tasa,
 * duraciones admitidas, presupuesto de IA) no forman parte: aplican a todas las cuentas.
 */
export interface Entitlements {
  /** Días máximos de un menú (7, 14 o 30). */
  maxPlanDays: number;
  /** Recetas privadas vigentes que puede tener la persona. */
  maxPrivateRecipes: number;
  /** Copiar un menú a otra fecha. */
  planCopies: boolean;
}
export interface PlanRecord {
  code: string;
  version: number;
  name: string;
  public: boolean;
  position: number;
  entitlements: Entitlements;
  /** Sólo para la beta: fin de la excepción comercial. */
  availableUntil: Date | null;
}
export type AssignmentSource = 'SIMULATED' | 'ADMIN';
export interface AssignmentRecord {
  userId: string;
  planCode: string;
  planVersion: number;
  source: AssignmentSource;
  actorId: string | null;
  startsAt: Date;
}
export interface Resolution {
  plan: PlanRecord;
  /** DEFAULT: sin asignación vigente, se aplica Free. */
  source: 'DEFAULT' | AssignmentSource;
  since: Date | null;
  beta: { active: boolean; until: Date | null };
  /** BETA si la excepción amplía algún límite del plan. */
  effectiveFrom: 'PLAN' | 'BETA';
  effective: Entitlements;
}

export const FREE = 'FREE';
export const BETA = 'BETA';

const isCount = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** Valida la configuración guardada. Una fila inválida es un error de despliegue. */
export function parseEntitlements(raw: unknown): Entitlements {
  const value = (raw ?? {}) as Record<string, unknown>;
  if (
    !isCount(value.maxPlanDays, 30) ||
    !isCount(value.maxPrivateRecipes, 10_000) ||
    typeof value.planCopies !== 'boolean'
  )
    throw new Error('Configuración de plan inválida.');
  return {
    maxPlanDays: value.maxPlanDays,
    maxPrivateRecipes: value.maxPrivateRecipes,
    planCopies: value.planCopies,
  };
}

/** Última versión de cada código, en el orden de presentación. */
export function latestVersions(plans: PlanRecord[]): PlanRecord[] {
  const latest = new Map<string, PlanRecord>();
  for (const p of plans) {
    const seen = latest.get(p.code);
    if (!seen || p.version > seen.version) latest.set(p.code, p);
  }
  return [...latest.values()].sort(
    (a, b) => a.position - b.position || a.code.localeCompare(b.code),
  );
}

/** La excepción de beta sólo amplía: nunca reduce lo que el plan ya permite. */
function widen(a: Entitlements, b: Entitlements): Entitlements {
  return {
    maxPlanDays: Math.max(a.maxPlanDays, b.maxPlanDays),
    maxPrivateRecipes: Math.max(a.maxPrivateRecipes, b.maxPrivateRecipes),
    planCopies: a.planCopies || b.planCopies,
  };
}
const same = (a: Entitlements, b: Entitlements) =>
  a.maxPlanDays === b.maxPlanDays &&
  a.maxPrivateRecipes === b.maxPrivateRecipes &&
  a.planCopies === b.planCopies;

/**
 * Plan efectivo de una persona: su asignación vigente o Free, ampliado por la beta
 * mientras la persona entró con invitación y la beta sigue disponible (AC-016).
 */
export function resolve(input: {
  plans: PlanRecord[];
  assignment: AssignmentRecord | null;
  betaMember: boolean;
  now: Date;
}): Resolution {
  const byKey = new Map(input.plans.map((p) => [p.code + '@' + p.version, p]));
  const latest = latestVersions(input.plans);
  const free = latest.find((p) => p.code === FREE);
  if (!free) throw new Error('Falta el plan Free.');
  const assigned = input.assignment
    ? byKey.get(input.assignment.planCode + '@' + input.assignment.planVersion)
    : undefined;
  const plan = assigned ?? free;
  const betaPlan = latest.find((p) => p.code === BETA);
  const betaActive = Boolean(
    input.betaMember &&
    betaPlan &&
    (betaPlan.availableUntil === null || input.now < betaPlan.availableUntil),
  );
  const effective =
    betaActive && betaPlan
      ? widen(plan.entitlements, betaPlan.entitlements)
      : plan.entitlements;
  return {
    plan,
    source: assigned && input.assignment ? input.assignment.source : 'DEFAULT',
    since: assigned && input.assignment ? input.assignment.startsAt : null,
    beta: { active: betaActive, until: betaPlan?.availableUntil ?? null },
    effectiveFrom: same(effective, plan.entitlements) ? 'PLAN' : 'BETA',
    effective,
  };
}

/** Plan elegible para simular o asignar: público y en su última versión. */
export function assignable(plans: PlanRecord[], code: string): PlanRecord {
  const plan = latestVersions(plans).find((p) => p.code === code);
  if (!plan || !plan.public)
    throw new RuleViolation(
      'PLAN_NOT_AVAILABLE',
      'Ese plan no está disponible.',
    );
  return plan;
}

/** La persona no puede deshacer por simulación un plan asignado por administración. */
export function assertSimulable(current: AssignmentRecord | null) {
  if (current?.source === 'ADMIN')
    throw new Conflict(
      'ASSIGNED_BY_ADMIN',
      'Tu plan lo asignó administración. Pedí el cambio por ese medio.',
    );
}

const upgrade = (message: string) =>
  new AccessDenied('PLAN_UPGRADE_REQUIRED', message);

export function assertPlanDays(e: Entitlements, days: number) {
  if (days > e.maxPlanDays)
    throw upgrade(
      `Tu plan permite menús de hasta ${e.maxPlanDays} días. Probá Premium para planificar más.`,
    );
}
export function assertPlanCopies(e: Entitlements) {
  if (!e.planCopies)
    throw upgrade('Copiar un menú a otra fecha es parte de Premium.');
}
export function assertPrivateRecipes(e: Entitlements, current: number) {
  if (current >= e.maxPrivateRecipes)
    throw upgrade(
      `Tu plan permite hasta ${e.maxPrivateRecipes} recetas propias. Borrá alguna o probá Premium.`,
    );
}
