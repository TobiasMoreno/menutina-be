-- F3.1: alimentos normalizados por forma comestible, rubro, perecibilidad, fuente y alias.
CREATE TYPE "app"."ingredient_form" AS ENUM ('FRESH', 'FROZEN', 'CANNED', 'DRY', 'FLOUR', 'PROCESSED');

CREATE TYPE "app"."perishability" AS ENUM ('PERISHABLE', 'SHELF_STABLE');

-- Valores transitorios para filas existentes. db:seed completa las filas de la semilla
-- (revision = 1) y los defaults se eliminan para exigir valores explícitos.
INSERT INTO "app"."shopping_categories" ("code", "label")
SELECT 'otros', 'Otros' WHERE EXISTS (SELECT 1 FROM "app"."ingredients")
ON CONFLICT ("code") DO NOTHING;

ALTER TABLE "app"."ingredients" ADD COLUMN     "form" "app"."ingredient_form" NOT NULL DEFAULT 'FRESH',
ADD COLUMN     "perishability" "app"."perishability" NOT NULL DEFAULT 'PERISHABLE',
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "search_key" VARCHAR(120) NOT NULL DEFAULT '',
ADD COLUMN     "shopping_category" VARCHAR(32) NOT NULL DEFAULT 'otros',
ADD COLUMN     "source" VARCHAR(120) NOT NULL DEFAULT 'Semilla de desarrollo Menutina',
ADD COLUMN     "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "app"."ingredients"
SET "search_key" = btrim(regexp_replace(translate(lower("name"), 'áéíóúüñàèìòù', 'aeiouunaeiou'), '\s+', ' ', 'g'));

ALTER TABLE "app"."ingredients" ALTER COLUMN "form" DROP DEFAULT,
ALTER COLUMN "perishability" DROP DEFAULT,
ALTER COLUMN "search_key" DROP DEFAULT,
ALTER COLUMN "shopping_category" DROP DEFAULT,
ALTER COLUMN "source" DROP DEFAULT;

CREATE TABLE "app"."ingredient_aliases" (
    "ingredient_id" VARCHAR(64) NOT NULL,
    "alias" VARCHAR(80) NOT NULL,
    "search_key" VARCHAR(80) NOT NULL,

    CONSTRAINT "ingredient_aliases_pkey" PRIMARY KEY ("ingredient_id","search_key")
);

CREATE INDEX "ingredient_aliases_search_key_idx" ON "app"."ingredient_aliases"("search_key");

CREATE INDEX "ingredients_search_key_id_idx" ON "app"."ingredients"("search_key", "id");

ALTER TABLE "app"."ingredients" ADD CONSTRAINT "ingredients_shopping_category_fkey" FOREIGN KEY ("shopping_category") REFERENCES "app"."shopping_categories"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."ingredient_aliases" ADD CONSTRAINT "ingredient_aliases_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."ingredients"
    ADD CONSTRAINT "ingredients_id_format" CHECK ("id" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    ADD CONSTRAINT "ingredients_search_key" CHECK ("search_key" <> '' AND "search_key" = lower("search_key")),
    ADD CONSTRAINT "ingredients_source" CHECK (length(btrim("source")) >= 2),
    ADD CONSTRAINT "ingredients_revision" CHECK ("revision" >= 1);
ALTER TABLE "app"."ingredient_aliases"
    ADD CONSTRAINT "ingredient_aliases_search_key" CHECK ("search_key" <> '' AND "search_key" = lower("search_key"));

REVOKE ALL ON TABLE "app"."ingredient_aliases" FROM PUBLIC;
