# ADR-0034: Cash-on-delivery-only, SMS-disabled operation

- Status: Proposed
- Date: 2026-12-06
- Related: ADR-0016 (SMS notices), ADR-0027 (live SMS provider), ADR-0030 (production readiness check), ADR-0015 (additive migrations), ADR-0012 and ADR-0018 (online payment), ADR-0022 (manual payment). ADR-0033 is unrelated and unchanged.

## Context
- The owner approved a first operating mode with **cash on delivery only and no SMS**. SSLCommerz, SSL Wireless, provider verification and the outbound-IP test (B2) stay deferred.
- Until now production refused to start without SSL Wireless credentials (ADR-0027, ADR-0030), and every customer notice assumed an `SmsSender` exists. Removing the credentials would have meant either a refusal or a fake sender, and a fake sender pretends customers were told.
- This ADR does not approve a public commercial launch.
- **Scope restriction (owner decision):** SMS-disabled mode is for the **initial cash-on-delivery-only deployment**. Switching an existing live environment that already takes online or manual payments into this mode is **unsupported** until safe transition safeguards exist. Nothing in the code detects or blocks such a switch.

## Decision
- **A setting, `app.notifications.sms.mode`,** with two values: `ssl-wireless` (the default, today's behaviour) and `disabled`. Values are case-insensitive; an unknown value is refused.
- **`disabled` must be written down.** Production never falls back to it because credentials are missing: without the setting, missing credentials are still refused, before any database access.
- **Disabled mode refuses contradictions** (production start-up check and, in every profile, a bean that fails the context): `ssl-wireless.enabled=true`, an API token or sender id, SSLCommerz enabled, or manual accounts configured. Unrelated readiness checks (HTTPS origins, JWT key, proof directory) all still apply.
- **Disabled mode has no `SmsSender` bean at all.** The fake sender is conditional on the mode, and was already refused under `prod`. Nothing in the process can send, or pretend to send, an SMS.
- **A start-up warning** states that SMS is disabled, every notice is recorded as SKIPPED and only cash on delivery is offered. It names no credential.
- **COD-only is enforced by the backend and shown by the frontend.** One rule (`PaymentAvailability`) decides what is offered: cash on delivery always; manual only with accounts and not in disabled mode; online only with an active gateway and not in disabled mode. The payment-methods list, order placement (the existing 409 codes `ONLINE_PAYMENT_UNAVAILABLE` and `MANUAL_PAYMENT_UNAVAILABLE`) and payment initiation all use it, so a hand-written request cannot reach a method the screen hides. Payment adapters are kept, not deleted or rewritten.

## Notices: SKIPPED
- **Migration V19** (additive) adds the `SKIPPED` status, `skipped_at` and `skip_reason` (only `SMS_DISABLED`). A check constraint makes SKIPPED agree with those columns and forbids a SKIPPED notice from carrying a provider, a provider message id, a sent time or a failure.
- **Delivery in disabled mode** never calls a provider. It stores a SKIPPED notice (recipient and text fixed as for any notice) in one statement, `INSERT ... ON CONFLICT DO NOTHING` on `UNIQUE (outbox_event_id, channel)`, and only then returns, which completes the outbox event. A failure to store propagates, so the event stays pending and is retried with backoff. A repeated or concurrent event changes nothing and creates no second notice.
- **Existing PENDING notices** (created while SMS was on) become SKIPPED the next time their outbox event is delivered. SENT, FAILED, EXPIRED and SKIPPED notices are never touched.
- **SKIPPED is final** (the existing final-state trigger covers it). Switching SMS on later never sends a skipped notice, and never rewrites it as sent. Customers skipped while SMS was off are not retroactively messaged.
- **Event deduplication is unchanged.**

## Visibility and customer wording
- **Admin:** the order detail lists each notice (kind, status, times, reason; never the phone number or text), with SKIPPED visibly distinct from SENT, FAILED, EXPIRED and PENDING and a plain statement that the customer was not told by SMS. The dashboard shows how many notices were skipped today (Asia/Dhaka) when there are some. No notification portal is added.
- **Customer:** `GET /api/v1/notifications/channels` (authenticated) returns `{sms: boolean}`. The order page, payment-return page and refund card promise an SMS only when it is `true`; while it is unknown or false they say to check the order page. No support phone, email or response time is invented.

## Payment safety when switching an environment to COD-only
- Online and manual orders already placed, their payment rows, refunds and reconciliation cases are **kept**. Nothing is deleted or rewritten.
- With SSLCommerz disabled, no gateway adapter exists. A late provider callback is answered 400 `UNKNOWN_PROVIDER` and the reconciliation worker records that no adapter exists and eventually opens an AMBIGUOUS_STATUS case. Money is not silently lost, but it is **not settled automatically either**.
- Admin payment verification and refund recording are not gated by the mode and still work.
- **Unsupported:** switching an environment that has had live online or manual payments. The runbook (section 11) lists what such a switch would strand, but is not an approved procedure. This ADR adds no safeguard that blocks the switch; designing one needs product decisions about in-flight orders and is a separate follow-up.

## Rollback and compatibility
- V19 is additive. `ALTER TYPE ... ADD VALUE` cannot be undone, so the enum value stays after an application rollback.
- **Verified** (a scratch copy of the previous release on the V19 schema) against the previous release's code on the V19 schema: its delivery treats any status other than PENDING as final, so a SKIPPED notice is never sent, never errors and never blocks its outbox event; new notices still send and leave the new columns empty. The previous release's own tests that assert "exactly migrations V1–V18" fail on a V19 database (2 assertions: the migration list and the count); no runtime behaviour fails. The previous release cannot **record** SKIPPED, and it refuses to start in production without SSL Wireless credentials, so rolling back a disabled-mode environment requires supplying them or staying on this release (fail-safe, not silent).
- **All instances must be switched to the same mode together.** A mixed fleet would send for some notices and skip others. The deployment is a single instance (architecture), so this is an operational note.
- The API contract moves to 1.9.0: new endpoint, new schemas, a required `notices` array in the admin order detail (a response field, compatible for clients) and an optional dashboard count.

## Amendments to earlier ADRs (take effect when this ADR is accepted)
- **ADR-0016:** "an `SmsSender` always exists" no longer holds; in disabled mode none does, and delivery records SKIPPED.
- **ADR-0027:** "in production SSL Wireless credentials are mandatory" becomes "mandatory unless `app.notifications.sms.mode=disabled` is set explicitly". The notice statuses gain SKIPPED beside SENT, FAILED and EXPIRED.
- **ADR-0030:** the readiness check gains the disabled-mode rules above (contradictions refused, warning, no fallback from missing credentials).

## Reactivation
To enable SMS later: accept ADR-0027, complete provider verification and B2, set the mode back to `ssl-wireless` (or remove it) with credentials, restart. Skipped notices stay skipped.

## Limits
- COD staff confirmation and cash caps are a separate slice and are not part of this decision.
- Customers are not told by any channel other than the order page. Whether the business should phone customers is a business decision outside this change.
- The admin cannot re-send a skipped notice; there is no such command.
- A notice still PENDING when SMS is switched off is ended as SKIPPED even if an earlier attempt may have reached the provider (a crash between sending and recording SENT). "Skipped" then means "not recorded as sent". Switching a fresh environment avoids this.
- Not verified here: the spec checker and loader tests (they need Python, run by CI).
