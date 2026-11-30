-- F3.3: composición trazable por 100 g comestibles y factores de conversión con fuente.
CREATE TYPE "app"."food_state" AS ENUM ('RAW', 'COOKED');

CREATE TYPE "app"."factor_kind" AS ENUM ('DENSITY', 'UNIT_WEIGHT', 'EDIBLE_FRACTION', 'YIELD');

CREATE TYPE "app"."nutrient" AS ENUM ('KCAL', 'PROTEIN', 'CARBS', 'FAT');

CREATE TABLE "app"."ingredient_nutrients" (
    "ingredient_id" VARCHAR(64) NOT NULL,
    "nutrient" "app"."nutrient" NOT NULL,
    "state" "app"."food_state" NOT NULL,
    "per_100g" DECIMAL(10,4) NOT NULL,
    "source" VARCHAR(160) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingredient_nutrients_pkey" PRIMARY KEY ("ingredient_id","nutrient","state")
);

CREATE TABLE "app"."ingredient_factors" (
    "ingredient_id" VARCHAR(64) NOT NULL,
    "kind" "app"."factor_kind" NOT NULL,
    "from_state" "app"."food_state" NOT NULL,
    "to_state" "app"."food_state" NOT NULL,
    "value" DECIMAL(16,6) NOT NULL,
    "source" VARCHAR(160) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingredient_factors_pkey" PRIMARY KEY ("ingredient_id","kind","from_state","to_state")
);

ALTER TABLE "app"."ingredient_nutrients" ADD CONSTRAINT "ingredient_nutrients_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."ingredient_factors" ADD CONSTRAINT "ingredient_factors_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."ingredient_nutrients"
    ADD CONSTRAINT "ingredient_nutrients_value" CHECK ("per_100g" >= 0),
    ADD CONSTRAINT "ingredient_nutrients_source" CHECK (length(btrim("source")) >= 2);
ALTER TABLE "app"."ingredient_factors"
    ADD CONSTRAINT "ingredient_factors_value" CHECK ("value" > 0),
    ADD CONSTRAINT "ingredient_factors_source" CHECK (length(btrim("source")) >= 2),
    ADD CONSTRAINT "ingredient_factors_states" CHECK (
        CASE "kind"
            WHEN 'YIELD' THEN "from_state" = 'RAW' AND "to_state" = 'COOKED'
            WHEN 'EDIBLE_FRACTION' THEN "from_state" = 'RAW' AND "to_state" = 'RAW' AND "value" <= 1
            ELSE "from_state" = "to_state"
        END
    );

REVOKE ALL ON TABLE "app"."ingredient_nutrients", "app"."ingredient_factors" FROM PUBLIC;
