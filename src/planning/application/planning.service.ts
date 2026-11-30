import { createHash } from 'node:crypto';
import { Conflict, NotFound, RuleViolation } from '../../shared/errors.js';
import type { PreferencesService } from '../../preferences/application/preferences.service.js';
import type { GoalsService } from '../../nutrition/application/goals.service.js';
import { addDays, daysBetween, isCivilDate, today } from '../domain/dates.js';
import {
  exclusionReasons,
  summarizeExclusions,
  type ExclusionReason,
} from '../domain/eligibility.js';
import { ALGORITHM_VERSION } from '../domain/scoring.js';
import { PLAN_DAYS, generatePlan } from '../domain/generator.js';
import { CandidateBuilder, loadContext } from './context.js';
import type { NewPlan, PlanStore, StoredItem } from './ports.js';
import type { EntitlementGate } from '../../subscriptions/application/subscriptions.service.js';
import {
  assertPlanCopies,
  assertPlanDays,
} from '../../subscriptions/domain/entitlements.js';

export interface PlanRequest {
  startDate: string;
  days: number;
  people?: number;
  preferencesRevision: number;
  seed?: number;
}
export interface DuplicateRequest {
  startDate: string;
  preferencesRevision: number;
}

/** Fecha de inicio admitida: desde hoy en la zona del perfil hasta 60 días después. */
export const MAX_START_AHEAD_DAYS = 60;
/** Tope técnico de versiones evaluadas por generación. */
export const MAX_CANDIDATES = 1000;

export const planNotFound = () =>
  new NotFound('PLAN_NOT_FOUND', 'No encontramos el plan.');
const staleConflict = () =>
  new Conflict(
    'REVISION_CONFLICT',
    'Tus preferencias cambiaron. Recargá antes de continuar.',
  );
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const round = (x: number) => Math.round(x * 10_000) / 10_000;

