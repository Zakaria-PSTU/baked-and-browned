# Launch readiness — Baked & Browned

A checklist for the first production deployment, and for every new environment. Deployments run with `SPRING_PROFILES_ACTIVE=prod`. For the order of work and the verification steps on a staging environment, see [staging-runbook.md](staging-runbook.md). Proxy and cutover: [deployment.md](deployment.md); administrators, backups and monitoring: [operations.md](operations.md).

**What the "If wrong" column means:**
- **refused:** the app does not start, and the message names the setting (`ProductionReadinessCheck`, ADR-0030, or the component noted).
- **warned:** the app starts and logs a warning.
- **not checked:** verify it by hand, using the "How to verify" column.

Secrets come only from the platform's secret store, never from files in the repository or the image.

## 1. Settings

### Web origin, cookies and sessions
| Setting (environment variable) | What it is | Supplied by | If wrong | How to verify |
|---|---|---|---|---|
| `APP_SECURITY_ALLOWED_ORIGINS` | Exact https origins of the web app, allowed to refresh and log out | Operator | refused (https only, not localhost) | Sign in on the real site, wait more than 15 min, and keep using it without being signed out |
| `app.security.secure-cookies` | `Secure` flag on the refresh and XSRF cookies | Default `true` | refused if `false` | Browser dev tools: both cookies show *Secure* |
| `APP_SECURITY_JWT_PRIVATE_KEY` | PKCS#8 PEM RSA key (2048 bits or more) that signs access tokens | Secret store | refused if missing or not a valid key (before the database is touched); refused if `allow-ephemeral-key=true` | Restart the app: signed-in users stay signed in |
| `app.security.jwt.issuer` / `audience` | Token issuer and audience | Defaults | not checked | Match the production API domain |
| Same-origin hosting | The web app and `/api` are served from one origin, behind HTTPS | Operator | not checked | Open the site and check that API calls go to the same origin and refresh cookies are sent |
| Staging and other `prod` environments | Every environment run with the `prod` profile, staging included, needs a real HTTPS domain: the readiness check refuses `http://` and localhost origins and addresses | Operator | refused | Plan staging on its own HTTPS subdomain before the first deploy |
| `APP_SECURITY_LEGACYCOOKIE_ACCEPTUNTIL` | Until when the former `refresh_token` cookie may still sign out (never refresh): cutover + 30 days, only if an earlier build reached real browsers ([deployment.md](deployment.md), section 4) | Operator | unset: not accepted | |
| `SPRING_FLYWAY_USER` / `_PASSWORD` | Schema owner, separate from the runtime database user (`infra/db/roles.sql`) | Operator, secret store | migrations run as the runtime user, which then needs DDL rights | As `bb_app`, `CREATE TABLE` is refused |
| Trusted proxy | `X-Forwarded-For/-Proto` honoured only from internal proxies (`server.forward-headers-strategy: native`) | Platform | not checked | Rate limits apply per real client IP |

### Database and files
| Setting | What it is | Supplied by | If wrong | How to verify |
|---|---|---|---|---|
| `SPRING_DATASOURCE_URL` / `_USERNAME` / `_PASSWORD` | PostgreSQL 17 | Operator, secret store | startup fails to connect | The Flyway migrations V1–V23 apply on first start |
| `APP_PAYMENTS_PROOF_STORAGE_DIRECTORY` | Private volume for manual-payment proof files, outside any web root | Operator | refused (absolute path required) | Upload a proof, and check that it is on the volume and in the backups |
| Backups | Database and proof volume, together | Operator | not checked | Restore once, before launch |

### Payments
| Setting | What it is | Supplied by | If wrong | How to verify |
|---|---|---|---|---|
| `APP_PAYMENTS_ONLINE_RETURN_URL` | `https://<site>/orders/{orderId}/payment`, where the browser lands after the hosted page | Operator | refused (https only, not localhost) | Pay online once; the browser comes back to the site |
| `APP_PAYMENTS_ONLINE_API_BASE_URL` | Public https origin of the API | Operator | refused (https only, not localhost) | As above |
| `APP_PAYMENTS_SSLCOMMERZ_ENABLED`, `_STORE_ID`, `_STORE_PASSWORD`, `_IPN_URL`, `_FALLBACK_CUSTOMER_EMAIL` | SSLCommerz gateway (ADR-0012) | Business (merchant account), secret store | refused when enabled with values missing | One real low-value payment, then a refund |
| `APP_PAYMENTS_SSLCOMMERZ_BASE_URL` | **Defaults to the sandbox** | Operator | refused when the gateway is enabled with the sandbox or no address | Set it to the live SSLCommerz URL from the merchant panel |
| `app.payments.manual.accounts` | bKash / Nagad / bank receiving accounts shown at checkout (ADR-0022) | Business | warned if no accounts and no online gateway (cash on delivery only) | Checkout shows the right account numbers |

