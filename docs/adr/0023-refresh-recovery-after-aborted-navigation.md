# ADR-0023: Strict refresh rotation with browser-side recovery from aborted navigations

- Status: Accepted 2026-11-21 (revision 4, with the 2026-11-21 amendment below; supersedes revisions 1–3 on the unmerged `bugfix/qa-01` branch)
- Date: 2026-11-20
- Related: ADR-0025 (absolute session lifetime and revocation synchronization), ADR-0026 (key-bound refresh tokens, future)

## Context
QA-01 found:
1. The SPA keeps its access token in memory only, so every full page load calls `restore()`, which rotates the refresh token.
2. If a navigation, reload or tab close aborts that `POST /auth/refresh` after the server has rotated and committed, the browser drops the response and its `Set-Cookie`.
3. The next page presents the spent token. Reuse detection revokes the whole family and signs the user out.

Revisions 1–3 accepted the spent token again for a short window: IP + User-Agent bound, then up to 2 retries in 30 s. A security review rejected that: anyone holding a copy of the spent token, and the User-Agent, which travels in the same request, could obtain a live token within the window. Bounding the count and the time does not make a used-token replay safe.

## Decision
1. **The server keeps strict rotation.** Presenting a spent refresh token always revokes the family. There is no retry window and no migration for QA-01.
2. **The browser stops losing rotations to navigation.**
   - The refresh request is sent with `fetch(…, { keepalive: true })`, so the browser completes it, and applies its `Set-Cookie`, even after the page unloads.
   - Before sending, the SPA writes an in-flight marker to `localStorage`: `{ ts, xsrf }`, where `xsrf` is the readable `XSRF-TOKEN` value at that moment (not a secret).
3. **Recovery on the next page.**
   - Before any refresh, the SPA checks for a marker, inside the existing cross-tab Web Lock.
   - If the marker is younger than a wait budget (proposed 5 s), the SPA waits until `XSRF-TOKEN` changes, which shows the rotation completed and its cookies are stored, or until the budget runs out. Then it refreshes normally.
   - An older marker is discarded without waiting. The marker is always removed afterwards.
4. **Implementation note.** Angular 22's `HttpClient` honours `keepalive` only with the fetch backend (`withFetch()`), and the app uses the default XHR backend. The proposal is a native `fetch` for the single refresh call in `AuthService`. It already runs outside the auth interceptor, and this avoids switching every request to the fetch backend.

## Implementation (branch `bugfix/qa-01-refresh-recovery`, 2026-11-20)
- **`REFRESH_TRANSPORT`** (`frontend/src/app/core/auth/refresh-transport.ts`) sends the single refresh call as a native `fetch(…, { keepalive: true, credentials: 'same-origin' })` with `X-CSRF-Token`.
  - A non-2xx answer becomes an `HttpErrorResponse` with that status, and a network failure or an abort becomes status 0, so `AuthService` and the interceptor are unchanged.
  - Tests substitute an `HttpClient`-backed transport (`refresh-transport.testing.ts`).
- **`RefreshRecovery`** (`refresh-recovery.ts`) keeps the marker `bb.auth.refresh-in-flight.v1` = `{ ts, xsrf }` in `localStorage`. All storage access is guarded; a blocked storage only disables recovery.
- **`AuthService.refresh`, inside the `bb-auth-refresh` Web Lock:**
  1. Wait for an interrupted refresh: the budget is 5 s from the marker's `ts`, and the cookie is polled every 100 ms.
  2. Read the CSRF cookie.
  3. Write the marker.
  4. Send.
  5. Clear the marker on any HTTP response.
- **Two corrections found by the real-app probe** (`docs/qa/probes/qa-01-spa-recovery-probe.mjs`):
  1. An unload rejects the page's `fetch` promise while the keepalive request continues. The marker is therefore **kept on status 0**; clearing it there signed the user out after a navigation.
  2. The waiting page **keeps the marker until its wait ends**. Removing it first signed the user out after rapid reloads in Chrome and WebKit, when the waiting page was itself reloaded.
- **Real app, production build** (`ng build`), API with process-only overrides (`secure-cookies=false`, raised login, register and refresh limits). The proxy holds the refresh response 1.5 s after the API rotated, or drops it:

