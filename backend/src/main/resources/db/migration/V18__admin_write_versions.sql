-- Optimistic concurrency for the records an ADMIN edits (ADR-0033). The version is maintained by
-- the application's persistence layer, which writes `... WHERE id = ? AND version = ?`, so an
-- edit made from an older copy of a row cannot overwrite a newer one. Existing rows start at 0.
-- An UPDATE made by hand does not move the version.
ALTER TABLE categories ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE delivery_zones ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE customization_groups ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE customization_options ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
