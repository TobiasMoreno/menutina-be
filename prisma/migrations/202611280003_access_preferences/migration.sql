CREATE TYPE "app"."user_role" AS ENUM ('USER', 'ADMIN');

CREATE TYPE "app"."diet_type" AS ENUM ('OMNIVORE', 'PESCATARIAN', 'VEGETARIAN', 'VEGAN');

CREATE TYPE "app"."ingredient_preference_kind" AS ENUM ('FAVORITE', 'ACCEPTED', 'REJECTED');

CREATE TYPE "app"."restriction_kind" AS ENUM ('ALLERGY', 'INTOLERANCE');

CREATE TYPE "app"."planning_preset" AS ENUM ('BALANCED', 'FITNESS', 'VARIETY', 'EFFICIENT_SHOPPING', 'CUSTOM');

ALTER TABLE "app"."users" ADD COLUMN     "role" "app"."user_role" NOT NULL DEFAULT 'USER'::"app"."user_role",
ADD COLUMN     "time_zone" VARCHAR(64) NOT NULL DEFAULT 'America/Argentina/Cordoba',
ADD COLUMN     "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "app"."beta_invitations" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "role" "app"."user_role" NOT NULL DEFAULT 'USER'::"app"."user_role",
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "consumed_at" TIMESTAMPTZ(3),
    "consumed_by" UUID,

    CONSTRAINT "beta_invitations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."allergens" (
    "code" VARCHAR(32) NOT NULL,
    "label" VARCHAR(64) NOT NULL,
    "sort" SMALLINT NOT NULL,

    CONSTRAINT "allergens_pkey" PRIMARY KEY ("code")
);

CREATE TABLE "app"."ingredients" (
    "id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ingredients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."recipe_groups" (
    "code" VARCHAR(32) NOT NULL,
    "label" VARCHAR(64) NOT NULL,
    "sort" SMALLINT NOT NULL,

    CONSTRAINT "recipe_groups_pkey" PRIMARY KEY ("code")
);