| Scenario | Chrome 145 | Firefox 137 | WebKit 18.4 (Windows) |
|---|---|---|---|
| Plain load | signed in | signed in | signed in |
| Navigation 150 ms into the refresh | recovered (1.8 s) | recovered (2.5 s) | recovered (2.0 s) |
| Two reloads 100 ms apart, then a load | recovered | recovered | recovered |
| Tab closed, new tab | recovered | recovered | recovered |
| Two tabs at once | both signed in | both signed in | both signed in |
| Response dropped (known limit) | signed out | signed out | signed out |

- **Still required before production:**
  - Safari on iOS and macOS, and Android Chrome. Not available on the Windows test machine; tracked as a launch item.
  - Same-origin production hosting. The app calls `/api/v1` relative; a cross-origin API would need a CORS preflight for the keepalive request, which is untested.

## Evidence (2026-11-20, local API with production auth code; proxy holding or dropping the refresh response after the server rotated)

| Scenario | Chrome 147 | Firefox 137 | WebKit 18.4 (Windows) |
|---|---|---|---|
| Plain fetch, navigation 150 ms later (QA-01 today) | signed out (401) | signed out | signed out |
| keepalive fetch, navigation | recovered: XSRF changed after ~1.4 s, then 200 | recovered (~1.4 s) | recovered (~1.4 s) |
| keepalive, 3 navigations 100 ms apart | recovered | recovered | recovered |
| keepalive, tab closed, new tab opened | recovered | recovered | recovered |
| Two tabs at once, no lock (control) | one 401, session ended | same | same |
| Two tabs with the Web Lock | both 200 | both 200 | both 200 |
| Response lost in the network (connection dropped) | signed out | signed out | signed out |
| Slow response (3.5 s) within the 5 s budget | recovered | recovered | recovered |
| Slow response (7 s) beyond the budget | signed out | signed out | signed out |
| Stale marker (60 s old) | ignored, no wait, 200 | same | same |
| Orphan marker, nothing in flight | waited the full budget once, then 200 | same | same |
| XSRF cookie changes on every refresh | yes | yes | yes |

- The tests ran on `http://localhost` with `secure-cookies=false` for this local process only. WebKit does not expose `Secure` cookies to `http://localhost` pages; production is HTTPS.
- WebKit is Playwright's Windows build, not Safari on macOS or iOS. Before production, recovery must be re-run on Safari on iOS and macOS, and on Android Chrome.

## Consequences
- The navigation, reload and tab-close cases of QA-01 are fixed with no server-side replay exposure.
- **Not fixed:** a response lost in the network (mobile drop after the server committed), and a response slower than the wait budget. Both still sign the user out. Carts are kept, and the user signs in again. ADR-0026 is the proper fix for these.
- A page load that finds an in-flight marker can wait up to the budget, once. An orphan marker, for example after a crash, costs one such wait.
- The marker holds no secret, and XSS exposure is unchanged: script on the page could already call refresh.

## Rejected alternatives (replay analysis)
- **A: accept the spent token, 2 retries within 30 s** (revisions 2–3). Anyone with a copy of the spent token, plus the User-Agent sent in the same request, obtains a live token within the window. The victim's next refresh revokes the family. But if the victim stays away, the attacker keeps the session.
- **B: the same within 15 s.** Same risk with a shorter window. A bounded replay is still a replay.
- **D: client-generated request id required on retry.** The id travels in the same request as the token, so an interceptor has it too. It helps only against theft of the cookie store alone. Not a proof of client identity, and it needs an API change.
- **IP binding** (revision 1): signs out mobile users and is weakened by carrier-grade NAT. Little protection against device malware.
- **E: key-bound refresh (proof of possession).** Not rejected; deferred to ADR-0026.

## Amendment (2026-11-21, on acceptance)
- Merged in PR #23 (`6cef240`). The "Implementation" section above describes that work. The branch it names is merged.
- Testing on real Safari (iOS, macOS) and Android Chrome, and the same-origin hosting check, remain launch conditions in `docs/launch-readiness.md`.

