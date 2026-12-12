# ADR-0038: One refresh cookie per session, explicit session ownership and targeted revocation

- Status: Proposed 2026-12-12 (CP3-R1b.1: contract and tests only; **not implemented**)
- Date: 2026-12-12
- Related: ADR-0023 (strict rotation, navigation recovery), ADR-0025 (family lock), ADR-0032 (`sid`), ADR-0037 (administrator MFA)
- Supersedes, once implemented: the single `refresh_token` cookie; ADR-0037 D4's sentence "Client must have signed out the prior session before beginning a new login"; the clearing of `XSRF-TOKEN` at logout.

The words MUST, MUST NOT and MAY are normative. `docs/api-contract.yaml` 1.13.0 is the wire form of this decision.

## Context
- There is one `refresh_token` cookie. Logout and refresh act on whatever it holds when the request is sent, and their responses set or clear it by name when they arrive. A late response can overwrite or delete a newer session's cookie, and a logout cannot name the session it means (CP3-R1a).
- `POST /auth/logout` answers 204 also for a missing or unknown token, so 204 does not show that anything was revoked.
- Backend session-family revocation under the account and family locks is already proven (CP3-R1a, 32/32).

## Decision

### 1. Session identity
- `sessionId` is the refresh family's UUID (the `sid` claim), in canonical form: 36 characters, lowercase, hyphenated.
- It is **not a secret and never an authority**. Nothing is read or revoked because a request names a session. Authority is a refresh credential (cookie value) whose stored hash belongs to **that** family.
- Every `AuthResponse` carries `sessionId`.
- The page MAY persist `sessionId`. It MUST NOT persist access tokens, refresh tokens, passwords, MFA challenge tokens or codes. No new persistent secret is introduced.

### 2. Refresh cookie
| Property | Value |
|---|---|
| Name | `bb_rt_<sessionId>` |
| Value | the opaque refresh token (unchanged format) |
| Attributes | `HttpOnly`; `Secure` (as `app.security.secure-cookies`); `SameSite=Strict`; `Path=/api/v1/auth`; no `Domain` |
| `Max-Age` | the token's remaining lifetime (ADR-0025) |
| Set by | successful `login` (200), `verifyMfa`, `refresh` |
| Cleared (`Max-Age=0`) by | confirmed `logout` of that session; the sign-in sweep; a refused `refresh` that carried that cookie |

A response MUST NOT set or clear the cookie of any other session, with the single exception of the sign-in sweep (section 6). No `__Host-` prefix: it requires `Path=/`, which would send every refresh cookie with every request.

### 3. Selecting the session
- `refresh` and `logout` carry `X-Session-Id: <sessionId>`.
- A present but non-canonical value, or more than one `X-Session-Id` header, is 400 `MALFORMED_REQUEST`: no lookup, no mutation, no `Set-Cookie`.
- The credential is the one cookie named `bb_rt_<sessionId>`. It is authorized only if its hash is stored and belongs to that family.
- Two or more cookies with that name are treated as no credential: nothing is revoked or rotated and no cookie is cleared.

### 4. Outcomes
`logout`:
| Case | Answer |
|---|---|
| Authorized credential: current, spent, already revoked or expired (row still stored) | 204; the family is revoked; `bb_rt_<sessionId>` cleared |
| Missing, unknown, mismatched or duplicated credential; no header and no usable legacy cookie | 401 `LOGOUT_UNCONFIRMED`; no mutation; **no `Set-Cookie`** |

- **204 means the server has confirmed that the named session is revoked.** Repeating it with the same retained credential is 204 again and changes no row.
- Logout MUST NOT set or clear `XSRF-TOKEN`: the cookie is shared by every session.
- A failure to revoke (database unavailable and the like) is a 5xx with no `Set-Cookie`.

`refresh`:
- 200 rotates that family only and sets `bb_rt_<sessionId>` and a new `XSRF-TOKEN`; `sessionId` equals the requested one.
- Every refusal is one 401 `INVALID_REFRESH_TOKEN`. A spent token still revokes its family (ADR-0023).
- A 401 clears `bb_rt_<sessionId>` exactly when the request carried exactly one cookie of that name, whatever the reason. None of those cookies can refresh again, and the rule depends only on what the request carried.

**No disclosure.** For missing or invalid credentials, the status, `code`, `detail` and the set of `Set-Cookie` headers MUST NOT depend on whether the named family is active, revoked, expired or unknown.

