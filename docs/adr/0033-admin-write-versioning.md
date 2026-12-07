# ADR-0033: Version the records an admin edits, so an old copy cannot overwrite a newer one

- Status: Proposed
- Date: 2026-12-06
- Related: ADR-0013 (admin operations in the contract), ADR-0014 (customer and admin DTOs are distinct), ADR-0015 (additive migrations)

## Context
- Categories, products, delivery zones, customization groups and customization options are edited with a `PATCH` that **replaces the whole record**.
- Nothing recorded which copy of the record an edit was made from. Two admins editing the same record, or one admin with an old tab, silently overwrote each other: a price change could be undone by someone correcting a description.
- Stock adjustment sets an **absolute** on-hand quantity under a row lock. The lock serializes writers but cannot tell that the admin typed the new figure from an old one, so consumption between reading and saving was overwritten.
- No admin screens for these records exist yet. The only API writer in the repository is the catalogue loader, which creates and never updates.

## Decision
- **Migration V18** adds `version BIGINT NOT NULL DEFAULT 0` to `categories`, `products`, `delivery_zones`, `customization_groups` and `customization_options`.
- **The entities map it with JPA `@Version`.** Every update is written as `UPDATE ... SET ..., version = n+1 WHERE id = ? AND version = n`, so the database applies at most one of two writes made from the same version.
- **Admin responses carry `version`; the five `PATCH` bodies accept it** (ignored on create). Public responses are unchanged.
- **The service compares the sent version with the loaded one** and refuses a difference with 409 `STALE_VERSION`. This catches a copy that was old before the request arrived. A change committed after that comparison is caught by the versioned `UPDATE`, which gives the same status and code. Neither check is sufficient alone.
- **A refused write changes nothing.** The failure happens inside the service transaction, which rolls back, audit event included, before the response is written.
- **Stock adjustment accepts `expectedOnHand`,** compared after the row lock is held. A difference is refused with 409 `STALE_ON_HAND`.
- **Both preconditions are optional** in this step. The contract checker refuses new required request fields against the v1.0 baseline, and existing clients must keep working.
- **A no-op writes nothing.** An update whose values equal the stored ones issues no `UPDATE`: the version and `updated_at` stay, and nothing is audited. A no-op naming an outdated version, or an outdated `expectedOnHand`, is still refused. Because it writes nothing, a no-op that overlaps another change succeeds and can return the record as it was before that change; the next write with that version is refused.
- **The contract is 1.8.0.** `adminCreateProduct` and `adminUpdateProduct` now declare the `AdminProduct` body the server already returned, without which a client could not see the new version.

## Behaviour
| Request | Outcome |
|---|---|
| `version` equals the current one | 200, version moves by one if anything changed |
| `version` is outdated, or higher than the current one | 409 `STALE_VERSION` |
| Two overlapping writes to one record from the same version | one 200, one 409 `STALE_VERSION` |
| No `version`, nobody else writing | 200, as before |
| No `version`, overlapping another write to the same record | one of them now gets 409 `STALE_VERSION` instead of silently winning |

## Consequences and limits
These are open items, not resolved ones.
- **A client that omits the precondition is not protected** against overwriting a change it has not seen. It is protected only against a write that overlaps its own.
- **Existing callers send no version.** The manual zone procedure in the staging runbook and the loader README sends none, so it is not protected against a stale overwrite. The catalogue loader only creates and sends none.
- **The admin screens, when built, must send `version` and `expectedOnHand` on every write,** and must reload on 409.
- **`PATCH` still replaces the whole record.** Omitted fields still take their defaults or null (an omitted category `active` becomes `true`).
- **Not versioned:** product customization assignments, disallowed combinations, option recipes, and delivery slots. These writes behave as before. Product recipes are not covered by this ADR either, but are versioned separately (ADR-0035). A product's `version` does not move when its assignments or recipe change.
- **Inactive customization options are still lost** if a client saves a product's assignments from what it read, because the read lists active options only. No editor may do that round trip until a full assignment read exists.
- **A group's version covers the group row only,** not its options. Creating an option while another request changes the group's selection type is still possible, as before.
- **`expectedOnHand` compares a quantity, not a version.** Stock that changed and returned to the same figure (ABA) is not detected. It also says nothing about `reserved`; the rule that on-hand never goes below reserved is unchanged.
- **Only application writes move the version.** SQL run by hand, or a later bulk or native update of these tables, must move it too.
- **Rolling back to the previous release** is safe for data (it ignores the columns) but removes the protection.

## Alternatives considered
- **`If-Match` and `ETag`.** Standard, but list endpoints would need a per-item tag in the body anyway, and the generated client handles a body field with no extra code.
- **`updated_at` as the token.** Categories, groups and options have no such column, and a timestamp is a weaker identity than a counter.
- **Pessimistic locks held while the admin edits.** Locks cannot span requests, and a forgotten tab would block everyone.
- **A version trigger in the database.** It would cover hand-written SQL, but Hibernate would not know the new value without an extra read, and no application path writes these tables with SQL today.
- **A version on ingredients.** Reservations and consumption update ingredient rows constantly; a row version would refuse adjustments because `reserved` moved, which the admin did not set.
