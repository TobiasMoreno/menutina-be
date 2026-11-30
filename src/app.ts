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
import { IngredientsService } from './ingredients/application/ingredients.service.js';
import { PrismaIngredientStore } from './ingredients/infrastructure/prisma-ingredients.store.js';
import {
  AdminIngredientsController,
  IngredientsController,
} from './ingredients/presentation/ingredients.controller.js';
import { RecipesService } from './recipes/application/recipes.service.js';
import { PrismaRecipeStore } from './recipes/infrastructure/prisma-recipes.store.js';
import {
  FavoritesController,
  RecipesController,
} from './recipes/presentation/recipes.controller.js';
import {
  EditorialService,
  type ImageStorage,
} from './recipes/application/editorial.service.js';
import { PrismaEditorialStore } from './recipes/infrastructure/prisma-editorial.store.js';
import { sharpProcessor } from './recipes/infrastructure/images.js';
import {
  AdminRecipeImagesController,
  AdminRecipesController,
  RecipeImagesController,
} from './recipes/presentation/editorial.controller.js';
import { PlanningService } from './planning/application/planning.service.js';
import { PlansService } from './planning/application/plans.service.js';
import { CandidateBuilder } from './planning/application/context.js';
import { ShoppingService } from './shopping/application/shopping.service.js';
import { PrismaPurchaseStore } from './shopping/infrastructure/prisma-purchases.store.js';
import { ShoppingController } from './shopping/presentation/shopping.controller.js';
import { PrismaPlanningStore } from './planning/infrastructure/prisma-planning.store.js';
import { PlanningController } from './planning/presentation/planning.controller.js';
import { SubscriptionsService } from './subscriptions/application/subscriptions.service.js';
import { PrismaSubscriptionStore } from './subscriptions/infrastructure/prisma-subscriptions.store.js';
import {
  AdminSubscriptionsController,
  SubscriptionsController,
} from './subscriptions/presentation/subscriptions.controller.js';
import { OfflineService } from './offline/application/offline.service.js';
import { PrismaStepsReader } from './offline/infrastructure/prisma-steps.reader.js';
import { OfflineController } from './offline/presentation/offline.controller.js';

export interface AppConfig {
  issuer: string;
  origin: string;
  probe: () => Promise<void>;
  db: Db;
  authAdmin: AuthAdmin;
  storage: ImageStorage;
  docs?: boolean;
  clock?: () => Date;
}

/** Punto de composición: el cableado Nest vive sólo acá. */
export async function createApp(config: AppConfig) {
  const clock = config.clock ?? (() => new Date());
  const invitations = new PrismaInvitationStore(config.db);
  const subscriptions = new SubscriptionsService(
    new PrismaSubscriptionStore(config.db),
    clock,
  );
  const preferences = new PreferencesService(
    new PrismaPreferencesStore(config.db),
    clock,
  );
  const goals = new GoalsService(new PrismaGoalsStore(config.db));
  const ingredientStore = new PrismaIngredientStore(config.db);
  const ingredients = new IngredientsService(
    ingredientStore,
    ingredientStore,
    ingredientStore,
    clock,
  );
  const recipes = new RecipesService(
    new PrismaRecipeStore(config.db),
    ingredients,
    subscriptions,
    clock,
  );
  const editorialStore = new PrismaEditorialStore(config.db);
  const editorial = new EditorialService(
    editorialStore,
    recipes,
    editorialStore,
    sharpProcessor,
    config.storage,
    clock,
  );
  const planningStore = new PrismaPlanningStore(config.db);
  const candidates = new CandidateBuilder(planningStore, ingredients);
  const planning = new PlanningService(
    planningStore,
    candidates,
    preferences,
    goals,
    subscriptions,
    clock,
  );
  const plans = new PlansService(
    planningStore,
    candidates,
    preferences,
    goals,
    clock,
  );
  const shopping = new ShoppingService(
    plans,
    planningStore,
    ingredients,
    new PrismaPurchaseStore(config.db),
  );
  const offline = new OfflineService(
    plans,
    shopping,
    planningStore,
    new PrismaStepsReader(config.db),
    clock,
  );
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
      IngredientsController,
      AdminIngredientsController,
      RecipesController,
      FavoritesController,
      AdminRecipesController,
      AdminRecipeImagesController,
      RecipeImagesController,
      PlanningController,
      ShoppingController,
      SubscriptionsController,
      AdminSubscriptionsController,
      OfflineController,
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
      { provide: PreferencesService, useValue: preferences },
      { provide: GoalsService, useValue: goals },
      { provide: PlanningService, useValue: planning },
      { provide: PlansService, useValue: plans },
      { provide: ShoppingService, useValue: shopping },
      { provide: SubscriptionsService, useValue: subscriptions },
      { provide: OfflineService, useValue: offline },
      {
        provide: AccountService,
        useValue: new AccountService(
          new PrismaAccountStore(config.db),
          config.authAdmin,
          clock,
        ),
      },
      { provide: IngredientsService, useValue: ingredients },
      { provide: RecipesService, useValue: recipes },
      { provide: EditorialService, useValue: editorial },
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
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'Content-Disposition'],
    maxAge: 600,
  });
  app.use(json({ limit: '64kb' }));
  app.useGlobalPipes(validation);
  app.useGlobalFilters(new ApiErrorFilter());
  if (config.docs) SwaggerModule.setup('docs', app, contract(app));
  return app;
}
