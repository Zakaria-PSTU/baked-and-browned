# F7–F9 verification and release readiness (5 December 2026)

Baseline `main` `0eba1e4`, branch `feature/ui-f7-f9-release-readiness` (uncommitted when written).

## Verdict

**Ready as a local release candidate. Not production-ready.** No unresolved critical or major defect was found within the local scope below. The final correction (R1) fixed checkout registration continuity and focus after **Review total**; two low items are deferred. The production blockers are unchanged.

## Environment

Windows 11, JDK 25, Node 24.22.3, headless Google Chrome. Real API (`dev` profile) with a disposable Testcontainers PostgreSQL 17. The ordinary production build was served by a temporary static server with an SPA fallback and a same-origin `/api` proxy. The fake gateway page exists only in development builds, so online payment ran on `ng serve`. For the disposable API only, rate limits were raised by environment variables, the web origins were set to the test ports, and a `TEST ONLY` transfer account was configured. No security setting in the repository changed.

## Final checks (final source)

| Check | Result |
|---|---|
| Frontend unit tests | 352/352 (35 files; baseline 330; 22 new), rerun after R1 |
| Lint, format check, `api:check` | pass |
| Production build | pass; initial 456.03 kB (115.63 kB transfer) |
| Backend `./mvnw verify` | 652/652, build success; not rerun for R1 (backend and API contract unchanged) |
| Spec consistency | pass |
| Compose config | pass |
| Catalogue loader | 119 tests pass, 2 skipped on Windows; mypy strict clean (Python 3.14; CI uses 3.11 on Linux and allows no skip) |

CI has not run on this branch: nothing is committed or pushed.

## Browser verification against the real API

| Area | Result |
|---|---|
| Direct routes, SPA fallback, signed-out guards, preview isolation, local timing | 18/18 |
| Homepage to order history, customization, pricing, snapshots, triple click, lost response and retry, ownership, refresh origin and CSRF, logout, cookie replay, expired and revoked sessions, cancellation | 31/31 |
| 320px checkout, names, headings, overflow, keyboard-only order, reduced motion | 11/11 |
| Transfer submit, admin approve and reject, refund approve and record, admin pages | 12/12 |
| Fake gateway: success; failure then retry; lost callback then reconciliation | pass |
| Fake gateway: cancel, late payment after expiry, reconciliation case resolved by refund | 5/5 |

Console errors seen were the expected ones: 404 for a missing product and for another customer's order, one injected connection reset, and 401 after forced expiry and revocation.

Local, unthrottled timing at 390px: home, menu and product loaded in under 0.3 s with about 130 kB of script. The home page also transfers about 1.25 MB of hero media.

### What was real and what was simulated

- **Real:** API, database, authentication, pricing, stock and slot reservation, order, payment, refund and expiry workflows.
- **Simulated:** the payment provider (fake gateway). No money moved; refunds were only recorded. SMS used the in-memory sender.
- **Forced:** late payment and session expiry by changing timestamps in the disposable database; the lost response by aborting the browser request after the server handled it.

### The earlier refresh 403

It is the CSRF origin check working as designed. `/auth/refresh` and `/auth/logout` accept only the exact origins in `APP_SECURITY_ALLOWED_ORIGINS` (default `http://localhost:4200`). Verified: foreign origin 403, missing CSRF header 403, configured origin 200. To serve the web app locally on another port, add that origin when starting the API.

## Final correction (R1)

- **Registration from checkout** now returns to checkout after the account is created and signed in. The checkout return address is carried from **Log in** to **Create an account** and back. Registration follows `/checkout` only, validated with the existing `safeReturnUrl`; anything else, and direct registration, lands on **My account**. Login behaviour is unchanged.
- **Focus** moves to the **Your order** heading after **Review total**, one Tab before **Place order**. It deliberately does not land on that button, so a repeated key press cannot place an order.
- **No earlier assertion changed.** The existing test that expects `/account` covers direct registration, which keeps that destination. (An earlier note implied it covered the checkout flow.)
- **Payment and refund information** on cancelled, expired and delivered paid orders is covered by new tests: "Paid online." and the refund note remain.
- **Browser check** against the real API and the served production build, 390px: 15/15. Guest checkout to registration to checkout; cart quantity, option and message unchanged; failed registration stays on the form; no order from registering or from a second Enter; three unsafe return addresses go to My account; direct registration and login return unchanged.
- The tables below record the pre-R1 browser runs; they were not repeated.

## Defect register

| ID | Severity | Finding | Status |
|---|---|---|---|
| F6-1 | Medium | The floating back-to-top button could sit over the right end of a delivery-time row at 320px (overlap not re-measured before the fix) | Fixed: the rows are marked keep-clear; unit test; browser sweep 0 of 7 positions covered |
| F6-2 | Major | A cancelled order kept "Thank you! Your order is placed." | Fixed: hidden on cancelled, expired and delivered orders; tests |
| F6-3 | Major | A cancelled cash order still said to pay on delivery | Fixed: same rule; tests |
| F7-1 | Medium | A guest who registered from the checkout login prompt landed on **My account**, not back on checkout | Fixed in R1: tests and browser check |
| F7-2 | Low | The back-to-top button can still sit over other content on phones, for example the right end of a payment-choice row or an amount in the order summary | Deferred |
| F7-3 | Low | After **Review total**, focus fell to the page body | Fixed in R1: focus moves to the order summary; screen-reader announcement not verified |
| F6-4 | Low | The checkout phone field is prefilled in `+880` form | Deferred (existing) |

## Not verified

- Safari (macOS and iOS), Firefox, Android Chrome, any real device, any screen reader, zoom and reflow, an automated accessibility audit.
- SSLCommerz sandbox and SSL Wireless; any live payment or message.
- Hosting: the real proxy, TLS, SPA fallback, `Secure` cookies on a public domain, forwarded headers, backup and restore.
- Throttled-network performance and load.
- Natural 15-minute access-token expiry in the browser (refresh-on-401 is covered by unit and backend tests; reload refresh was verified).
- A browser run under the `prod` profile (its start-up checks are covered by backend tests).

## Deferred enhancements

Lighter hero media for mobile data; a repository-owned end-to-end browser suite; deployment artifacts (Dockerfile, production Compose, proxy configuration, backup scripts).

## Production blockers

See [launch-readiness.md](../launch-readiness.md), section 5.
