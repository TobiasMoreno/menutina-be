BEGIN;
ALTER TABLE app.purchased_quantities ADD COLUMN month VARCHAR(7);
-- Las marcas anteriores sólo identificaban la semana. Conservar el total en el mes inicial.
UPDATE app.purchased_quantities q
SET month = to_char(p.start_date + 7 * q.week, 'YYYY-MM')
FROM app.meal_plans p WHERE p.id = q.plan_id;
ALTER TABLE app.purchased_quantities
    ALTER COLUMN month SET NOT NULL,
    ADD CONSTRAINT purchased_quantities_month CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    DROP CONSTRAINT purchased_quantities_pkey,
    ADD PRIMARY KEY (plan_id, week, month, ingredient_id, unit, state);
COMMIT;