### SMS (ADR-0027, ADR-0034)
| `APP_NOTIFICATIONS_SMS_MODE` | `ssl-wireless` (default) or `disabled`. **`disabled` is for the initial cash-on-delivery-only deployment** (switching an existing live payment-enabled environment into it is unsupported, ADR-0034): no SMS is sent, each notice is recorded as SKIPPED, and SSL Wireless settings, SSLCommerz and manual accounts must all be absent | Owner decision | an unknown value, or a contradiction with the settings above, is refused before the database is touched; a startup warning names the mode | Startup log shows the SMS-disabled warning; place a cash order and see it in the admin order's "Customer notices" as not sent |
| Setting | What it is | Supplied by | If wrong | How to verify |
|---|---|---|---|---|
| `APP_NOTIFICATIONS_SMS_SSL_WIRELESS_ENABLED=true`, `_API_TOKEN`, `_SENDER_ID` | SSL Wireless ISMS Plus | Business account, secret store | refused if not enabled, or the token or sender id is missing (before the database is touched); the https scheme and sender id length are checked by the adapter later in startup | One approved real test SMS |
| Outgoing IP allowlisting | The server's fixed egress IP is allowlisted in the ISMS Plus portal | Operator and SSL Wireless | not checked | The test SMS is delivered, not rejected |

