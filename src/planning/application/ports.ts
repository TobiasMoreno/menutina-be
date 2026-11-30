import type { Rational } from '../../shared/rational.js';
import type {
  Composition,
  FoodState,
  Nutrient,
  Unit,
} from '../../ingredients/domain/composition.js';
import type { Evidence } from '../../ingredients/domain/evidence.js';
import type { Preset, Weights } from '../../preferences/domain/preferences.js';
import type { ExclusionSummary } from '../domain/eligibility.js';
import type { ItemStatus } from '../domain/editing.js';
import type { Slot } from '../domain/scoring.js';

/** Versión de receta con sus líneas, tal como la lee la infraestructura. */
export interface CandidateVersion {
  versionId: string;
  recipeId: string;
  version: number;
  title: string;
  group: string;
  servings: number;
  favorite: boolean;
  lines: {
    ingredientId: string;
    name: string;
    quantity: Rational;
    unit: Unit;
    state: FoodState;
    available: boolean;
  }[];
}
export interface CandidateReader {
  /** Versiones que la persona puede elegir hoy: propias vigentes y publicadas. */
  accessibleVersions(userId: string): Promise<CandidateVersion[]>;
  /** Versiones por ID sin filtrar acceso: sirve para revalidar lo ya planificado. */
  versionsById(userId: string, ids: string[]): Promise<CandidateVersion[]>;
}
export interface PlanningCatalog {
  evidenceWithReach(
    groups: string[][],
  ): Promise<{ evidence: Evidence; reachable: string[] }[]>;
  compositions(ids: string[]): Promise<Map<string, Composition>>;
}

export type PlanStatus = 'PROPOSED' | 'ACTIVE' | 'ARCHIVED';
export interface StoredScore {
  taste: number;
  nutrition: number | null;
  shopping: number;
  total: number;
  deviations: Partial<Record<Nutrient, string | null>>;
  unknown: Nutrient[];
}
export interface StoredItem {
  date: string;
  slot: Slot;
  status: ItemStatus;
  versionId: string | null;
  servings: number | null;
  reason: string | null;
  score: StoredScore | null;
  manual: boolean;
}
export interface RawItem extends StoredItem {
  id: string;
  recipe: {
    recipeId: string;
    version: number;
    title: string;
    group: string;
  } | null;
}
export interface PlanSummary {
  id: string;
  status: PlanStatus;
  startDate: string;
  days: number;
  people: number;
  preset: Preset;
  weights: Weights;
  seed: number;
  algorithmVersion: string;
  preferencesRevision: number;
  restrictionsRevision: number;
  /** Resultado de la generación; los conteos vigentes se calculan al leer. */
  filledCount: number;
  unfilledCount: number;
  revision: number;
  createdAt: Date;
  activatedAt: Date | null;
  archivedAt: Date | null;
  sourcePlanId: string | null;
}
export interface RawPlan extends PlanSummary {
  exclusions: ExclusionSummary;
  items: RawItem[];
}
export interface NewPlan {
  startDate: string;
  days: number;
  people: number;
  preset: Preset;
  weights: Weights;
  seed: number;
  algorithmVersion: string;
  preferencesRevision: number;
  restrictionsRevision: number;
  idempotencyKey: string;
  requestHash: string;
  exclusions: ExclusionSummary;
  items: StoredItem[];
  sourcePlanId: string | null;
}
export type ItemChange = Pick<
  StoredItem,
  'status' | 'versionId' | 'servings' | 'reason' | 'score' | 'manual'
> & { itemId: string };
export interface PlanStore {
  timeZone(userId: string): Promise<string>;
  findByKey(
    userId: string,
    key: string,
  ): Promise<{ id: string; requestHash: string } | null>;
  /** STALE si las preferencias cambiaron; DUPLICATE si otra solicitud usó la clave. */
  create(
    userId: string,
    plan: NewPlan,
  ): Promise<{ id: string } | 'STALE' | 'DUPLICATE'>;
  get(userId: string, id: string): Promise<RawPlan | null>;
  activeId(userId: string): Promise<string | null>;
  list(
    userId: string,
    status: PlanStatus | undefined,
    limit: number,
    after: [string, string] | null,
  ): Promise<PlanSummary[]>;
  /**
   * Activa en una transacción con la fila del usuario bloqueada: archiva el activo
   * anterior. ACTIVE_CHANGED si el activo no es el que vio la persona.
   */
  activate(
    userId: string,
    planId: string,
    expectedRevision: number,
    expectedActiveId: string | null,
    now: Date,
  ): Promise<'OK' | 'ACTIVE_CHANGED' | 'CONFLICT'>;
  /** Aplica cambios de turnos si la revisión sigue vigente y el plan es editable. */
  updateItems(
    userId: string,
    planId: string,
    expectedRevision: number,
    changes: ItemChange[],
  ): Promise<'OK' | 'CONFLICT'>;
}
