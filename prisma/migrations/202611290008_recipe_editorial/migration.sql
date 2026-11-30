-- F3.5: revisión editorial con estados, eventos auditables, publicación única e imágenes.
CREATE TYPE "app"."recipe_status" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

CREATE TYPE "app"."image_license" AS ENUM ('OWN', 'GENERATED', 'LICENSED');

ALTER TABLE "app"."recipe_versions" ADD COLUMN     "image_id" UUID,
ADD COLUMN     "status" "app"."recipe_status";

ALTER TABLE "app"."recipes" ADD COLUMN     "published_version_id" UUID;

CREATE TABLE "app"."recipe_version_events" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "actor_id" UUID,
    "from_status" "app"."recipe_status",
    "to_status" "app"."recipe_status" NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_version_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."recipe_images" (
    "id" UUID NOT NULL,
    "storage_path" VARCHAR(200) NOT NULL,
    "content_type" VARCHAR(32) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "license" "app"."image_license" NOT NULL,
    "credit" VARCHAR(200) NOT NULL,
    "uploaded_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_images_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "recipe_version_events_version_id_created_at_idx" ON "app"."recipe_version_events"("version_id", "created_at");

CREATE UNIQUE INDEX "recipe_images_storage_path_key" ON "app"."recipe_images"("storage_path");

CREATE UNIQUE INDEX "recipes_published_version_id_key" ON "app"."recipes"("published_version_id");

ALTER TABLE "app"."recipes" ADD CONSTRAINT "recipes_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "app"."recipe_versions"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_versions" ADD CONSTRAINT "recipe_versions_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "app"."recipe_images"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_version_events" ADD CONSTRAINT "recipe_version_events_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "app"."recipe_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_version_events" ADD CONSTRAINT "recipe_version_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "app"."recipe_images" ADD CONSTRAINT "recipe_images_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Integridad adicional no expresable en Prisma.
-- A lo sumo una versión en curso y una publicada por receta, aun frente a escritores concurrentes.
CREATE UNIQUE INDEX "recipe_versions_one_open" ON "app"."recipe_versions"("recipe_id") WHERE "status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED');
CREATE UNIQUE INDEX "recipe_versions_one_published" ON "app"."recipe_versions"("recipe_id") WHERE "status" = 'PUBLISHED';
ALTER TABLE "app"."recipe_version_events"
    ADD CONSTRAINT "recipe_version_events_reason" CHECK ("reason" IS NULL OR length(btrim("reason")) > 0);
ALTER TABLE "app"."recipe_images"
    ADD CONSTRAINT "recipe_images_content_type" CHECK ("content_type" = 'image/webp'),
    ADD CONSTRAINT "recipe_images_dimensions" CHECK ("width" BETWEEN 1 AND 1600 AND "height" BETWEEN 1 AND 1600 AND "bytes" > 0),
    ADD CONSTRAINT "recipe_images_credit" CHECK (length(btrim("credit")) >= 2);

-- La imagen forma parte del contenido inmutable; el estado es lo único editorial que cambia.
CREATE OR REPLACE FUNCTION "app"."recipe_versions_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW."recipe_id", NEW."version", NEW."title", NEW."search_key", NEW."description", NEW."steps",
        NEW."servings", NEW."group_code", NEW."tags", NEW."created_at", NEW."image_id")
       IS DISTINCT FROM
       (OLD."recipe_id", OLD."version", OLD."title", OLD."search_key", OLD."description", OLD."steps",
        OLD."servings", OLD."group_code", OLD."tags", OLD."created_at", OLD."image_id") THEN
        RAISE EXCEPTION 'Las versiones de receta son inmutables.' USING ERRCODE = '23514', CONSTRAINT = 'recipe_versions_immutable';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
        (OLD."status" = 'DRAFT' AND NEW."status" IN ('PENDING_REVIEW', 'ARCHIVED')) OR
        (OLD."status" = 'PENDING_REVIEW' AND NEW."status" IN ('APPROVED', 'DRAFT', 'ARCHIVED')) OR
        (OLD."status" = 'APPROVED' AND NEW."status" IN ('PUBLISHED', 'ARCHIVED')) OR
        (OLD."status" = 'PUBLISHED' AND NEW."status" = 'ARCHIVED')
    ) THEN
        RAISE EXCEPTION 'Transición editorial no permitida.' USING ERRCODE = '23514', CONSTRAINT = 'recipe_versions_transition';
    END IF;
    RETURN NEW;
END;
$$;

-- Versiones privadas sin estado editorial; las de catálogo siempre con estado.
CREATE FUNCTION "app"."recipe_versions_status_scope"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW."status" IS NULL) <> EXISTS (
        SELECT 1 FROM "app"."recipes" r WHERE r."id" = NEW."recipe_id" AND r."visibility" = 'PRIVATE'
    ) THEN
        RAISE EXCEPTION 'El estado editorial corresponde sólo al catálogo.' USING ERRCODE = '23514', CONSTRAINT = 'recipe_versions_status_scope';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "recipe_versions_status_scope" BEFORE INSERT ON "app"."recipe_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."recipe_versions_status_scope"();

-- El puntero publicado sólo puede apuntar a una versión PUBLISHED de la misma receta.
CREATE FUNCTION "app"."recipes_published_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."published_version_id" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "app"."recipe_versions" v
        WHERE v."id" = NEW."published_version_id" AND v."recipe_id" = NEW."id" AND v."status" = 'PUBLISHED'
    ) THEN
        RAISE EXCEPTION 'La versión publicada no es válida.' USING ERRCODE = '23514', CONSTRAINT = 'recipes_published_version';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "recipes_published_version" BEFORE INSERT OR UPDATE OF "published_version_id" ON "app"."recipes"
FOR EACH ROW EXECUTE FUNCTION "app"."recipes_published_version"();

REVOKE ALL ON TABLE "app"."recipe_version_events", "app"."recipe_images" FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."recipe_versions_status_scope"(), "app"."recipes_published_version"() FROM PUBLIC;
