-- F8.3/F8.4: planes comerciales versionados y asignaciones con vigencia.
-- La configuración vive en esta tabla: cambiar límites exige una migración con versión nueva.
CREATE TYPE "app"."subscription_source" AS ENUM ('SIMULATED', 'ADMIN');

CREATE TABLE "app"."subscription_plans" (
    "code" VARCHAR(16) NOT NULL,
    "version" SMALLINT NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "public" BOOLEAN NOT NULL,
    "position" SMALLINT NOT NULL,
    "entitlements" JSONB NOT NULL,
    "available_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_plans_pkey" PRIMARY KEY ("code", "version")
);

CREATE TABLE "app"."user_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "plan_code" VARCHAR(16) NOT NULL,
    "plan_version" SMALLINT NOT NULL,
    "source" "app"."subscription_source" NOT NULL,
    "actor_id" UUID,
    "starts_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ends_at" TIMESTAMPTZ(3),

    CONSTRAINT "user_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "user_subscriptions_user_id_starts_at_idx" ON "app"."user_subscriptions"("user_id", "starts_at");

ALTER TABLE "app"."user_subscriptions" ADD CONSTRAINT "user_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_subscriptions" ADD CONSTRAINT "user_subscriptions_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "app"."user_subscriptions" ADD CONSTRAINT "user_subscriptions_plan_code_plan_version_fkey" FOREIGN KEY ("plan_code", "plan_version") REFERENCES "app"."subscription_plans"("code", "version") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."subscription_plans"
    ADD CONSTRAINT "subscription_plans_code" CHECK ("code" ~ '^[A-Z]{2,16}$'),
    ADD CONSTRAINT "subscription_plans_version" CHECK ("version" >= 1),
    ADD CONSTRAINT "subscription_plans_entitlements" CHECK (jsonb_typeof("entitlements") = 'object');

ALTER TABLE "app"."user_subscriptions"
    ADD CONSTRAINT "user_subscriptions_period" CHECK ("ends_at" IS NULL OR "ends_at" >= "starts_at");

-- Una sola asignación vigente por persona, aun con escritores fuera de la aplicación.
CREATE UNIQUE INDEX "user_subscriptions_one_current" ON "app"."user_subscriptions"("user_id") WHERE "ends_at" IS NULL;

-- Una versión publicada no cambia: sólo puede cerrarse su disponibilidad.
CREATE FUNCTION "app"."subscription_plans_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.code <> OLD.code OR NEW.version <> OLD.version OR NEW.name <> OLD.name
        OR NEW.public <> OLD.public OR NEW.position <> OLD.position
        OR NEW.entitlements <> OLD.entitlements THEN
        RAISE EXCEPTION 'subscription plan version is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "subscription_plans_immutable" BEFORE UPDATE ON "app"."subscription_plans"
    FOR EACH ROW EXECUTE FUNCTION "app"."subscription_plans_immutable"();

-- Sólo los planes públicos se asignan; la excepción de beta no es una asignación.
CREATE FUNCTION "app"."user_subscriptions_public_plan"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "app"."subscription_plans"
        WHERE code = NEW.plan_code AND version = NEW.plan_version AND public
    ) THEN
        RAISE EXCEPTION 'only public plans can be assigned' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "user_subscriptions_public_plan" BEFORE INSERT OR UPDATE OF plan_code, plan_version
    ON "app"."user_subscriptions"
    FOR EACH ROW EXECUTE FUNCTION "app"."user_subscriptions_public_plan"();

-- Versión 1 de la configuración. Límites provisionales hasta definir precios (PRODUCT.md).
INSERT INTO "app"."subscription_plans" ("code", "version", "name", "public", "position", "entitlements") VALUES
    ('FREE', 1, 'Free', TRUE, 0, '{"maxPlanDays": 7, "maxPrivateRecipes": 15, "planCopies": false}'),
    ('PREMIUM', 1, 'Premium', TRUE, 1, '{"maxPlanDays": 30, "maxPrivateRecipes": 200, "planCopies": true}'),
    ('BETA', 1, 'Beta privada', FALSE, 2, '{"maxPlanDays": 30, "maxPrivateRecipes": 200, "planCopies": true}');

REVOKE ALL ON TABLE "app"."subscription_plans" FROM PUBLIC;
REVOKE ALL ON TABLE "app"."user_subscriptions" FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."subscription_plans_immutable"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."user_subscriptions_public_plan"() FROM PUBLIC;
