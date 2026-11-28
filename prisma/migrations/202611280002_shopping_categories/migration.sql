CREATE TABLE "app"."shopping_categories" (
    "code" VARCHAR(32) NOT NULL PRIMARY KEY,
    "label" VARCHAR(64) NOT NULL
);
REVOKE ALL ON TABLE "app"."shopping_categories" FROM PUBLIC;