### 5. CSRF
- One shared `XSRF-TOKEN` cookie and `X-CSRF-Token` header, with the exact `Origin` allow-list, as today. A CSRF failure is 403 `CSRF_REJECTED`, before anything else is read, counted as a session outcome, or changed.
- A new value is set on every successful `login`, `verifyMfa` and `refresh`. The server never stores a value a client supplied.
- `Max-Age` is the longest configured absolute session lifetime (30 days by default) rather than one token's lifetime, so an 8-hour administrator session cannot make the shared cookie expire before another session's refresh cookie.
- **Bootstrap** `POST /api/v1/auth/csrf` (public, no body): requires an allowed `Origin` (else 403). If the request has no `XSRF-TOKEN` cookie it answers 204 and sets a new server-generated one; otherwise 204 and no `Set-Cookie`, so it never replaces a value in use. It reads and changes no session. `SameSite=Strict` and the same-origin policy keep another site from reading or planting the value.
- **Late rotations.** The page reads the cookie immediately before each send. On 403 `CSRF_REJECTED` it re-reads it (bootstrapping if absent) and retries **once**; a 403 changed nothing. A late response can change the shared value but no other session's refresh cookie.

### 6. Sign-in sweep
- Runs only after authentication has fully succeeded: customer `login` 200 and `verifyMfa` 200. A wrong password, 202 challenge, failed MFA, 403, 422 or 429 revokes nothing and sets no cookie.
- Candidates are the cookies **carried by that request**: a usable legacy cookie first, then cookies whose name is `bb_rt_<canonical UUID>`, in request order. Malformed names are ignored and never echoed. The new session is not a candidate.
- A family is revoked only if the carried value is a stored credential of exactly that family, of any account. A cookie that is unknown or mismatched is cleared and revokes nothing. Duplicated names are skipped.
- **At most ten candidates** are processed per sign-in. Each processed cookie that is done with is cleared, so a later sign-in reaches the rest.
- **Transactions.** The new session commits first, exactly as today (for MFA: challenge, replay counter, session and audit together). Each candidate family is then revoked in its **own** transaction, account lock then family lock (ADR-0025). No transaction holds two accounts, and a failed revocation cannot undo the sign-in or another revocation. Reason: the existing `LOGOUT` (no migration).
- The response carries `revokedSessionIds`: only families this request was authorized to revoke and that are confirmed revoked (including already revoked). **A missing id means unknown, not active.**
- `sweepComplete` is `false` if any candidate was left unprocessed: over the limit, duplicated, or its revocation failed. A failed one keeps its cookie. It is `true` otherwise. It says nothing about sessions the request did not carry.
- Login CSRF cannot be used to revoke: `SameSite=Strict` keeps the cookies off cross-site requests, a disallowed `Origin` is refused, and the body must be JSON.

### 7. Late responses and ownership in the page
- The server names in `Set-Cookie` only the sessions of section 2, so a late login, MFA, refresh or logout response cannot delete or replace an unrelated newer session.
- The page keeps its operation epochs, cancellation and stale-callback rejection. It applies a response only while its epoch is current, and a refresh or logout response only for the `sessionId` it asked about. A late response never adopts a session and never resolves another session's logout intention.
- The page records the intention to log out `sessionId` **before** sending. It is resolved only by 204 for that id or by that id appearing in `revokedSessionIds`. 401 `LOGOUT_UNCONFIRMED`, 403, 429, 5xx, a timeout and no answer leave it unresolved. An intention has no queue expiry.
- A session with an intention, resolved or not, is **never** restored or refreshed, even if its cookie later disappears or reappears.
- A new sign-in MAY proceed while an older logout is unresolved, provided the two stay isolated by `sessionId`.
- The page MUST NOT log out before sending credentials (ADR-0037 D4 is superseded on this point): that would let a failed sign-in end a session. It still clears its in-memory session before showing another account's sign-in.

### 8. Storage states the page must tell apart
| State | Meaning | What the person is told |
|---|---|---|
| Server-confirmed | 204, or the id is in `revokedSessionIds` | Signed out |
| Durable local logout | intention persisted; this browser will not restore it | Signed out on this browser; server confirmation pending |
| Unresolved | persisted, delivery failed or answered unconfirmed | Signed out on this browser; **not confirmed** by the server |
| Unprotected | the intention could not be persisted **and** the server did not confirm | A warning that reloading may sign this browser back in; close the browser or clear site data. The session ends at its absolute lifetime at the latest |

### 9. Time bounds (provisional)
Startup render waits at most 3 s for restoration; a lock wait is at most 10 s; a queued operation expires after 10 s; a request times out after 15 s. Logout intentions have no queue TTL. A startup restoration that was superseded or that the render stopped waiting for cannot later establish authentication. Aborting a request does not show that the server did nothing.

### 10. Protected content
F06 stands: signing out or losing a session removes protected content, including on the first frame of a back-forward cache restore. Its regression test must stay.

