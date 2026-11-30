-- F6: activación única, historial, edición de turnos (eliminada, fuera de casa) y copias.
-- Los enums se recrean en lugar de ADD VALUE: el índice parcial usa los valores nuevos
-- en la misma transacción.
ALTER TABLE "app"."meal_plan_items" DROP CONSTRAINT "meal_plan_items_status";

ALTER TYPE "app"."meal_item_status" RENAME TO "meal_item_status_old";
CREATE TYPE "app"."meal_item_status" AS ENUM ('PLANNED', 'UNFILLED', 'REMOVED', 'AWAY');
ALTER TABLE "app"."meal_plan_items" ALTER COLUMN "status" TYPE "app"."meal_item_status" USING "status"::text::"app"."meal_item_status";
DROP TYPE "app"."meal_item_status_old";

ALTER TYPE "app"."meal_plan_status" RENAME TO "meal_plan_status_old";
CREATE TYPE "app"."meal_plan_status" AS ENUM ('PROPOSED', 'ACTIVE', 'ARCHIVED');
ALTER TABLE "app"."meal_plans" ALTER COLUMN "status" DROP DEFAULT,
ALTER COLUMN "status" TYPE "app"."meal_plan_status" USING "status"::text::"app"."meal_plan_status",
ALTER COLUMN "status" SET DEFAULT 'PROPOSED';
DROP TYPE "app"."meal_plan_status_old";

ALTER TABLE "app"."meal_plan_items" ADD COLUMN     "manual" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "app"."meal_plans" ADD COLUMN     "activated_at" TIMESTAMPTZ(3),
ADD COLUMN     "archived_at" TIMESTAMPTZ(3),
ADD COLUMN     "source_plan_id" UUID;

CREATE INDEX "meal_plans_user_id_start_date_idx" ON "app"."meal_plans"("user_id", "start_date");

ALTER TABLE "app"."meal_plans" ADD CONSTRAINT "meal_plans_source_plan_id_fkey" FOREIGN KEY ("source_plan_id") REFERENCES "app"."meal_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
-- A lo sumo un plan activo por titular, aun frente a activaciones concurrentes (AC-011).
CREATE UNIQUE INDEX "meal_plans_one_active" ON "app"."meal_plans"("user_id") WHERE "status" = 'ACTIVE';
ALTER TABLE "app"."meal_plans"
    ADD CONSTRAINT "meal_plans_lifecycle" CHECK (
        ("status" = 'PROPOSED' AND "activated_at" IS NULL AND "archived_at" IS NULL)
        OR ("status" = 'ACTIVE' AND "activated_at" IS NOT NULL AND "archived_at" IS NULL)
        OR ("status" = 'ARCHIVED' AND "archived_at" IS NOT NULL)
    ),
    ADD CONSTRAINT "meal_plans_revision" CHECK ("revision" >= 1);
-- Eliminada o fuera de casa conservan la receta (si había) para poder restaurarla.
ALTER TABLE "app"."meal_plan_items"
    ADD CONSTRAINT "meal_plan_items_status" CHECK (
        ("status" = 'PLANNED' AND "recipe_version_id" IS NOT NULL AND "servings" BETWEEN 1 AND 12 AND "unfilled_reason" IS NULL)
        OR ("status" = 'UNFILLED' AND "recipe_version_id" IS NULL AND "servings" IS NULL AND "unfilled_reason" IS NOT NULL)
        OR ("status" IN ('REMOVED', 'AWAY') AND "unfilled_reason" IS NULL
            AND ("recipe_version_id" IS NULL) = ("servings" IS NULL)
            AND ("servings" IS NULL OR "servings" BETWEEN 1 AND 12))
    );
