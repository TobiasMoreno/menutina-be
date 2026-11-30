-- F3.4: recetas con versiones inmutables, líneas validadas por ID y favoritos.
CREATE TYPE "app"."measure_unit" AS ENUM ('G', 'KG', 'ML', 'L', 'UNIT');

CREATE TYPE "app"."recipe_visibility" AS ENUM ('PRIVATE', 'CATALOG');

CREATE TYPE "app"."recipe_origin" AS ENUM ('USER', 'EDITORIAL');

CREATE TABLE "app"."recipes" (
    "id" UUID NOT NULL,
    "visibility" "app"."recipe_visibility" NOT NULL,
    "origin" "app"."recipe_origin" NOT NULL,
    "owner_id" UUID,
    "current_version_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "recipes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."recipe_versions" (
    "id" UUID NOT NULL,
    "recipe_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "search_key" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "steps" TEXT[],
    "servings" SMALLINT NOT NULL,
    "group_code" VARCHAR(32) NOT NULL,
    "tags" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "recipe_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."recipe_lines" (
    "version_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "ingredient_id" VARCHAR(64) NOT NULL,
    "quantity" DECIMAL(16,6) NOT NULL,
    "unit" "app"."measure_unit" NOT NULL,
    "state" "app"."food_state" NOT NULL,
    "note" VARCHAR(120),

    CONSTRAINT "recipe_lines_pkey" PRIMARY KEY ("version_id","position")
);

CREATE TABLE "app"."recipe_favorites" (
    "user_id" UUID NOT NULL,
    "recipe_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_favorites_pkey" PRIMARY KEY ("user_id","recipe_id")
);

CREATE UNIQUE INDEX "recipes_current_version_id_key" ON "app"."recipes"("current_version_id");

CREATE INDEX "recipes_owner_id_deleted_at_idx" ON "app"."recipes"("owner_id", "deleted_at");

CREATE INDEX "recipe_versions_search_key_idx" ON "app"."recipe_versions"("search_key");

CREATE UNIQUE INDEX "recipe_versions_recipe_id_version_key" ON "app"."recipe_versions"("recipe_id", "version");

CREATE INDEX "recipe_lines_ingredient_id_idx" ON "app"."recipe_lines"("ingredient_id");

CREATE INDEX "recipe_favorites_recipe_id_idx" ON "app"."recipe_favorites"("recipe_id");

ALTER TABLE "app"."recipes" ADD CONSTRAINT "recipes_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- NO ACTION se verifica al final de la sentencia: permite borrar receta y versiones en cascada.
ALTER TABLE "app"."recipes" ADD CONSTRAINT "recipes_current_version_id_fkey" FOREIGN KEY ("current_version_id") REFERENCES "app"."recipe_versions"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_versions" ADD CONSTRAINT "recipe_versions_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "app"."recipes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_versions" ADD CONSTRAINT "recipe_versions_group_code_fkey" FOREIGN KEY ("group_code") REFERENCES "app"."recipe_groups"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_versions" ADD CONSTRAINT "recipe_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_lines" ADD CONSTRAINT "recipe_lines_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "app"."recipe_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_lines" ADD CONSTRAINT "recipe_lines_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "app"."ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_favorites" ADD CONSTRAINT "recipe_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_favorites" ADD CONSTRAINT "recipe_favorites_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "app"."recipes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
ALTER TABLE "app"."recipes"
    ADD CONSTRAINT "recipes_owner_visibility" CHECK (("visibility" = 'PRIVATE') = ("owner_id" IS NOT NULL)),
    ADD CONSTRAINT "recipes_origin_visibility" CHECK (("visibility" = 'PRIVATE') = ("origin" = 'USER'));
ALTER TABLE "app"."recipe_versions"
    ADD CONSTRAINT "recipe_versions_version" CHECK ("version" >= 1),
    ADD CONSTRAINT "recipe_versions_servings" CHECK ("servings" BETWEEN 1 AND 24),
    ADD CONSTRAINT "recipe_versions_title" CHECK (length("title") >= 3 AND "search_key" <> ''),
    ADD CONSTRAINT "recipe_versions_steps" CHECK (cardinality("steps") BETWEEN 1 AND 30),
    ADD CONSTRAINT "recipe_versions_tags" CHECK ("tags" IS NOT NULL AND cardinality("tags") <= 10);
ALTER TABLE "app"."recipe_lines"
    ADD CONSTRAINT "recipe_lines_quantity" CHECK ("quantity" > 0),
    ADD CONSTRAINT "recipe_lines_position" CHECK ("position" BETWEEN 0 AND 39);

-- Una versión publicada o usada por un plan nunca cambia: editar crea otra versión.
-- Sólo se admiten cambios de columnas no editoriales (autor desvinculado al borrar su cuenta).
CREATE FUNCTION "app"."recipe_versions_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW."recipe_id", NEW."version", NEW."title", NEW."search_key", NEW."description", NEW."steps",
        NEW."servings", NEW."group_code", NEW."tags", NEW."created_at")
       IS DISTINCT FROM
       (OLD."recipe_id", OLD."version", OLD."title", OLD."search_key", OLD."description", OLD."steps",
        OLD."servings", OLD."group_code", OLD."tags", OLD."created_at") THEN
        RAISE EXCEPTION 'Las versiones de receta son inmutables.' USING ERRCODE = '23514', CONSTRAINT = 'recipe_versions_immutable';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "recipe_versions_immutable" BEFORE UPDATE ON "app"."recipe_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."recipe_versions_immutable"();

CREATE FUNCTION "app"."recipe_lines_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Las líneas de una versión son inmutables.' USING ERRCODE = '23514', CONSTRAINT = 'recipe_lines_immutable';
END;
$$;
CREATE TRIGGER "recipe_lines_immutable" BEFORE UPDATE ON "app"."recipe_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."recipe_lines_immutable"();

-- La versión vigente debe pertenecer a la misma receta.
CREATE FUNCTION "app"."recipes_current_version_owned"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."current_version_id" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "app"."recipe_versions" v WHERE v."id" = NEW."current_version_id" AND v."recipe_id" = NEW."id"
    ) THEN
        RAISE EXCEPTION 'La versión vigente pertenece a otra receta.' USING ERRCODE = '23514', CONSTRAINT = 'recipes_current_version_owned';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "recipes_current_version_owned" BEFORE INSERT OR UPDATE OF "current_version_id" ON "app"."recipes"
FOR EACH ROW EXECUTE FUNCTION "app"."recipes_current_version_owned"();

REVOKE ALL ON TABLE "app"."recipes", "app"."recipe_versions", "app"."recipe_lines", "app"."recipe_favorites" FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."recipe_versions_immutable"(), "app"."recipe_lines_immutable"(), "app"."recipes_current_version_owned"() FROM PUBLIC;
