# ADR-0036: Cash-on-delivery limits and staff confirmation

- Status: Proposed
- Date: 2026-12-07
- Related: ADR-0034 (cash-on-delivery-only operation)

## Context
A COD order reserves stock and slot capacity, and is baked, without any money received. Nothing limited its size, how many one account could hold, or required anyone to check it with the customer.

## Decision
- **Two configurable positive limits:** `app.orders.cod.max-total` (BDT 3000; server-calculated total, delivery fee included, equal is allowed) and `app.orders.cod.max-active-orders` (2; statuses CONFIRMED, PREPARING, READY, OUT_FOR_DELIVERY, per account). Start-up fails on a non-positive value.
- **Checked inside the order transaction,** before any row is written or reserved. A transaction-scoped advisory lock keyed on the account serializes that account's COD placements. Lock order: account lock, order row, slot, ingredients.
- **Idempotency comes first.** After taking the lock the writer looks for the request's key again, so a duplicate that waited is replayed (or refused as `IDEMPOTENCY_KEY_REUSED`), not counted against itself.
- **409** `COD_TOTAL_LIMIT_EXCEEDED` and `COD_ACTIVE_ORDER_LIMIT_REACHED`.
- **CONFIRMED → PREPARING of a COD order needs a nonblank `reason`** on the existing status endpoint, else 422 `CUSTOMER_CONFIRMATION_REQUIRED`, before stock is consumed. It is stored in the status history and audit event. Contract 1.11.0; no migration.

## Consequences and limits
- Limits are per account, not per phone or address: a person with several accounts is not stopped.
- The quote does not check them; the customer learns at placement.
- The note records what staff typed; nothing verifies that the contact happened. There is no override.
- Lowering a limit does not affect existing orders.
- Rolling back removes the safeguards and loses no data.

## Alternatives considered
- **Locking the user row:** would also block unrelated writes to the account.
- **A database constraint or counter column:** needs a migration and upkeep on every status change.
