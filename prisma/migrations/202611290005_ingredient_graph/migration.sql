-- F3.2: alérgenos propios, clase de alimentación, cobertura revisada y grafo de derivados.
ALTER TABLE "app"."ingredients" ADD COLUMN     "coverage_reviewed_at" TIMESTAMPTZ(3),
ADD COLUMN     "diet_class" "app"."diet_type";

CREATE TABLE "app"."ingredient_allergens" (
    "ingredient_id" VARCHAR(64) NOT NULL,
    "allergen_code" VARCHAR(32) NOT NULL,

    CONSTRAINT "ingredient_allergens_pkey" PRIMARY KEY ("ingredient_id","allergen_code")
);

CREATE TABLE "app"."ingredient_components" (
    "parent_id" VARCHAR(64) NOT NULL,
    "component_id" VARCHAR(64) NOT NULL,

    CONSTRAINT "ingredient_components_pkey" PRIMARY KEY ("parent_id","component_id")
);

CREATE INDEX "ingredient_components_component_id_idx" ON "app"."ingredient_components"("component_id");

ALTER TABLE "app"."ingredient_allergens" ADD CONSTRAINT "ingredient_allergens_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."ingredient_allergens" ADD CONSTRAINT "ingredient_allergens_allergen_code_fkey" FOREIGN KEY ("allergen_code") REFERENCES "app"."allergens"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."ingredient_components" ADD CONSTRAINT "ingredient_components_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "app"."ingredients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."ingredient_components" ADD CONSTRAINT "ingredient_components_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "app"."ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."ingredients"
    ADD CONSTRAINT "ingredients_reviewed_diet" CHECK ("coverage_reviewed_at" IS NULL OR "diet_class" IS NOT NULL);
ALTER TABLE "app"."ingredient_components"
    ADD CONSTRAINT "ingredient_components_not_self" CHECK ("parent_id" <> "component_id");

-- Barrera contra ciclos para cualquier escritor. El bloqueo serializa las ediciones del grafo
-- para que dos transacciones concurrentes no cierren un ciclo entre ambas.
CREATE FUNCTION "app"."ingredient_components_acyclic"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('app.ingredient_components'));
    IF EXISTS (
        WITH RECURSIVE reach(id) AS (
            SELECT NEW.component_id
            UNION
            SELECT c.component_id FROM "app"."ingredient_components" c JOIN reach r ON c.parent_id = r.id
        )
        SELECT 1 FROM reach WHERE id = NEW.parent_id
    ) THEN
        RAISE EXCEPTION 'El grafo de componentes no admite ciclos.' USING ERRCODE = '23514', CONSTRAINT = 'ingredient_components_acyclic';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "ingredient_components_acyclic" AFTER INSERT OR UPDATE ON "app"."ingredient_components"
FOR EACH ROW EXECUTE FUNCTION "app"."ingredient_components_acyclic"();

REVOKE ALL ON TABLE "app"."ingredient_allergens", "app"."ingredient_components" FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."ingredient_components_acyclic"() FROM PUBLIC;
