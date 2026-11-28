import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { NextFunction, Request, Response } from 'express';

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
  413: ['PAYLOAD_TOO_LARGE', 'La solicitud supera el tamaño permitido.'],
  429: ['RATE_LIMITED', 'Esperá un momento antes de volver a intentar.'],
  503: ['UNAVAILABLE', 'El servicio no está disponible en este momento.'],
};
function responseStatus(error: unknown): number {
  if (error instanceof HttpException) return error.getStatus();
  if (error instanceof Error && 'type' in error) {
    if (error.type === 'entity.too.large') return 413;
    if (error.type === 'entity.parse.failed') return 400;
  }
  return 500;
}
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const status = responseStatus(exception);
    const [code, message] = errors[status] ?? [
      'INTERNAL_ERROR',
      'No pudimos completar la operación.',
    ];
    res
      .status(status)
      .json({ code, message, requestId: res.getHeader('X-Request-Id') });
  }
}
