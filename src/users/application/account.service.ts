import type {
  AuthAdmin,
  Identity,
  Role,
} from '../../auth/application/identity.js';
import { AccessDenied, NotFound, RuleViolation } from '../../shared/errors.js';

export interface Profile {
  id: string;
  role: Role;
  timeZone: string;
  createdAt: Date;
  onboardingCompleted: boolean;
  hasNutritionGoals: boolean;
}
export interface AccountStore {
  profile(userId: string): Promise<Profile | null>;
  updateTimeZone(userId: string, timeZone: string): Promise<void>;
  /** Todos los datos personales del titular, sin datos de otras personas. */
  exportData(userId: string): Promise<Record<string, unknown>>;
  /**
   * En una transacción registra la solicitud, audita y elimina la fila del usuario
   * con sus datos en cascada. Devuelve false si el usuario no existía.
   */
  beginDeletion(userId: string, now: Date): Promise<boolean>;
  deletionPending(userId: string): Promise<boolean>;
  recordPurge(
    userId: string,
    result: 'ok' | 'failed',
    now: Date,
  ): Promise<void>;
  pendingDeletions(limit: number): Promise<string[]>;
}
export type DeletionStatus = 'COMPLETED' | 'PENDING';
/** Ventana de autenticación reciente exigida para eliminar la cuenta. */
export const FRESH_AUTH_SECONDS = 600;

export function assertTimeZone(value: string): string {
  try {
    new Intl.DateTimeFormat('es-AR', { timeZone: value });
  } catch {
    throw new RuleViolation(
      'INVALID_TIME_ZONE',
      'La zona horaria no es válida.',
    );
  }
  if (!value.includes('/') && value !== 'UTC')
    throw new RuleViolation(
      'INVALID_TIME_ZONE',
      'La zona horaria no es válida.',
    );
  return value;
}

export class AccountService {
  constructor(
    private readonly store: AccountStore,
    private readonly auth: AuthAdmin,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async profile(userId: string): Promise<Profile> {
    const profile = await this.store.profile(userId);
    if (!profile) throw new NotFound('NOT_FOUND', 'No encontramos tu cuenta.');
    return profile;
  }
  async updateTimeZone(userId: string, timeZone: string): Promise<Profile> {
    await this.store.updateTimeZone(userId, assertTimeZone(timeZone));
    return this.profile(userId);
  }
  exportData(userId: string) {
    return this.store.exportData(userId);
  }

  /**
   * Bloquea el acceso de inmediato y purga Auth. Si Auth falla, la purga queda
   * pendiente y se reintenta con la misma operación o con `accounts:purge`.
   */
  async delete(identity: Identity): Promise<DeletionStatus> {
    const now = this.clock();
    if (
      identity.authenticatedAt === null ||
      now.getTime() / 1000 - identity.authenticatedAt > FRESH_AUTH_SECONDS
    )
      throw new AccessDenied(
        'REAUTHENTICATION_REQUIRED',
        'Por seguridad, volvé a ingresar con Google antes de eliminar tu cuenta.',
      );
    const existed = await this.store.beginDeletion(identity.subject, now);
    if (!existed && !(await this.store.deletionPending(identity.subject)))
      throw new NotFound('NOT_FOUND', 'No encontramos tu cuenta.');
    return this.purge(identity.subject);
  }

  async purgePending(
    limit = 50,
  ): Promise<{ completed: number; pending: number }> {
    let completed = 0;
    const subjects = await this.store.pendingDeletions(limit);
    for (const subject of subjects)
      if ((await this.purge(subject)) === 'COMPLETED') completed++;
    return { completed, pending: subjects.length - completed };
  }

  private async purge(subject: string): Promise<DeletionStatus> {
    try {
      await this.auth.deleteUser(subject);
    } catch {
      await this.store.recordPurge(subject, 'failed', this.clock());
      return 'PENDING';
    }
    await this.store.recordPurge(subject, 'ok', this.clock());
    return 'COMPLETED';
  }
}