## Amendment (2026-12-15, F-R3-02: fail closed when recovery stays unresolved)
Owner-approved (CP3-R3-A-R1). Only the outcome of an unresolved recovery changes; the 5 s `RECOVERY_BUDGET_MS`, server-side strict rotation and reuse detection are unchanged.
- **Failure observed.** Page D2 sent a refresh and recorded the marker. The user went Back to a BFCache-restored page D1, which waited for the CSRF cookie to change. When D2's response took longer than the budget (7 s in the browser test), the wait ended and D1 sent the cookie D2 had already spent. The server saw a rotated token, detected reuse and revoked the family: 401 and sign-out. At a 3 s delay the rotation was seen in time and nothing was lost. This is the "slower than the wait budget" case listed under Consequences, which was intended to sign the user out but also raised a false theft signal.
- **New behaviour.** `awaitInterruptedRefresh` returns `clear` (no marker, or the readable CSRF cookie now holds a value other than the marker's; a missing cookie proves nothing) or `unresolved` (the cookie is unchanged once the 5 s budget has passed, or at once for a marker already past it). On `unresolved`, `AuthService.refresh` sends nothing and fails with `RefreshRecoveryUnresolvedError`. A durable logout intention, a newer owner or a changed generation still win and abandon the refresh instead, and a `clear` marker is removed only after that check, and only if it is still the marker that was read.
- **Local invalidation only.** The tab's session is cleared and its owner record released, as for a rejected refresh. No logout is sent and no logout intention is recorded, so nothing claims that the server session was revoked; it ends by its normal lifetime or the next confirmed logout. Protected content stays concealed and the user is sent to sign in. A legitimate user may have to sign in again.
- **No bypass or loop.** Elapsed time alone never clears an unresolved marker: the client's 15 s request deadline does not show that the server did not rotate the token, so the earlier rule "a marker older than the request deadline is discarded" no longer applies to unchanged-cookie markers. The marker is kept, so a reload or later page also fails closed without sending, whether or not the owner record was released; there is no automatic retry. A new sign-in rotates the CSRF cookie, which clears it. The 5 s wait and the 15 s request deadline are unchanged. Residual: an unrelated change of the CSRF cookie cannot be told from a rotation without a protocol change.
- **Residual review (CSRF bootstrap).** In the application, `CsrfBootstrap.run()` is called only when no readable CSRF cookie exists: before a refresh (after the marker was consumed) and before a logout delivery. A new sign-in rotates the refresh cookie too, so a changed CSRF cookie then does not make a spent refresh cookie dangerous. The remaining path (cookie missing, then a logout bootstrap changes it, then a refresh reads that as rotation) is also covered by the durable logout intention, which abandons the refresh. **Browser challenge (2026-12-15) reproduced it:** clearing the XSRF-TOKEN cookie and re-issuing it with POST /auth/csrf while a delayed refresh was unresolved made the restored page send the spent refresh cookie; the server detected reuse and revoked the family. No application path does this, but it needs a manual cookie clear. Mitigation: a cookie seen missing during the wait no longer counts as proof, but the polling (100 ms) cannot see a clear-and-reissue faster than one poll, so the residual is **open and needs a protocol-level proof of rotation** (for example a server-set readable rotation counter). Release blocker recorded.
- **Evidence required.** Deterministic unit tests (`refresh-recovery.spec.ts`, `auth.service.spec.ts`, boundary at 5000 ms). A real-browser repeat of the 3 s and 7 s delayed-response cases is separately authorized and not yet run.

## Amendment (2026-12-15, F-R3-03: dedicated rotation evidence)
Closes the CSRF-bootstrap residual above. Supersedes "the readable CSRF cookie changes" as the proof of rotation.
- **Why the CSRF cookie cannot be the proof.** It is shared by every session and also written by `POST /auth/csrf`, so a clear-and-reissue is indistinguishable from a rotation (browser-reproduced, false reuse and family revocation).
- **Mechanism.** Every sign-in and refresh response also sets `bb_rot_<sessionId>`: 32 random bytes (base64url), readable, `Secure`, `SameSite=Strict`, `Path=/`, lifetime of the refresh token. Only that session's sign-in or refresh response writes it; the CSRF bootstrap never does. It authenticates nothing, is not derived from the refresh token and is not stored server-side, so there is no new persistent authentication secret. It is cleared together with its refresh cookie (logout, refused refresh, sweep).
- **Client.** The in-flight marker (key `bb.auth.refresh-in-flight.v2`; v1 markers are ignored, at most a 5 s window at upgrade) stores the evidence value of the session being refreshed (`target`). Recovery is `clear` only if that same session's value is present, non-ambiguous, different from the stored one and never seen missing during the wait. The CSRF cookie plays no part.
- **Fail closed.** No evidence when the refresh was sent, a missing, repeated, unchanged or stale value, another session's cookie, or a value that appeared after being missing: all `unresolved`. Strict reuse detection, the 5 s budget, the 15 s request deadline, ownership and logout barriers are unchanged; no grace period, polling workaround or credential replay was added.
- **Residual.** The HttpOnly refresh cookie cannot be read by script. The evidence cookie arrives in the same response's `Set-Cookie` headers, which browsers apply together, but script cannot prove the HttpOnly cookie was stored. A partially applied response (a browser accepting the evidence cookie but rejecting the refresh cookie) is not excluded and would send a missing cookie, which the server refuses without reuse detection. Not verified on Safari/Android. The login/register ambiguity marker (`uncertain-session-marker`) still compares the CSRF cookie; it does not send refresh cookies and is outside this change.
- **Tests.** `auth.service.spec.ts` (bootstrap challenge: red with the old reader, green now; another session's or a missing cookie), `rotation-evidence.spec.ts`, `refresh-recovery.spec.ts`, `SessionCookieContractIntegrationTests` (attributes, value differs from the refresh token, cleared with the session).

## Amendment (2026-12-15, V36: partial cookie acceptance; fail-closed interrupted recovery)
Supersedes the F-R3-03 amendment above (`bb_rot_<sessionId>` evidence cookie, removed) and every earlier rule that let a later page *send* the refresh of an interrupted session after a proof of rotation.
- **Finding (release blocker, reproduced and fixed).** A response carries several `Set-Cookie` headers and browsers do not apply them atomically; the HttpOnly refresh cookie cannot be read by script. The combination *old (spent) refresh credential + new rotation confirmation* is therefore possible, and the confirmation cannot detect it. Browser challenge (isolated proxy delivering `bb_rot` and `XSRF-TOKEN` but dropping the `bb_rt_` `Set-Cookie` of a delayed refresh): with the evidence design the restored page sent the spent credential, the server logged reuse (+1) and revoked the family. After this change the same challenge sends one refresh in total and reuse stays at 0.
- **Rule.** A refresh writes a per-session marker (`bb.auth.refresh-in-flight.v3.<sessionId>`) before it is sent and removes it when a response or a definitive error arrives. A later page never dispatches the refresh of a session whose marker is still stored: no waiting, no confirmation cookie, no timer. Elapsed time never clears it. The local session ends, the server session is **not** claimed revoked (no logout is sent, no logout intention recorded), and the user signs in again; a new sign-in is a new session with its own (absent) marker. Markers are per session, so another session's refresh is neither blocked nor allowed to overwrite it.
- **Server.** No evidence cookie is issued any more (`AuthCookies` is as before F-R3-03); one fewer cookie per session, so no extra header accumulation. Nothing had been released.
- **Preserved.** Normal uninterrupted refresh (three consecutive reloads, all 200), strict reuse detection (genuine replay still revokes the family), ownership and logout barriers, public pages, no grace period, no credential exposed to JavaScript, no password/MFA replay.
- **UX trade-off.** Reloading, navigating away or closing the tab *while a refresh is in flight* now requires signing in again (previously recovered silently within 5 s). The window is the length of one refresh request. Measured in the isolated browser (customer, BFCache): leaving to another app page and going back at once (before that page's own startup refresh finished) ends on the sign-in page, with 0 reuse events (control, 3 s and 7 s delayed responses); after a 2.5 s dwell the restore works for the control and the 3 s delayed response, again with 0 reuse events. The more graceful option, a side-effect-free server endpoint that reports whether the presented refresh credential is still current without consuming or revoking it, was not built (new API surface, a token-state oracle); it is the candidate if the trade-off proves too costly.
- **Residuals.** An *uninterrupted* response whose refresh cookie the browser rejects is not detectable by any client design; the next refresh then reuses a spent credential. Stale markers of ended sessions remain in `localStorage` (tiny, inert, per session id). Not verified on Safari/Android.
- **Login/register marker (V37).** `UncertainSessionMarker` (CSRF-cookie baseline) is not referenced by any production code in this tree, only by its own spec: it cannot authorize a retry, a session adoption or a credential dispatch. No change except moving its two timing constants next to it. The dead code was removed afterwards (see the 2026-12-16 amendment).

## Amendment (2026-12-16, owner acceptance of the fail-closed policy; R3 closure)
- **Owner decision (recorded 2026-12-15).** The conservative fail-closed interrupted-refresh policy of the V36 amendment is accepted together with its re-authentication cost: reloading, navigating away or closing the tab while a refresh is in flight requires signing in again. Not built: a credential-current server endpoint (new API surface, a token-state oracle), restoring `bb_rot`, or any CSRF-cookie-based rotation inference. Enhanced interrupted-refresh recovery is deferred to a future release and needs its own ADR. Corrective milestones `2e817b8` and `4fd53d2` are accepted locally. Production stays on HOLD.
- **Dead code removed.** `uncertain-session-marker.ts` and its spec had no production caller (only the spec imported them; `RECOVERY_BUDGET_MS`, `RECOVERY_POLL_MS` and the `bb.auth.uncertain-session.v1` key were referenced nowhere else), so no security behaviour changed. The spec held 32 test cases (frontend 1063 to 1031).
- **Test-count reconciliation (1085 to 1063).** The tests removed in `2e817b8` all belong to retired mechanisms: waiting until the CSRF or `bb_rot` cookie changes, the 5 s wait budget and its boundary cases (4999/5000/5001 ms and the age table), `awaitInterruptedRefresh` clear/unresolved results, `isPending()`, and the rotation-evidence spec. The invariants they protected that still apply are covered by the replacement tests: an interrupted marker never lets a refresh be sent for any confirmation value (new, missing, unchanged), per-session markers, elapsed time never clears a marker, malformed and superseded markers are ignored, storage failures never throw, another session's marker neither blocks nor is erased, and an unrelated CSRF bootstrap never sends the possibly spent cookie.
- **V32 (obsolete admin comments / unused CSS).** Unverified historical scope. Its original finding definition is not available, so it is not marked PASS; a bounded search found nothing matching the title. It stays open until its source finding is located.
- **Linux-only backend tests are mandatory CI coverage.** The local Windows run skips 42 tests guarded by `@EnabledOnOs(LINUX)` (file protection 12, administrator provisioning 8, production start-up order 5, one-time code files and others). They protect the MFA keyring and file-permission rules and must pass on the `ubuntu-24.04` CI jobs before merge; a green local run does not cover them.
- **Verified locally in a real Chrome profile (2026-12-16; evidence outside the repository).** Logout generation advanced by another tab while a refresh is in flight (normal, suppressed and 8 s delayed storage events): the late refresh response never restores the session, the fresh tab shows no protected content and no authorized API call succeeds, reuse +0. A late MFA verify response after a newer owner signed in does not make the tab an administrator. A server-confirmed logout stays confirmed when `localStorage` writes and removals throw: no refresh credential is sent afterwards. Not verified: Safari, iOS, Android, real proxies or a production static host.

## Amendment (2026-12-16, a 5xx answer is not definitive; accepted by the owner 2026-12-16)
- **Finding.** The V36 rule removes the marker "when a response or a definitive error arrives", but the app removed it on every HTTP status, a gateway's 502 or 504 included. If the rotation had committed and its response was lost behind the gateway, the next refresh replayed the spent cookie: the server logged a false reuse and revoked the family.
- **Rule.** Only an answer that shows nothing was rotated (success, or a 4xx refusal) removes the marker. Status 0, a timeout and **any 5xx** keep it, so that session's refresh is never sent again: the local session ends at the next attempt, the server session is not claimed revoked, and the user signs in again. Server behaviour and reuse detection are unchanged.
- **UX cost.** A refresh that meets an API restart or a gateway error now ends in sign-in, also where the request never reached the API. A deployment that stops the only API instance can do this to people active at that moment. Keeping them signed in would need the server to say whether a credential is still current (rejected on 2026-12-16 above) or a deployment without that gap.

