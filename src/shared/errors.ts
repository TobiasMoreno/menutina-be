// Errores de dominio y aplicación sin dependencia de HTTP. La presentación los traduce.
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
/** Regla de negocio incumplida (422). */
export class RuleViolation extends AppError {}
/** Revisión desactualizada, duplicado o estado incompatible (409). */
export class Conflict extends AppError {}
/** Identidad válida sin permiso para la operación (403). */
export class AccessDenied extends AppError {}
/** Recurso inexistente o ajeno (404). */
export class NotFound extends AppError {}
/** Dependencia externa indisponible (503). */
export class DependencyUnavailable extends AppError {}
