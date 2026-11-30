import { RuleViolation } from '../../shared/errors.js';

export const RECIPE_STATUSES = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
  'PUBLISHED',
  'ARCHIVED',
] as const;
export const EDITORIAL_ACTIONS = [
  'SUBMIT',
  'APPROVE',
  'REJECT',
  'PUBLISH',
  'ARCHIVE',
] as const;
export type RecipeStatus = (typeof RECIPE_STATUSES)[number];
export type EditorialAction = (typeof EDITORIAL_ACTIONS)[number];
/** Versiones en curso: a lo sumo una por receta. */
export const OPEN_STATUSES: readonly RecipeStatus[] = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
];

const TRANSITIONS: Record<
  EditorialAction,
  { from: readonly RecipeStatus[]; to: RecipeStatus }
> = {
  SUBMIT: { from: ['DRAFT'], to: 'PENDING_REVIEW' },
  APPROVE: { from: ['PENDING_REVIEW'], to: 'APPROVED' },
  REJECT: { from: ['PENDING_REVIEW'], to: 'DRAFT' },
  PUBLISH: { from: ['APPROVED'], to: 'PUBLISHED' },
  ARCHIVE: { from: [...OPEN_STATUSES, 'PUBLISHED'], to: 'ARCHIVED' },
};
export const REASON_MAX = 500;

/**
 * DRAFT → PENDING_REVIEW → APPROVED → PUBLISHED → ARCHIVED. Rechazar vuelve a DRAFT
 * con motivo. Sólo una versión aprobada por revisión humana puede publicarse.
 */
export function nextStatus(
  from: RecipeStatus,
  action: EditorialAction,
  reason: string | null,
): RecipeStatus {
  const rule = TRANSITIONS[action];
  if (!rule.from.includes(from))
    throw new RuleViolation(
      'INVALID_TRANSITION',
      'La versión no admite esa acción en su estado actual.',
    );
  if (action === 'REJECT' && !reason?.trim())
    throw new RuleViolation(
      'REASON_REQUIRED',
      'Indicá el motivo del rechazo para que se pueda corregir.',
    );
  return rule.to;
}

/** Aprobar y publicar exigen evidencia completa y alimentos disponibles. */
export function requiresCompleteEvidence(action: EditorialAction) {
  return action === 'APPROVE' || action === 'PUBLISH';
}

export const IMAGE_LIMITS = {
  /** Bytes del archivo recibido. */
  inputBytes: 5 * 1024 * 1024,
  minSide: 400,
  maxSide: 6000,
  /** Lado mayor de la versión publicada. */
  outputSide: 1600,
} as const;
export const IMAGE_FORMATS = ['jpeg', 'png', 'webp'] as const;
export const IMAGE_LICENSES = ['OWN', 'GENERATED', 'LICENSED'] as const;
export type ImageLicense = (typeof IMAGE_LICENSES)[number];

/** Tipo real (decodificado, no el declarado) y dimensiones admitidas. */
export function assertImage(meta: {
  format: string | undefined;
  width: number | undefined;
  height: number | undefined;
}) {
  if (!IMAGE_FORMATS.includes(meta.format as (typeof IMAGE_FORMATS)[number]))
    throw new RuleViolation(
      'INVALID_IMAGE_TYPE',
      'La imagen debe ser JPEG, PNG o WebP.',
    );
  const sides = [meta.width ?? 0, meta.height ?? 0];
  if (sides.some((s) => s < IMAGE_LIMITS.minSide || s > IMAGE_LIMITS.maxSide))
    throw new RuleViolation(
      'INVALID_IMAGE_SIZE',
      'Cada lado de la imagen debe medir entre 400 y 6000 píxeles.',
    );
}