## 2. People and access
- [ ] First ADMIN provisioned with the operator command (README, "Provisioning admins").
- [ ] A **second** ADMIN provisioned: whoever requests a refund can never approve it (ADR-0017).
- [ ] Operators know how to disable an account (`ADMIN_PROVISION_MODE=disable`, ADR-0029). Since ADR-0037 (8B.3), `disable`, `enable`, `additional`, `mfa-reset`, `mfa-recover-compromised` and `mfa-rewrap` require the authorizer's password **and** a fresh one-time code from a protected file (`PROVISIONER_TOTP_CODE_FILE`); rehearse the applicable commands on staging.
- [ ] **Launch blocker:** a key-rotation drill on staging (`mfa-rewrap` exists, undrilled), and an implemented and rehearsed recovery procedure for the loss of every administrator factor. The owner-approved policy direction is recorded in ADR-0039, which remains Proposed; formal ADR acceptance, implementation and staging rehearsal are pending. See [operations.md](operations.md), sections 2 and 3.
- [ ] Alerts on the `admin.*` and `account.*` audit events, and a periodic review of the ADMIN list.
- [ ] **Launch blocker:** administrator MFA enforced (ADR-0037). The backend enforces it (checkpoint 8B.2: an administrator's password yields a challenge, only an accepted code opens a session, and V23 ends the old administrator sessions; checkpoint 8B.3: operator commands need a code, factor reset exists, and production start-up validates the keyring), but the Angular sign-in (8C) does not exist yet, so no administrator can sign in through the web app. Deploy the backend and the web app together, never an older backend beside this one. Also required: two enrolled ADMINs with verified sign-in, a keyring backed up apart from the database and kept on a Linux host's ext4, XFS, Btrfs, tmpfs or overlay file system (MFA is refused on any other platform or file system, so the production backend and operator commands must run on Linux, and so must a local backend for administrator sign-in once enforced), a key-rotation drill, and a tested recovery from the loss of every admin factor.
  - **`APP_SECURITY_MFA_KEYRING_FILE` is mandatory in production** (8B.3): production refuses to start, before the database is touched, without a usable keyring (Linux, an owner-only file outside the repository, an active key), and refuses to start after the database is reachable if any stored factor names a key the keyring lacks or cannot be opened. There is no fallback key, no ephemeral key, no reuse of the JWT key and no flag to skip the check. Customer sign-in is unaffected, but the application does not start.
  - **Two verified administrator sign-ins before launch.** Provision and enroll two ADMINs, and verify that each can sign in using a real authenticator. The last-usable-administrator guard requires an enabled ADMIN with an ACTIVE factor that can be authenticated and decrypted using the configured keyring. Possession of the authenticator must be verified operationally.
  - **Transitional offline bootstrap.** The first command is permitted only before any ADMIN exists. Initial and subsequent authorized factor enrollment use trusted non-web commands with password verification and TOTP confirmation. Additional administrator provisioning, account status changes, factor reset and compromise recovery require an authenticated enrolled administrator with fresh TOTP proof.
  - **No executable all-admin-loss recovery procedure.** If no administrator retains a usable authenticator and decryptable factor, ordinary privileged recovery cannot proceed. Production startup also refuses unreadable stored factors. When another usable administrator remains, the trusted operator recovery procedure can reset an affected factor. Back up the keyring separately from the database, verify restoration and maintain at least two enrolled administrators. The owner has approved the ADR-0039 policy direction, but ADR-0039 remains Proposed; formal acceptance, implementation and a successful staging rehearsal are still required. Until then, all-admin-loss recovery remains a launch blocker and MUST NOT be improvised.
  - **Factor reset** (`mfa-reset`) needs a distinct enabled, enrolled ADMIN and an out-of-band identity check by the operator (the application records the statement but cannot verify it). A *suspected compromise* disables the account (whatever factor it holds) and it is restored only by `mfa-recover-compromised` (R1): a different enrolled ADMIN authorizes it with password and code, a new password is set, and the person must enroll afresh before any sign-in. Rehearse reset, recovery and enrollment on staging. The recovery decision (who approves a return to service) is the owner's, outside the application.
  - "Usable" for the last-administrator guard means a factor that **opens under the keyring**, not just a row (R1): confirm both launch administrators really sign in.
  - Cryptographic availability: a key retired from the keyring while a factor still names it locks that administrator out (and fails production start-up). Rewrap first (`mfa-rewrap`).

## 3. Decisions still open
- [x] ADR-0023, 0024, 0025, 0028, 0029 and 0030 Accepted (2026-11-21).
- [ ] ADR-0018 (SSLCommerz): rerun the gateway contract suite against the sandbox, and decide the high-risk rule.
- [ ] ADR-0027 (SSL Wireless): get the provider's answers and send one approved real message, then accept.
- ADR-0026 (key-bound refresh tokens) stays future work.
- [ ] Real Safari (iOS) and Android Chrome checked: sign-in, refresh after a reload, checkout, payment return (QA-01 / ADR-0023).
- [ ] Delivery zones: fees set and activated (the seeded zones are inactive and have no fee).
  - **Procedure:** the six shipped zones are configured by hand through the admin API, as in [staging-runbook.md](staging-runbook.md), section 7, step 6. The commands are in [the loader README](../tools/catalogue-loader/README.md#shipped-delivery-zones-configure-by-hand).
  - **Business-owner approval** (recorded by the owner, outside this repository), for each zone:
    - [ ] Zone code and name confirmed, and no near-duplicate of an existing zone (for example `Dhanmondi Area` next to `Dhanmondi`).
    - [ ] Delivery fee approved, in BDT, two decimals, zero or more.
    - [ ] Minimum order amount approved, or none (`null`).
    - [ ] Sort order approved (it sets the order customers see).
    - [ ] Activation approved. Activating a zone makes it available to customers at checkout.
    - Approved by (business owner): ______________________  Date: ____________
  - **Independent second-person review** (a different person from the one who makes the change) of the approved values against the record in the admin API, before the first write, and again after the GET that follows it.
    - Reviewed by: ______________________  Date: ____________
  - **Evidence to keep:** the approval names and dates, the `DELIVERY_ZONE_UPDATED` audit events, and the loader dry run showing `NOOP` for every zone. Any `DRIFT` is a stop condition.
  - **Do not record fee or minimum values in this repository.** Keep them in the business's own records.

## 4. Launch-day smoke test
1. The app starts, and the startup log shows no readiness warning, or only the one you expect.
2. `GET /actuator/health` returns UP.
3. Register a customer, sign in, and reload after 15 minutes: still signed in.
4. Place an order with each enabled payment method. With SMS enabled the customer receives the SMS notices; with `APP_NOTIFICATIONS_SMS_MODE=disabled` only cash on delivery is offered, no SMS is sent, the admin order shows the notices as skipped, and the customer page says to check it for status.
5. An ADMIN marks the order through to delivery. A second ADMIN approves a test refund, and the refund is recorded as sent.

## 5. Outstanding blockers and limits (5 December 2026)

The platform is **not production-ready**. A local release candidate was verified: see [qa/2026-12-05-f7-f9-verification.md](qa/2026-12-05-f7-f9-verification.md).

- [ ] Genuine product photographs with rights, and the real catalogue and prices. The illustrative preview photographs are not approved for production.
- [ ] Signature products chosen.
- [ ] Hero video (packaging and products confirmed) and editorial banner approved.
- [ ] Delivery zones and fees confirmed and activated (section 3).
- [ ] Production administrators provisioned, two of them (section 2).
- [ ] SMS and payment sandbox verification; ADR-0018 and ADR-0027 accepted (section 3). Deferred while operating cash-on-delivery-only with SMS disabled (ADR-0034, Proposed): this operating mode is **not** approval of a public commercial launch.
- [ ] COD staff confirmation and cash caps are built (ADR-0036, Proposed): the owner confirms the limits (`app.orders.cod.max-total` BDT 3000, `app.orders.cod.max-active-orders` 2) and who confirms orders with customers, and how.
- [ ] Hosting provisioned, including the SPA fallback ([staging-runbook.md](staging-runbook.md), section 6).
- [ ] B2, the outbound-IP test for the SMS allowlist: blocked and not executed.
- [ ] Safari, Android, real-device and screen-reader verification.