CREATE TABLE "app"."user_preferences" (
    "user_id" UUID NOT NULL,
    "people" SMALLINT NOT NULL,
    "diet" "app"."diet_type" NOT NULL,
    "min_repeat_days" SMALLINT NOT NULL,
    "preset" "app"."planning_preset" NOT NULL,
    "weight_taste" DECIMAL(6,3) NOT NULL,
    "weight_nutrition" DECIMAL(6,3) NOT NULL,
    "weight_shopping" DECIMAL(6,3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "restrictions_revision" INTEGER NOT NULL DEFAULT 1,
    "onboarding_completed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "app"."user_ingredient_preferences" (
    "user_id" UUID NOT NULL,
    "ingredient_id" VARCHAR(64) NOT NULL,
    "kind" "app"."ingredient_preference_kind" NOT NULL,

    CONSTRAINT "user_ingredient_preferences_pkey" PRIMARY KEY ("user_id","ingredient_id")
);

CREATE TABLE "app"."user_allergens" (
    "user_id" UUID NOT NULL,
    "allergen_code" VARCHAR(32) NOT NULL,
    "kind" "app"."restriction_kind" NOT NULL,

    CONSTRAINT "user_allergens_pkey" PRIMARY KEY ("user_id","allergen_code")
);

CREATE TABLE "app"."user_group_frequencies" (
    "user_id" UUID NOT NULL,
    "group_code" VARCHAR(32) NOT NULL,
    "per_week" SMALLINT NOT NULL,

    CONSTRAINT "user_group_frequencies_pkey" PRIMARY KEY ("user_id","group_code")
);

CREATE TABLE "app"."nutrition_goals" (
    "user_id" UUID NOT NULL,
    "kcal" INTEGER,
    "protein_g" DECIMAL(5,1),
    "carbs_g" DECIMAL(5,1),
    "fat_g" DECIMAL(5,1),
    "coverage_pct" SMALLINT NOT NULL,
    "lunch_share_pct" SMALLINT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nutrition_goals_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "app"."account_deletions" (
    "user_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_failure" VARCHAR(64),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "app"."audit_logs" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "action" VARCHAR(64) NOT NULL,
    "target_type" VARCHAR(32) NOT NULL,
    "target_id" VARCHAR(64) NOT NULL,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "beta_invitations_consumed_by_key" ON "app"."beta_invitations"("consumed_by");

CREATE INDEX "beta_invitations_created_at_id_idx" ON "app"."beta_invitations"("created_at", "id");

CREATE INDEX "audit_logs_created_at_idx" ON "app"."audit_logs"("created_at");

ALTER TABLE "app"."beta_invitations" ADD CONSTRAINT "beta_invitations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "app"."beta_invitations" ADD CONSTRAINT "beta_invitations_consumed_by_fkey" FOREIGN KEY ("consumed_by") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_preferences" ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_ingredient_preferences" ADD CONSTRAINT "user_ingredient_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_ingredient_preferences" ADD CONSTRAINT "user_ingredient_preferences_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."user_allergens" ADD CONSTRAINT "user_allergens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_allergens" ADD CONSTRAINT "user_allergens_allergen_code_fkey" FOREIGN KEY ("allergen_code") REFERENCES "app"."allergens"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."user_group_frequencies" ADD CONSTRAINT "user_group_frequencies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."user_group_frequencies" ADD CONSTRAINT "user_group_frequencies_group_code_fkey" FOREIGN KEY ("group_code") REFERENCES "app"."recipe_groups"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."beta_invitations"
    ADD CONSTRAINT "beta_invitations_email_normalized" CHECK ("email" = lower(btrim("email")) AND position('@' in "email") > 1),
    ADD CONSTRAINT "beta_invitations_single_outcome" CHECK ("revoked_at" IS NULL OR "consumed_at" IS NULL),
    ADD CONSTRAINT "beta_invitations_consumption" CHECK (("consumed_at" IS NULL) = ("consumed_by" IS NULL));
CREATE UNIQUE INDEX "beta_invitations_pending_email_key" ON "app"."beta_invitations"("email") WHERE "revoked_at" IS NULL AND "consumed_at" IS NULL;
ALTER TABLE "app"."user_preferences"
    ADD CONSTRAINT "user_preferences_people" CHECK ("people" BETWEEN 1 AND 12),
    ADD CONSTRAINT "user_preferences_repeat" CHECK ("min_repeat_days" BETWEEN 0 AND 30),
    ADD CONSTRAINT "user_preferences_weights" CHECK ("weight_taste" >= 0 AND "weight_nutrition" >= 0 AND "weight_shopping" >= 0 AND "weight_taste" + "weight_nutrition" + "weight_shopping" > 0),
    ADD CONSTRAINT "user_preferences_revisions" CHECK ("revision" >= 1 AND "restrictions_revision" >= 1);
ALTER TABLE "app"."user_group_frequencies"
    ADD CONSTRAINT "user_group_frequencies_range" CHECK ("per_week" BETWEEN 0 AND 14);
ALTER TABLE "app"."nutrition_goals"
    ADD CONSTRAINT "nutrition_goals_some_target" CHECK (num_nonnulls("kcal", "protein_g", "carbs_g", "fat_g") > 0),
    ADD CONSTRAINT "nutrition_goals_kcal" CHECK ("kcal" IS NULL OR "kcal" BETWEEN 1200 AND 4000),
    ADD CONSTRAINT "nutrition_goals_protein" CHECK ("protein_g" IS NULL OR "protein_g" BETWEEN 0 AND 300),
    ADD CONSTRAINT "nutrition_goals_carbs" CHECK ("carbs_g" IS NULL OR "carbs_g" BETWEEN 0 AND 700),
    ADD CONSTRAINT "nutrition_goals_fat" CHECK ("fat_g" IS NULL OR "fat_g" BETWEEN 0 AND 250),
    ADD CONSTRAINT "nutrition_goals_coverage" CHECK ("coverage_pct" BETWEEN 1 AND 100),
    ADD CONSTRAINT "nutrition_goals_share" CHECK ("lunch_share_pct" BETWEEN 1 AND 99);

REVOKE ALL ON TABLE "app"."beta_invitations", "app"."allergens", "app"."ingredients", "app"."recipe_groups",
    "app"."user_preferences", "app"."user_ingredient_preferences", "app"."user_allergens",
    "app"."user_group_frequencies", "app"."nutrition_goals", "app"."account_deletions", "app"."audit_logs" FROM PUBLIC;
