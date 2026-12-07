-- Optimistic concurrency for a product's recipe (ADR-0035). The recipe lives in product_ingredients
-- rows, which have no row version of their own, and it is replaced as a whole, so the token sits
-- on the product. It is separate from products.version (V18): editing a product's details must not
-- refuse a recipe save, nor the reverse. RecipeService moves it on every replacement, under the
-- product row lock. Existing rows start at 0. SQL run by hand does not move it.
ALTER TABLE products ADD COLUMN recipe_version BIGINT NOT NULL DEFAULT 0;
