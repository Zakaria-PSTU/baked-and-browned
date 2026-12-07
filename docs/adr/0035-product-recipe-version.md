# ADR-0035: Version the product recipe, carried in ETag and If-Match

- Status: Proposed
- Date: 2026-12-07
- Related: ADR-0033 (admin write versioning), ADR-0015 (additive migrations)

## Context
- `PUT /admin/products/{id}/ingredients` replaces a whole recipe (delete, then insert) under the product row lock. The lock serializes writers but cannot tell that the admin edited an old copy, so a stale replacement silently overwrote a newer one.
- The recipe is a bare JSON array, and the v1.0 contract checker refuses breaking changes, so the version cannot move into the body.

## Decision
- **Migration V20** adds `products.recipe_version BIGINT NOT NULL DEFAULT 0`. It is separate from `products.version` (V18), so a product detail edit and a recipe edit do not refuse each other.
- **GET** returns the recipe version as the `ETag` header (`"3"`); the body is unchanged. Lines and version are read in one REPEATABLE READ snapshot, so they cannot come from different replacements.
- **PUT** accepts an optional `If-Match`. After taking the product row lock, the service compares it with the stored version and refuses a difference with 409 `STALE_VERSION`, before anything is written. The comparison, the rewrite and the increment share one transaction, so a refusal or failure changes nothing, audit event included. Of two overlapping replacements from the same version, one succeeds and one gets 409.
- **Every successful replacement advances the version,** with or without `If-Match`, so a legacy client that sends none still invalidates other readers. A replacement identical to the stored recipe also advances it.
- An `If-Match` that is not a quoted number, including a blank one, is refused with 422 `INVALID_PRECONDITION`; `*` or an absent header means no precondition.
- The contract is 1.10.0, additive.

## Consequences and limits
- A client that omits `If-Match` is not protected against overwriting a change it has not seen.
- Only `RecipeService.replace` moves the version; SQL run by hand must do it too.
- Option recipes are not versioned.
- Rolling back to the previous release is safe for data but removes the protection.

## Alternatives considered
- **A `version` in the response body:** breaks the array shape existing clients parse.
- **Reusing `products.version`:** a name or price edit would refuse an unrelated recipe save.
- **A trigger on `product_ingredients`:** would cover hand-written SQL, but fires per row and needs statement-level care; no other application path writes the table.
