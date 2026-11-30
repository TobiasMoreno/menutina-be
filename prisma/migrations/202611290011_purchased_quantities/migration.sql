-- F7.2: cantidad comprada por plan, semana del plan, alimento, unidad de compra y estado.
-- Los requeridos no se guardan: se proyectan desde las comidas vigentes en cada lectura.
CREATE TYPE "app"."purchase_unit" AS ENUM ('G', 'ML', 'UNIT');

CREATE TABLE "app"."purchased_quantities" (
    "plan_id" UUID NOT NULL,
    "week" SMALLINT NOT NULL,
    "ingredient_id" VARCHAR(64) NOT NULL,
    "unit" "app"."purchase_unit" NOT NULL,
    "state" "app"."food_state" NOT NULL,
    "purchased" DECIMAL(16,6) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchased_quantities_pkey" PRIMARY KEY ("plan_id","week","ingredient_id","unit","state")
);

ALTER TABLE "app"."purchased_quantities" ADD CONSTRAINT "purchased_quantities_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "app"."meal_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."purchased_quantities" ADD CONSTRAINT "purchased_quantities_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."purchased_quantities"
    ADD CONSTRAINT "purchased_quantities_amount" CHECK ("purchased" >= 0),
    ADD CONSTRAINT "purchased_quantities_week" CHECK ("week" BETWEEN 0 AND 4);

REVOKE ALL ON TABLE "app"."purchased_quantities" FROM PUBLIC;
