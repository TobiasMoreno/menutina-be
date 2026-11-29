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
import {
  AUTH_ADMIN,
  MEMBERS,
  type AuthAdmin,
  type MemberDirectory,
} from './auth/application/identity.js';
import { HealthController, PROBE } from './health/health.controller.js';
import { ApiErrorFilter, requestContext, validation } from './http.js';
import { contract } from './openapi.js';
import { PRISMA, type Db } from './db/prisma.js';
import { InvitationsService } from './invitations/application/invitations.service.js';
import { PrismaInvitationStore } from './invitations/infrastructure/prisma-invitations.store.js';
import {
  AdminInvitationsController,
  AdmissionController,
} from './invitations/presentation/invitations.controller.js';
import { PreferencesService } from './preferences/application/preferences.service.js';
import { PrismaPreferencesStore } from './preferences/infrastructure/prisma-preferences.store.js';
import { PreferencesController } from './preferences/presentation/preferences.controller.js';
import { GoalsService } from './nutrition/application/goals.service.js';
import { PrismaGoalsStore } from './nutrition/infrastructure/prisma-goals.store.js';
import { GoalsController } from './nutrition/presentation/goals.controller.js';
import { AccountService } from './users/application/account.service.js';
import { PrismaAccountStore } from './users/infrastructure/prisma-account.store.js';
import { MeController } from './users/presentation/me.controller.js';
import { CatalogController } from './catalog/catalog.controller.js';

export interface AppConfig {
  issuer: string;
  origin: string;
  probe: () => Promise<void>;
  db: Db;
  authAdmin: AuthAdmin;
  docs?: boolean;
  clock?: () => Date;
}

/** Punto de composición: el cableado Nest vive sólo acá. */
export async function createApp(config: AppConfig) {
  const clock = config.clock ?? (() => new Date());
  const invitations = new PrismaInvitationStore(config.db);
  @Module({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
    controllers: [
      HealthController,
      SessionController,
      AdmissionController,
      AdminInvitationsController,
      MeController,
      PreferencesController,
      GoalsController,
      CatalogController,
    ],
    providers: [
      { provide: PROBE, useValue: config.probe },
      { provide: VERIFY, useValue: createVerifier(config.issuer) },
      { provide: PRISMA, useValue: config.db },
      { provide: AUTH_ADMIN, useValue: config.authAdmin },
      {
        provide: MEMBERS,
        useValue: {
          find: (subject) => invitations.findMember(subject),
        } satisfies MemberDirectory,
      },
      {
        provide: InvitationsService,
        useValue: new InvitationsService(invitations, config.authAdmin, clock),
      },
      {
        provide: PreferencesService,
        useValue: new PreferencesService(
          new PrismaPreferencesStore(config.db),
          clock,
        ),
      },
      {
        provide: GoalsService,
        useValue: new GoalsService(new PrismaGoalsStore(config.db)),
      },
      {
        provide: AccountService,
        useValue: new AccountService(
          new PrismaAccountStore(config.db),
          config.authAdmin,
          clock,
        ),
      },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: IdentityGuard },
    ],
  })
  class MenutinaModule {}
  const app = await NestFactory.create(MenutinaModule, {
    bodyParser: false,
    logger: ['warn', 'error'],
  });
  app.setGlobalPrefix('api/v1');
  app.use(requestContext, helmet());
  app.enableCors({
    origin: [config.origin],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['X-Request-Id', 'Content-Disposition'],
    maxAge: 600,
  });
  app.use(json({ limit: '64kb' }));
  app.useGlobalPipes(validation);
  app.useGlobalFilters(new ApiErrorFilter());
  if (config.docs) SwaggerModule.setup('docs', app, contract(app));
  return app;
}
