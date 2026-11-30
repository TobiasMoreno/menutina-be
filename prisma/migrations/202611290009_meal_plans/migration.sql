-- F4.3: propuestas de plan con turnos fechados, huecos explicados, semilla e idempotencia.
CREATE TYPE "app"."meal_plan_status" AS ENUM ('PROPOSED');

CREATE TYPE "app"."meal_slot" AS ENUM ('LUNCH', 'DINNER');

CREATE TYPE "app"."meal_item_status" AS ENUM ('PLANNED', 'UNFILLED');

CREATE TABLE "app"."meal_plans" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "app"."meal_plan_status" NOT NULL DEFAULT 'PROPOSED',
    "start_date" DATE NOT NULL,
    "days" SMALLINT NOT NULL,
    "people" SMALLINT NOT NULL,
    "preset" "app"."planning_preset" NOT NULL,
    "weight_taste" DECIMAL(6,3) NOT NULL,
    "weight_nutrition" DECIMAL(6,3) NOT NULL,
    "weight_shopping" DECIMAL(6,3) NOT NULL,
    "seed" INTEGER NOT NULL,
    "algorithm_version" VARCHAR(32) NOT NULL,
    "preferences_revision" INTEGER NOT NULL,
    "restrictions_revision" INTEGER NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "exclusions" JSONB NOT NULL,
    "filled_count" SMALLINT NOT NULL,
    "unfilled_count" SMALLINT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plans_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."meal_plan_items" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "slot" "app"."meal_slot" NOT NULL,
    "status" "app"."meal_item_status" NOT NULL,
    "recipe_version_id" UUID,
    "servings" SMALLINT,
    "unfilled_reason" VARCHAR(32),
    "score" JSONB,

    CONSTRAINT "meal_plan_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "meal_plans_user_id_created_at_idx" ON "app"."meal_plans"("user_id", "created_at");

CREATE UNIQUE INDEX "meal_plans_user_id_idempotency_key_key" ON "app"."meal_plans"("user_id", "idempotency_key");

CREATE INDEX "meal_plan_items_recipe_version_id_idx" ON "app"."meal_plan_items"("recipe_version_id");

CREATE UNIQUE INDEX "meal_plan_items_plan_id_local_date_slot_key" ON "app"."meal_plan_items"("plan_id", "local_date", "slot");

ALTER TABLE "app"."meal_plans" ADD CONSTRAINT "meal_plans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."meal_plan_items" ADD CONSTRAINT "meal_plan_items_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "app"."meal_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."meal_plan_items" ADD CONSTRAINT "meal_plan_items_recipe_version_id_fkey" FOREIGN KEY ("recipe_version_id") REFERENCES "app"."recipe_versions"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."meal_plans"
    ADD CONSTRAINT "meal_plans_days" CHECK ("days" IN (7, 14, 30)),
    ADD CONSTRAINT "meal_plans_people" CHECK ("people" BETWEEN 1 AND 12),
    ADD CONSTRAINT "meal_plans_weights" CHECK ("weight_taste" >= 0 AND "weight_nutrition" >= 0 AND "weight_shopping" >= 0 AND "weight_taste" + "weight_nutrition" + "weight_shopping" > 0),
    ADD CONSTRAINT "meal_plans_counts" CHECK ("filled_count" >= 0 AND "unfilled_count" >= 0 AND "filled_count" + "unfilled_count" = 2 * "days"),
    ADD CONSTRAINT "meal_plans_idempotency_key" CHECK (length("idempotency_key") >= 8);
ALTER TABLE "app"."meal_plan_items"
    ADD CONSTRAINT "meal_plan_items_status" CHECK (
        ("status" = 'PLANNED' AND "recipe_version_id" IS NOT NULL AND "servings" BETWEEN 1 AND 12 AND "unfilled_reason" IS NULL)
        OR ("status" = 'UNFILLED' AND "recipe_version_id" IS NULL AND "servings" IS NULL AND "unfilled_reason" IS NOT NULL)
    );

-- La fecha de cada turno pertenece al intervalo del plan.
CREATE FUNCTION "app"."meal_plan_items_in_range"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "app"."meal_plans" p
        WHERE p."id" = NEW."plan_id" AND NEW."local_date" BETWEEN p."start_date" AND p."start_date" + p."days" - 1
    ) THEN
        RAISE EXCEPTION 'La fecha del turno está fuera del plan.' USING ERRCODE = '23514', CONSTRAINT = 'meal_plan_items_in_range';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_plan_items_in_range" BEFORE INSERT OR UPDATE OF "local_date", "plan_id" ON "app"."meal_plan_items"
FOR EACH ROW EXECUTE FUNCTION "app"."meal_plan_items_in_range"();

REVOKE ALL ON TABLE "app"."meal_plans", "app"."meal_plan_items" FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."meal_plan_items_in_range"() FROM PUBLIC;
