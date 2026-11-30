import { NotFound, RuleViolation } from '../../shared/errors.js';
import { decodeKeys, encodeKeys } from '../../shared/cursor.js';
import {
  assertSimulable,
  assignable,
  latestVersions,
  resolve,
  type AssignmentRecord,
  type AssignmentSource,
  type Entitlements,
  type PlanRecord,
} from '../domain/entitlements.js';

/** Lo que otros módulos necesitan para aplicar los límites comerciales. */
export interface EntitlementGate {
  entitlements(userId: string): Promise<Entitlements>;
}
export interface AssignmentChange {
  source: AssignmentSource;
  actorId: string;
  /** Recibe la asignación vigente bloqueada; devuelve el plan nuevo o null para volver a Free. */
  decide: (
    current: AssignmentRecord | null,
  ) => { code: string; version: number } | null;
}
export interface SubscriptionStore {
  plans(): Promise<PlanRecord[]>;
  /** Asignación vigente y si la persona entró con invitación de beta. */
  current(userId: string): Promise<{
    assignment: AssignmentRecord | null;
    betaMember: boolean;
  } | null>;
  /**
   * Cierra la vigente y abre la nueva en una transacción con la fila de la persona
   * bloqueada. Si el plan no cambia no escribe. null si la persona no existe.
   */
  change(
    userId: string,
    change: AssignmentChange,
    now: Date,
  ): Promise<{ changed: boolean } | null>;
  listCurrent(
    limit: number,
    after: [string, string] | null,
  ): Promise<AssignmentRecord[]>;
}

const userNotFound = () =>
  new NotFound('USER_NOT_FOUND', 'No encontramos a esa persona.');

/** Planes comerciales simulados, sin cobros (F8.3/F8.4). */
export class SubscriptionsService implements EntitlementGate {
  constructor(
    private readonly store: SubscriptionStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Planes públicos para comparar, en su última versión. */
  async catalog() {
    return latestVersions(await this.store.plans()).filter((p) => p.public);
  }

  async current(userId: string) {
    const [plans, state] = await Promise.all([
      this.store.plans(),
      this.store.current(userId),
    ]);
    if (!state) throw userNotFound();
    return resolve({ plans, ...state, now: this.clock() });
  }

  async entitlements(userId: string): Promise<Entitlements> {
    return (await this.current(userId)).effective;
  }

  /** La persona cambia su propio plan simulado. Nunca toca roles ni cobra. */
  async simulate(userId: string, code: string) {
    const target = assignable(await this.store.plans(), code);
    const result = await this.store.change(
      userId,
      {
        source: 'SIMULATED',
        actorId: userId,
        decide: (current) => {
          assertSimulable(current);
          return { code: target.code, version: target.version };
        },
      },
      this.clock(),
    );
    if (!result) throw userNotFound();
    return { changed: result.changed, ...(await this.current(userId)) };
  }

  /** Administración asigna un plan público o, con null, devuelve a Free. */
  async assign(actorId: string, userId: string, code: string | null) {
    const target = code ? assignable(await this.store.plans(), code) : null;
    const result = await this.store.change(
      userId,
      {
        source: 'ADMIN',
        actorId,
        decide: () =>
          target ? { code: target.code, version: target.version } : null,
      },
      this.clock(),
    );
    if (!result) throw userNotFound();
    return { changed: result.changed, ...(await this.current(userId)) };
  }

  async list(limit: number, cursor: string | undefined) {
    const after = decodeKeys(cursor, 2) as [string, string] | null;
    if (
      after &&
      (Number.isNaN(new Date(after[0]).getTime()) ||
        !/^[0-9a-f-]{36}$/i.test(after[1]))
    )
      throw new RuleViolation('INVALID_CURSOR', 'El cursor no es válido.');
    const rows = await this.store.listCurrent(limit + 1, after);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? encodeKeys([last.startsAt.toISOString(), last.userId])
          : null,
    };
  }
}
