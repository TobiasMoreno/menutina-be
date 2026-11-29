import type {
  AuthAdmin,
  Member,
  Role,
} from '../../auth/application/identity.js';
import { AccessDenied, RuleViolation } from '../../shared/errors.js';
import {
  assertAdmits,
  expiry,
  invitationRequired,
  invitationStatus,
  normalizeEmail,
  type InvitationState,
  type InvitationStatus,
} from '../domain/invitation.js';

export interface InvitationRecord extends InvitationState {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
}
type Cursor = { createdAt: Date; id: string };
export interface InvitationStore {
  findMember(subject: string): Promise<Member | null>;
  deletionPending(subject: string): Promise<boolean>;
  admit(
    subject: string,
    email: string,
    now: Date,
    check: (invitation: InvitationState | null) => void,
  ): Promise<Member>;
  create(
    actorId: string,
    input: { email: string; role: Role; expiresAt: Date },
  ): Promise<InvitationRecord>;
  list(
    limit: number,
    after: Cursor | null,
  ): Promise<{ items: InvitationRecord[]; next: Cursor | null }>;
  revoke(actorId: string, id: string, now: Date): Promise<InvitationRecord>;
}
export type InvitationView = InvitationRecord & { status: InvitationStatus };

export function encodeCursor(cursor: Cursor | null): string | null {
  return cursor
    ? Buffer.from(cursor.createdAt.toISOString() + '|' + cursor.id).toString(
        'base64url',
      )
    : null;
}
export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  const [date, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(date ?? '');
  if (Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id ?? ''))
    throw new RuleViolation('INVALID_CURSOR', 'El cursor no es válido.');
  return { createdAt, id: id as string };
}

export class InvitationsService {
  constructor(
    private readonly store: InvitationStore,
    private readonly auth: AuthAdmin,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Admisión idempotente: vincula la identidad Google verificada con su invitación. */
  async admit(subject: string): Promise<Member> {
    const existing = await this.store.findMember(subject);
    if (existing) return existing;
    if (await this.store.deletionPending(subject))
      throw new AccessDenied(
        'ACCOUNT_DELETED',
        'Esta cuenta está siendo eliminada.',
      );
    const email = await this.auth.verifiedGoogleEmail(subject);
    if (!email) throw invitationRequired();
    const now = this.clock();
    return this.store.admit(subject, normalizeEmail(email), now, (inv) =>
      assertAdmits(inv, now),
    );
  }

  async create(
    actorId: string,
    input: { email: string; role: Role; expiresInDays: number },
  ): Promise<InvitationView> {
    const now = this.clock();
    const record = await this.store.create(actorId, {
      email: normalizeEmail(input.email),
      role: input.role,
      expiresAt: expiry(now, input.expiresInDays),
    });
    return this.view(record, now);
  }

  async list(limit: number, cursor: string | undefined) {
    const page = await this.store.list(limit, decodeCursor(cursor));
    const now = this.clock();
    return {
      items: page.items.map((r) => this.view(r, now)),
      nextCursor: encodeCursor(page.next),
    };
  }

  async revoke(actorId: string, id: string): Promise<InvitationView> {
    const now = this.clock();
    return this.view(await this.store.revoke(actorId, id, now), now);
  }

  private view(record: InvitationRecord, now: Date): InvitationView {
    return { ...record, status: invitationStatus(record, now) };
  }
}