/** Crea planes: generación (F4.3) y copia revalidada (F6.4). Ambas son idempotentes. */
export class PlanningService {
  constructor(
    private readonly store: PlanStore,
    private readonly builder: CandidateBuilder,
    private readonly preferences: PreferencesService,
    private readonly goals: GoalsService,
    private readonly entitlements: EntitlementGate,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Genera y guarda una propuesta. La selección corre fuera de la transacción;
   * al guardar se revalida la revisión de preferencias.
   */
  async generate(userId: string, request: PlanRequest, key: string) {
    const requestHash = hash([
      'generate',
      request.startDate,
      request.days,
      request.people ?? null,
      request.preferencesRevision,
      request.seed ?? null,
    ]);
    const previous = await this.replay(userId, key, requestHash);
    if (previous) return previous;

    const ctx = await loadContext(this.preferences, this.goals, userId);
    if (ctx.prefs.revision !== request.preferencesRevision)
      throw staleConflict();
    if (!(PLAN_DAYS as readonly number[]).includes(request.days))
      throw new RuleViolation('INVALID_DAYS', 'El menú dura 7, 14 o 30 días.');
    assertPlanDays(await this.entitlements.entitlements(userId), request.days);
    await this.assertStart(userId, request.startDate);
    const people = request.people ?? ctx.prefs.people;
    if (!Number.isInteger(people) || people < 1 || people > 12)
      throw new RuleViolation(
        'INVALID_PEOPLE',
        'Indicá entre 1 y 12 personas.',
      );

    const candidates = await this.builder.build(
      await this.builder.reader.accessibleVersions(userId),
    );
    const reasons = candidates.map((c) =>
      exclusionReasons(c, ctx.restrictions),
    );
    const seed =
      request.seed ??
      createHash('sha256').update(key).digest().readUInt32BE(0) >>> 1;
    const { items } = generatePlan({
      startDate: request.startDate,
      days: request.days,
      candidates: candidates.filter((_, i) => reasons[i]?.length === 0),
      weights: ctx.weights,
      targets: ctx.targets,
      frequencies: ctx.frequencies,
      favoriteIngredients: ctx.favoriteIngredients,
      minRepeatDays: ctx.prefs.minRepeatDays,
      seed,
    });
    return this.save(userId, key, requestHash, {
      startDate: request.startDate,
      days: request.days,
      people,
      preset: ctx.prefs.preset,
      weights: ctx.prefs.weights,
      seed,
      algorithmVersion: ALGORITHM_VERSION,
      preferencesRevision: ctx.prefs.revision,
      restrictionsRevision: ctx.prefs.restrictionsRevision,
      idempotencyKey: key,
      requestHash,
      exclusions: summarizeExclusions(reasons),
      sourcePlanId: null,
      items: items.map((item): StoredItem =>
        item.status === 'PLANNED'
          ? {
              date: item.date,
              slot: item.slot,
              status: 'PLANNED',
              versionId: item.candidate.versionId,
              servings: people,
              reason: null,
              manual: false,
              score: {
                taste: round(item.scores.taste),
                nutrition:
                  item.scores.nutrition === null
                    ? null
                    : round(item.scores.nutrition),
                shopping: round(item.scores.shopping),
                total: round(item.scores.total),
                deviations: item.scores.deviations,
                unknown: item.scores.unknown,
              },
            }
          : {
              date: item.date,
              slot: item.slot,
              status: 'UNFILLED',
              versionId: null,
              servings: null,
              reason: item.reason,
              manual: false,
              score: null,
            },
      ),
    });
  }

  /**
   * Copia independiente de un plan propio desde otra fecha. Cada comida se revalida
   * con las restricciones actuales: lo incompatible queda sin asignar con motivo.
   */
  async duplicate(
    userId: string,
    sourceId: string,
    request: DuplicateRequest,
    key: string,
  ) {
    const requestHash = hash([
      'duplicate',
      sourceId,
      request.startDate,
      request.preferencesRevision,
    ]);
    const previous = await this.replay(userId, key, requestHash);
    if (previous) return previous;
    const source = await this.store.get(userId, sourceId);
    if (!source) throw planNotFound();
    const limits = await this.entitlements.entitlements(userId);
    assertPlanCopies(limits);
    assertPlanDays(limits, source.days);
    const ctx = await loadContext(this.preferences, this.goals, userId);
    if (ctx.prefs.revision !== request.preferencesRevision)
      throw staleConflict();
    await this.assertStart(userId, request.startDate);

    const versionIds = [
      ...new Set(
        source.items.flatMap((i) => (i.versionId ? [i.versionId] : [])),
      ),
    ];
    const candidates = await this.builder.build(
      await this.builder.reader.versionsById(userId, versionIds),
    );
    const reasonsOf = new Map(
      candidates.map((c) => [
        c.versionId,
        exclusionReasons(c, ctx.restrictions),
      ]),
    );
    const offset = daysBetween(source.startDate, request.startDate);
    const items = source.items.map((item): StoredItem => {
      const copy: StoredItem = {
        date: addDays(item.date, offset),
        slot: item.slot,
        status: item.status,
        versionId: item.versionId,
        servings: item.servings,
        reason: item.reason,
        score: item.score,
        manual: item.manual,
      };
      const reasons: ExclusionReason[] | undefined = item.versionId
        ? reasonsOf.get(item.versionId)
        : undefined;
      if (item.status === 'PLANNED' && (!reasons || reasons.length))
        return {
          ...copy,
          status: 'UNFILLED',
          versionId: null,
          servings: null,
          score: null,
          manual: false,
          reason: 'INCOMPATIBLE',
        };
      return copy;
    });
    const planned = source.items.filter((i) => i.status === 'PLANNED');
    return this.save(userId, key, requestHash, {
      startDate: request.startDate,
      days: source.days,
      people: source.people,
      preset: source.preset,
      weights: source.weights,
      seed: source.seed,
      algorithmVersion: source.algorithmVersion,
      preferencesRevision: ctx.prefs.revision,
      restrictionsRevision: ctx.prefs.restrictionsRevision,
      idempotencyKey: key,
      requestHash,
      exclusions: summarizeExclusions(
        planned.map((i) =>
          i.versionId
            ? (reasonsOf.get(i.versionId) ?? ['INCOMPLETE_RECIPE'])
            : [],
        ),
      ),
      sourcePlanId: source.id,
      items,
    });
  }

  private async save(
    userId: string,
    key: string,
    requestHash: string,
    plan: NewPlan,
  ): Promise<string> {
    const created = await this.store.create(userId, plan);
    if (created === 'STALE') throw staleConflict();
    if (created === 'DUPLICATE') {
      const raced = await this.replay(userId, key, requestHash);
      if (raced) return raced;
      throw new Conflict('IDEMPOTENCY_CONFLICT', 'La clave ya fue usada.');
    }
    return created.id;
  }

  /** Misma clave y misma solicitud devuelven el plan previo; otra solicitud es conflicto. */
  private async replay(userId: string, key: string, requestHash: string) {
    const found = await this.store.findByKey(userId, key);
    if (!found) return null;
    if (found.requestHash !== requestHash)
      throw new Conflict(
        'IDEMPOTENCY_CONFLICT',
        'Esa clave de idempotencia ya se usó con otra solicitud.',
      );
    return found.id;
  }

  private async assertStart(userId: string, startDate: string) {
    if (!isCivilDate(startDate))
      throw new RuleViolation(
        'INVALID_DATE',
        'La fecha de inicio no es válida.',
      );
    const now = today(this.clock(), await this.store.timeZone(userId));
    const ahead = daysBetween(now, startDate);
    if (ahead < 0 || ahead > MAX_START_AHEAD_DAYS)
      throw new RuleViolation(
        'DATE_OUT_OF_RANGE',
        'El menú empieza entre hoy y ' +
          addDays(now, MAX_START_AHEAD_DAYS).split('-').reverse().join('/') +
          '.',
      );
  }
}