### 11. Supported browsers
Customer and administrator authentication require the Web Locks API and working `localStorage`. Without either, the page says so and does not sign in or restore; the per-tab fallback (`TabMutex`) MUST NOT be used silently. Expected floor for Web Locks: Chrome and Edge 69, Firefox 96, Safari and iOS Safari 15.4. **Release gate:** verify on real Safari (iOS and macOS) and Android Chrome, including private browsing; also decide what a browser that fails the check is told.

### 12. Cookie cleanup and capacity
| Case | Handling |
|---|---|
| Expired session | `Max-Age` removes the cookie |
| Revoked elsewhere (disable command, reuse) | cleared by its refused refresh or the next sweep |
| Abandoned response: the new cookie was stored but the page never used it | swept by the next sign-in |
| Abandoned response: the cookie was never stored | no credential exists; the family ends by expiry |
| Late refresh response after a sweep or logout | may store a dead cookie again; it cannot refresh; next refused refresh or sweep removes it |
| Duplicate names | never used; not cleared (the server cannot address the other cookie) |
| Malformed names | ignored, never echoed; expire on their own |
| Browser eviction (per-domain cookie limits) | that session is signed out; nothing is revoked by it |
| Tombstone cookies | none are introduced; clearing uses `Max-Age=0` |
| Request-header limit | each cookie is about 90 bytes; with the server's default header limit (8 KB) several dozen are needed to fail every `/api/v1/auth` request. A sweep keeps the normal count at one. Recovery from an overfull jar is clearing site data |

Work per request is bounded: one credential lookup for refresh and logout, at most ten candidates per sign-in. Nothing depends on an unbounded sweep.

### 13. Logout abuse protection
- A separate fixed-window policy `app.rate-limits.policies.logout`, per client IP, in the existing `RateLimiter`, checked after CSRF and before any lookup.
- Over the limit: 429 with `Retry-After`, no lookup, no mutation, no `Set-Cookie`. It is **not** a confirmation, and it cannot stop the page recording its intention, which happens before sending.
- **The limit and window are an open owner decision.** They are not chosen here. Carrier NAT puts many customers behind one address, so the value needs that in mind.

### 14. Legacy transition (one forced re-sign-in)
- The old `refresh_token` cookie **never refreshes** under this contract. A refresh without a matching `bb_rt_` cookie is 401 and leaves the legacy cookie alone.
- It may revoke only its own family: (a) `logout` **without** `X-Session-Id` (204 and `refresh_token` cleared, else 401 `LOGOUT_UNCONFIRMED`), or (b) the next sign-in's sweep. With `X-Session-Id` present, the legacy cookie is not consulted.
- Window: `app.security.legacy-cookie.accept-until`, an absolute instant. Unset means not accepted. Proposed value: **production release instant + 30 days**, written into the release record as a date.
- After it, the legacy cookie is not read at all. By then every legacy family is past its absolute lifetime (30 days at most), so nothing is left live; the code and property are removed in the first release after the date.

## Impossibility boundaries
These remain, and the page must be truthful about them:
- If a logout's response is applied (cookie removed) but lost to the page, a retry has no credential and can only get `LOGOUT_UNCONFIRMED`. The intention stays unconfirmed; the session is not restored.
- If persistence and delivery both fail, nothing in the browser can prevent restoration after a reload.
- A lost sign-in response can leave a session nobody holds, or revoke carried sessions without the person getting the new one.
- A rotation response lost in the network still ends that session at its next refresh (ADR-0023).
- Because `XSRF-TOKEN` is shared, a change in it no longer shows **which** session's rotation landed. A wrong guess can present a spent token, which revokes that family: it fails closed, by signing out.
- Script running in the page can call these operations; `HttpOnly` only keeps it from reading the credentials.
- Logout affects one session, not other devices.

## Release requirements
- Backend, regenerated API client and frontend ship together, as one stop-and-start deployment of the single API instance. No mixed old and new instances; open tabs must load the new bundle.
- Until then the branch is **not mergeable or deployable**: the contract and the generated client differ, and the contract tests fail.
- Release gates: browsers (section 11), the logout limit (section 13), the legacy date (section 14), a real-browser run of late and lost responses.

## Consequences
- Logout names its session; its success means something.
- Everyone signs in once more after the release.
- A new public operation, `POST /auth/csrf`, and new required response fields.
- Signing in ends the other sessions this browser holds (today the page does that itself, before sending credentials).

## Alternatives considered
- **Keep one cookie and send an expected session id.** Protects the request, not the late response (CP3-R1a, D).
- **A separate revocation secret kept in storage.** Would confirm logout after the cookie is gone, but is a new persistent credential, which is excluded.
- **A CSRF cookie per session.** More cookies for no added protection; the shared value is safe to retry.
