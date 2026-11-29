import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  ValidationPipe,
  type ExceptionFilter,
  type ValidationError,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { NextFunction, Request, Response } from 'express';
import {
  AccessDenied,
  AppError,
  Conflict,
  DependencyUnavailable,
  NotFound,
  RuleViolation,
} from './shared/errors.js';

export function requestContext(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  const start = performance.now();
  res.on('finish', () =>
    console.info(
      JSON.stringify({
        requestId,
        method: req.method,
        status: res.statusCode,
        latencyMs: Math.round(performance.now() - start),
      }),
    ),
  );
  next();
}
const errors: Record<number, [string, string]> = {
  400: ['BAD_REQUEST', 'Revisá la solicitud.'],
  401: ['UNAUTHORIZED', 'Necesitás iniciar sesión.'],
  403: ['FORBIDDEN', 'No tenés acceso a esta operación.'],
  404: ['NOT_FOUND', 'No encontramos el recurso.'],
  409: ['CONFLICT', 'Los datos cambiaron. Recargá antes de volver a guardar.'],
  413: ['PAYLOAD_TOO_LARGE', 'La solicitud supera el tamaño permitido.'],
  422: ['UNPROCESSABLE', 'La operación no cumple las reglas de Menutina.'],
  429: ['RATE_LIMITED', 'Esperá un momento antes de volver a intentar.'],
  503: ['UNAVAILABLE', 'El servicio no está disponible en este momento.'],
};
const appStatus = new Map<abstract new (...args: never[]) => AppError, number>([
  [RuleViolation, 422],
  [Conflict, 409],
  [AccessDenied, 403],
  [NotFound, 404],
  [DependencyUnavailable, 503],
]);
function responseStatus(error: unknown): number {
  if (error instanceof HttpException) return error.getStatus();
  if (error instanceof AppError)
    for (const [type, status] of appStatus)
      if (error instanceof type) return status;
  if (error instanceof Error && 'type' in error) {
    if (error.type === 'entity.too.large') return 413;
    if (error.type === 'entity.parse.failed') return 400;
  }
  return 500;
}
function fieldPaths(list: ValidationError[], prefix = ''): string[] {
  return list.flatMap((error) => {
    const path = prefix + error.property;
    return error.children?.length
      ? fieldPaths(error.children, path + '.')
      : [path];
  });
}
/** DTO estricto: rechaza campos desconocidos y devuelve sólo las rutas inválidas. */
export const validation = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  transform: true,
  exceptionFactory: (list) =>
    new BadRequestException({ fields: [...new Set(fieldPaths(list))] }),
});
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const status = responseStatus(exception);
    let [code, message] = errors[status] ?? [
      'INTERNAL_ERROR',
      'No pudimos completar la operación.',
    ];
    if (exception instanceof AppError && status !== 500)
      [code, message] = [exception.code, exception.message];
    if (status === 500)
      console.error(
        JSON.stringify({
          requestId: res.getHeader('X-Request-Id'),
          error: exception instanceof Error ? exception.name : 'unknown',
        }),
      );
    const body: Record<string, unknown> = {
      code,
      message,
      requestId: res.getHeader('X-Request-Id'),
    };
    const detail =
      exception instanceof BadRequestException ? exception.getResponse() : null;
    if (detail && typeof detail === 'object' && 'fields' in detail)
      body.fields = detail.fields;
    res.status(status).json(body);
  }
}
