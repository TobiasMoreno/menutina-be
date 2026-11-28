import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { json } from 'express';
import {
  IdentityGuard,
  SessionController,
  VERIFY,
} from './auth/presentation/identity.js';
import { createVerifier } from './auth/infrastructure/verify-token.js';
import { HealthController, PROBE } from './health/health.controller.js';
import { ApiErrorFilter, requestContext } from './http.js';
import { contract } from './openapi.js';

export async function createApp(config: {
  issuer: string;
  origin: string;
  probe: () => Promise<void>;
  docs?: boolean;
}) {
  @Module({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
    controllers: [HealthController, SessionController],
    providers: [
      { provide: PROBE, useValue: config.probe },
      { provide: VERIFY, useValue: createVerifier(config.issuer) },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: IdentityGuard },
    ],
  })
  class FoundationModule {}
  const app = await NestFactory.create(FoundationModule, {
    bodyParser: false,
    logger: ['warn', 'error'],
  });
  app.setGlobalPrefix('api/v1');
  app.use(requestContext, helmet());
  app.enableCors({
    origin: [config.origin],
    methods: ['GET', 'OPTIONS'],
    exposedHeaders: ['X-Request-Id'],
  });
  app.use(json({ limit: '64kb' }));
  app.useGlobalFilters(new ApiErrorFilter());
  if (config.docs) SwaggerModule.setup('docs', app, contract(app));
  return app;
}
