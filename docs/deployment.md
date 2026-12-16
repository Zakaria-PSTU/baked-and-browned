# Deployment — Baked & Browned

**Status:** repository configuration, verified locally with `infra/verify/verify-deployment.sh`. It is **not** staging or production acceptance: no real domain, certificate, host, CDN or device has been involved. Production is on hold.

Settings are listed in [launch-readiness.md](launch-readiness.md), the order of work in [staging-runbook.md](staging-runbook.md), and day-two procedures in [operations.md](operations.md).

## 1. Shape

```
browser ──HTTPS──> Caddy (infra/proxy/Caddyfile) ──private network──> API (one instance) ──> PostgreSQL 17
                     └─ serves the built web app                        └─ proof volume, keyring
```

Only the proxy is reachable from outside. **The API port must be reachable from the proxy alone:** the API believes `X-Forwarded-For` from any private-network peer (`server.forward-headers-strategy: native`), so anything else that can reach port 8080 can choose the address it is rate-limited as.

The repository does not yet provide: an image build, a registry, a production compose file or runtime manifest, a deploy workflow or process supervision.

## 2. Proxy

Caddy 2.10. Environment:

| Variable | Meaning |
|---|---|
| `BB_SITE_ADDRESS` | The site's host name. Caddy obtains a certificate and redirects HTTP to HTTPS. Required. |
| `BB_API_UPSTREAM` | `host:port` of the API on the private network. Required. |
| `BB_WEB_ROOT` | Directory holding `frontend/dist/baked-and-browned-web/browser`. Required. |
| `BB_HSTS_MAX_AGE` | Seconds; default 86400 (one day). Raise it only once HTTPS is proven: browsers remember it. |
| `BB_TLS_DIR` | Optional TLS snippets. Verification uses `tls internal`; leave unset in production. |

Keep Caddy's `/data` directory on a persistent volume, or each restart requests new certificates and can hit the issuer's limits.

### Caching

| Response | `Cache-Control` |
|---|---|
| `main-`, `chunk-`, `styles-`, `polyfills-`, `worker-` + 8-character hash | `public, max-age=31536000, immutable` |
| A hashed name that does not exist | 404, never the SPA page |
| `index.html`, every SPA route, `media/`, `fonts/`, `favicon.ico` | `no-cache` (revalidated) |
| `/api/*`, `/actuator/health*` | what the API sends (`no-store`), else `no-store` |
| Proxy errors and the 431 below | `no-store` |

Deploy new hashed files **before** switching `index.html`, and keep the previous build's files for a while: a tab opened before a release still asks for the old chunk names.

### Limits

| Limit | Value | Answer |
|---|---|---|
| `Cookie` header on `/api/*` | 6,000 bytes | 431 `REQUEST_HEADERS_TOO_LARGE`; the web app tells the person to clear this site's data |
| All request headers | 64 KB | 431 |
| Request body, multipart | 6 MB (the API's limit; a proof is at most 5 MB) | 413 |
| Request body, other | 1 MB | 413 |

The API's own header limit is 8 KB and answers a bare 400. A session cookie is about 90 bytes, so 6,000 bytes is more than 60 sessions in one browser. A very large non-cookie header can still reach that 400.

### Trusted-proxy boundary

The proxy is the edge: it replaces whatever `X-Forwarded-*` a client sends, and strips `Forwarded`, `X-Forwarded-Port` and `X-Real-IP`. **With a CDN or load balancer in front**, set Caddy's `trusted_proxies` to its published ranges, or every visitor is rate-limited as one address. Then repeat check 13 of the staging runbook from two networks.

Rate limits are counted per client address and per API instance. People behind one carrier or office NAT share a bucket (login 10 per 5 minutes, register 5 per 15 minutes, logout 30 and CSRF bootstrap 60 per minute). IPv6 clients can rotate addresses within their prefix.

### Errors, headers and logs

- Proxy errors answer with a generic problem body and no internal detail.
- Sent: `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, and on documents a `Content-Security-Policy` (same origin only; inline styles allowed for Angular; the build's one inline script by hash; product images from any `https:` host). An Angular upgrade can change that script: `infra/verify/check-csp.mjs` then fails, in CI and in the verification script, and the hash in the Caddyfile must be updated. No violation reporting endpoint is configured.
- Access and error logs carry no request or response headers (cookies, tokens, CSRF values, session ids) and no query strings. Paths do carry order ids; treat the logs as personal data.

## 3. API settings this adds

| Setting | Meaning |
|---|---|
| `SPRING_FLYWAY_USER` / `_PASSWORD` | The schema owner `bb_owner`; `SPRING_DATASOURCE_USERNAME` is the runtime role `bb_app` (`infra/db/roles.sql`). Set the same variables for the `provision-admin` command. |
| `APP_SECURITY_LEGACYCOOKIE_ACCEPTUNTIL` | See below. |

## 4. Legacy-cookie cutover

Earlier builds kept one `refresh_token` cookie. It never refreshes now; until the accept-until instant it can only sign its own session out (ADR-0038 section 14).

- **If an earlier build was ever served from this origin to real browsers:** at release, set `APP_SECURITY_LEGACYCOOKIE_ACCEPTUNTIL` to the cutover instant plus 30 days, in ISO-8601 with a zone (for example `2030-01-31T00:00:00Z`; this is a format example, not a date). Remove the variable after that instant.
- **If this is the first release on the origin:** no browser holds such a cookie; leave it unset.
- No cutover date has been chosen. The verification script proves the variable binds: unset gives 401, a future instant gives 204.

## 5. Verify locally

```sh
(cd backend && ./mvnw -B -ntp -DskipTests package)
(cd frontend && npm ci && npm run build)
infra/verify/verify-deployment.sh backend/target/backend-0.0.1-SNAPSHOT.jar frontend/dist/baked-and-browned-web/browser
```

It starts PostgreSQL, the API under `prod` (cash on delivery, SMS disabled) and Caddy on a private Docker network with synthetic data, then removes what it created. It needs Docker, curl, openssl, Node and free ports 9443 and 9080. It checks start-up refusal, the database roles, caching and headers, paths that try to get round the proxy's routing, the 431 and body limits, the legacy-cookie setting, forwarded-header spoofing, per-client throttling, log redaction, and a backup, restore and later migration.

CI runs it on every pull request. A separate job scans the history for secrets (gitleaks) and the runtime dependencies for known vulnerabilities (`npm audit`, high or critical; OSV for Java, any severity), so a newly published advisory can fail CI without a code change. Development-only npm packages are not gated.

`BB_CADDYFILE=<copy>` runs it against another proxy configuration, to see it fail on a broken one.

## 6. Still needs a real environment

- A real domain and certificate; HSTS duration.
- The host's or CDN's own header, body and caching behaviour, and `trusted_proxies`.
- Shared-address and IPv6 throttling with real networks.
- Safari (macOS, iOS) and Android Chrome on physical devices. Desktop emulation does not count.
- Content-Security-Policy with the real catalogue images and, when enabled, the payment redirect.
