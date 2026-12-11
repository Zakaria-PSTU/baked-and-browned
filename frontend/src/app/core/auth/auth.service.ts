import {
  HttpClient,
  HttpErrorResponse,
  HttpResponse,
  HttpXsrfTokenExtractor,
} from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import {
  Observable,
  catchError,
  defer,
  finalize,
  firstValueFrom,
  from,
  map,
  shareReplay,
  switchMap,
  throwError,
} from 'rxjs';
import { ApiConfiguration } from '../api/generated/api-configuration';
import { getCurrentUser, login, logout, register, verifyMfa } from '../api/generated/functions';
import type { AuthResponse, RegisterRequest } from '../api/generated/models';
import {
  AuthAttemptSupersededError,
  AuthOperation,
  AuthStateConflictError,
  ClassifiedAuthResponse,
  LoginOutcome,
  MfaChallengeExpiredError,
  MfaChallengeObsoleteError,
  MfaVerificationInProgressError,
  NoPendingMfaChallengeError,
  PriorSessionNotEndedError,
  UnexpectedAuthResponseError,
  classifyAuthResponse,
} from './auth-attempt';
import { AuthSession, SessionUser } from './auth-session';
import { TabMutex, withCrossTabLock } from './cross-tab-lock';
import { RefreshRecovery } from './refresh-recovery';
import { REFRESH_TRANSPORT } from './refresh-transport';
import { UncertainSessionMarker, decideRecovery } from './uncertain-session-marker';

/** Web Lock name serializing refreshes across tabs (see {@link withCrossTabLock}). */
export const REFRESH_LOCK = 'bb-auth-refresh';

/** A challenge the server issued (202): its token never leaves this service. */
interface PendingChallenge {
  readonly token: string;
  /** Epoch ms after which the challenge cannot be answered (measured from when it arrived). */
  readonly expiresAt: number;
  /**
   * The readable CSRF cookie in the jar when the 202 landed (null: none). A 202 sets no cookie, so
   * a different value later means another writer has changed the jar since (8C.1 R2, F03).
   */
  readonly jarXsrf: string | null;
}

/**
 * R2-F02: the one classification of a failed authentication request. An HTTP answer **below 500**
 * (4xx refusals, including 401, 403, CSRF rejection and 429) is a definitive application answer:
 * the server refused before it wrote cookies or created or revoked anything. Everything else is
 * **ambiguous**: no answer at all (status 0), and every 5xx (500–599). A 5xx can come from the
 * application after a commit or from a proxy, and nothing in the browser proves that no cookie
 * was stored with it, so it is reconciled like a lost answer ({@link AuthService} `settle`).
 * Only the *classification* is shared; `MFA_UNAVAILABLE` (503) and other codes get no exception.
 */
function isDefinitiveAnswer(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status > 0 && error.status < 500;
}

/** What {@link AuthService} did with an unresolved uncertain-session record. */
type Settlement = 'clean' | 'ended' | 'failed';

/** Statuses after which a challenge may still be answerable: nothing was spent or it may be retried. */
const RETAINS_CHALLENGE = new Set([401, 422, 429, 503]);

/**
 * Login, registration, logout and access-token refresh against `/api/v1/auth`.
 *
 * Refresh tokens rotate on every use and a reused one ends the session server-side, so
 * {@link refresh} is single-flight within the tab (concurrent callers share one request) and
 * serialized across tabs with a Web Lock where the browser has them (within the tab only, where it
 * does not; see {@link withCrossTabLock} for what that leaves open).
 *
 * QA-01 (ADR-0023 rev 4): the refresh is sent with `keepalive` ({@link REFRESH_TRANSPORT}), so a
 * navigation, reload or tab close no longer drops the rotated cookie, and the next page waits
 * briefly for that cookie ({@link RefreshRecovery}) before it refreshes.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;
  private readonly session = inject(AuthSession);
  private readonly xsrf = inject(HttpXsrfTokenExtractor);
  private readonly transport = inject(REFRESH_TRANSPORT);
  private readonly recovery = inject(RefreshRecovery);
  private readonly marker = inject(UncertainSessionMarker);
  /** Serializes the cookie writers within this tab where Web Locks are unavailable (F04). */
  private readonly tabMutex = new TabMutex();
  /** Logins and verifications queued, waiting for the lock or in flight (see {@link attempt}). */
  private activeAttempts = 0;

  private inFlightRefresh: Observable<string> | null = null;

  /**
   * ADR-0037 8C.1. The challenge an administrator's correct password earned (HTTP 202). Truly
   * private: it is never exposed, persisted, put in a URL or logged, and is dropped on success,
   * cancel, logout, a new login, expiry and any outcome that may have spent it.
   */
  readonly #pending = signal<PendingChallenge | null>(null);

  /** When the pending challenge stops being answerable (epoch ms), or null when none is pending. */
  readonly mfaChallengeExpiresAt = computed(() => this.#pending()?.expiresAt ?? null);

  /**
   * Ownership of this tab's authentication state. Every login, verification, cancel and logout
   * moves it on; an attempt may apply its response only while its own number is still current.
   * Everything older is stale (see {@link attempt}).
   */
  private epoch = 0;
  /** The verification currently in flight, if any, so one challenge is never sent twice at once. */
  private verifyingEpoch: number | null = null;

  /**
   * Sends the credentials. An administrator's correct password answers 202: the outcome is
   * `mfa-required` and the challenge is held privately for {@link verifyMfa}; no session, no
   * cookie. Everyone else gets 200 and a session, as before.
   *
   * Unsubscribing cancels the attempt (see {@link attempt}); the credentials are not kept.
   */
  login(identifier: string, password: string): Observable<LoginOutcome> {
    return defer(() => {
      const id = this.begin();
      return this.attempt(
        id,
        () => login(this.http, this.rootUrl, { body: { identifier, password } }),
        { operation: 'login', endPriorSession: true },
        (classified, landed): LoginOutcome => {
          if (classified.kind === 'session') {
            this.start(classified.response);
            return { kind: 'signed-in' };
          }
          if (this.session.isAuthenticated()) {
            // A challenge must never coexist with a signed-in session: fail closed.
            throw new AuthStateConflictError();
          }
          const { challengeToken, expiresIn } = classified.challenge;
          this.#pending.set({
            token: challengeToken,
            expiresAt: Date.now() + expiresIn * 1000,
            jarXsrf: landed,
          });
          return { kind: 'mfa-required', expiresInSeconds: expiresIn };
        },
      );
    });
  }

  /**
   * Answers the pending challenge with the authenticator's code (the only step that can start an
   * administrator's session). The proof is sent at most once per call and never retried
   * automatically, not even after a network failure. A refused code keeps the challenge for
   * another manual try where the server may still accept one; see {@link RETAINS_CHALLENGE}.
   */
  verifyMfa(code: string): Observable<void> {
    return defer(() => {
      const pending = this.#pending();
      if (!pending) {
        return throwError(() => new NoPendingMfaChallengeError());
      }
      if (Date.now() >= pending.expiresAt) {
        this.#pending.set(null);
        return throwError(() => new MfaChallengeExpiredError());
      }
      if (this.verifyingEpoch !== null && this.owns(this.verifyingEpoch)) {
        return throwError(() => new MfaVerificationInProgressError());
      }
      const id = this.begin(true);
      this.verifyingEpoch = id;
      return this.attempt(
        id,
        () => verifyMfa(this.http, this.rootUrl, { body: { challengeToken: pending.token, code } }),
        {
          operation: 'verify',
          endPriorSession: false,
          // Rechecked under the lock, right before sending: a proof queued behind another
          // writer must not go out after its challenge ran out, another session appeared, or the
          // shared cookie state moved on since the challenge was issued (F03, best effort).
          precheck: (xsrfBefore) => {
            if (Date.now() >= pending.expiresAt) {
              return new MfaChallengeExpiredError();
            }
            if (this.session.isAuthenticated()) {
              return new AuthStateConflictError();
            }
            if (
              this.#pending() !== pending ||
              xsrfBefore !== pending.jarXsrf ||
              this.marker.isSet()
            ) {
              return new MfaChallengeObsoleteError();
            }
            return null;
          },
        },
        (classified) => {
          this.#pending.set(null);
          if (classified.kind === 'session') {
            this.start(classified.response);
          }
        },
      ).pipe(
        catchError((error: unknown) => {
          // Only the current owner may touch the challenge, and only a refusal that proves the
          // proof was not spent leaves it in place: anything ambiguous drops it (sign in again).
          if (this.owns(id) && !this.keepsChallenge(error)) {
            this.#pending.set(null);
          }
          return throwError(() => error);
        }),
        finalize(() => {
          if (this.verifyingEpoch === id) {
            this.verifyingEpoch = null;
          }
        }),
      );
    });
  }

  /** Drops the pending challenge and abandons any attempt in flight (for example "start over"). */
  cancelMfa(): void {
    this.invalidate();
  }

  /**
   * Registers a customer, then logs in with the same credentials. A customer is never challenged:
   * a challenge here is a contract violation, so it is dropped and reported.
   */
  register(request: RegisterRequest): Observable<void> {
    return register(this.http, this.rootUrl, { body: request }).pipe(
      switchMap(() => this.login(request.phone, request.password)),
      map((outcome) => {
        if (outcome.kind !== 'signed-in') {
          this.invalidate();
          throw new UnexpectedAuthResponseError(202);
        }
      }),
    );
  }

  /**
   * Rotates the refresh cookie and returns the new access token. A 401/403 means the session is
   * over (expired, revoked or reused), so the local session is cleared too.
   *
   * Ownership is captured here, before waiting for the lock, and checked again once the lock is
   * held and once the response is in. A refresh that a login, verification, cancel or logout
   * overtook is obsolete: it sends nothing (or discards what it got), installs nothing, emits no
   * token, and its failure clears nothing; it ends with {@link AuthAttemptSupersededError}. It is
   * also refused outright while a sign-in is pending or in flight, and while the cookie jar's
   * state is uncertain ({@link UncertainSessionMarker}), so it can never adopt a session by accident.
   *
   * 8C.1 R2 (F02): a refresh also belongs to the authentication **lifecycle** that asked for it
   * ({@link AuthSession.generation}). It rotates the token only inside that lifecycle; if the session
   * was cleared or replaced meanwhile (even by a sign-in of the same account), its token is dropped
   * and its failure clears nothing. Ownership of the *cookie jar* is a separate matter and is only
   * as strong as the Web Lock ({@link withCrossTabLock}): without Web Locks other tabs are not
   * serialized with this one.
   */
  refresh(): Observable<string> {
    if (this.refreshSuppressed()) {
      return throwError(() => new AuthAttemptSupersededError());
    }
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }
    const startedEpoch = this.epoch;
    const startedGeneration = this.session.generation();
    const shared: Observable<string> = defer(() =>
      this.locked(async () => {
        // A refresh interrupted by an earlier page may still be storing its rotated cookies.
        await this.recovery.awaitInterruptedRefresh(() => this.xsrf.getToken());
        // Waiting for the lock (and the recovery) took time: re-validate before sending anything.
        if (startedEpoch !== this.epoch || this.refreshSuppressed()) {
          throw new AuthAttemptSupersededError();
        }
        // The CSRF cookie is read inside the lock: another tab may just have rotated it.
        const csrfToken = this.csrfToken();
        this.recovery.markInFlight(this.xsrf.getToken());
        try {
          const response = await this.transport(csrfToken);
          this.recovery.clearInFlight();
          return response;
        } catch (error: unknown) {
          // Status 0: no response reached this page. An unload aborts the page's promise while the
          // keepalive request still completes, so the marker stays for the next page to wait on.
          if (!(error instanceof HttpErrorResponse && error.status === 0)) {
            this.recovery.clearInFlight();
          }
          throw error;
        }
      }),
    ).pipe(
      map((response) => {
        // The browser has already applied the rotated cookies; only the body can be dropped. A
        // refresh never changes who is signed in, so one for another account is dropped too.
        const current = this.session.user();
        if (startedEpoch !== this.epoch || (current && current.id !== response.user.id)) {
          throw new AuthAttemptSupersededError();
        }
        if (startedGeneration === null) {
          // Resuming from the cookie: only if nobody signed in while the request was out.
          if (this.session.isAuthenticated()) {
            throw new AuthAttemptSupersededError();
          }
          this.start(response);
        } else if (
          !this.session.rotate(
            response.accessToken,
            response.expiresIn,
            response.user,
            startedGeneration,
          )
        ) {
          throw new AuthAttemptSupersededError(); // the lifecycle that asked is over
        }
        return response.accessToken;
      }),
      catchError((error: unknown) => {
        if (startedEpoch !== this.epoch || this.session.generation() !== startedGeneration) {
          // Obsolete: whatever happened to it says nothing about the newer state.
          return throwError(() => new AuthAttemptSupersededError());
        }
        if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403)) {
          this.session.clear();
        }
        return throwError(() => error);
      }),
      finalize(() => {
        if (this.inFlightRefresh === shared) {
          this.inFlightRefresh = null;
        }
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.inFlightRefresh = shared;
    return shared;
  }

  /**
   * App start: resume the session from the refresh cookie, if there might be one. The readable
   * XSRF-TOKEN cookie is issued alongside the HttpOnly refresh cookie, so without it there is no
   * session to resume and no request is made. Never fails: anonymous is a valid outcome.
   *
   * If an earlier page left an unresolved record ({@link UncertainSessionMarker}: a sign-in,
   * verification or logout that was interrupted, or a cleanup that failed), it is settled first
   * ({@link settle}): a record the cookie jar shows to be harmless is resolved and the normal resume
   * follows; otherwise the session it may have left is ended if possible and the page starts
   * anonymous. A session an unresolved record may account for is never adopted.
   */
  async restore(): Promise<void> {
    if (this.marker.isSet() && (await this.locked(() => this.settle())) !== 'clean') {
      return;
    }
    if (!this.xsrf.getToken()) {
      return;
    }
    try {
      await firstValueFrom(this.refresh());
    } catch {
      // Expired or revoked: continue anonymously.
    }
  }

  /**
   * Signs out. The local session is cleared at once; the server session is then ended under the
   * same lock as every other cookie writer (so it cannot interleave with a login, verification or
   * refresh in any tab), reading the CSRF cookie only once the lock is held. The request is
   * recorded in the uncertain-session marker before it leaves and removed only when it is known to
   * have worked, so a reload or a failure mid-logout never lets the next page sign back in.
   */
  logout(): Observable<void> {
    return defer(() => {
      // Anything in flight is stale from here on: a late 200 must not bring the session back.
      this.invalidate();
      this.session.clear();
      return from(
        this.locked(async () => {
          if (this.interruptedWorkPending() && (await this.settle()) !== 'clean') {
            return; // settling already tried to end the session (or could not): never a second try
          }
          const csrf = this.xsrf.getToken();
          if (csrf) {
            await this.sendLogout(csrf, 'logout');
          }
        }),
      ).pipe(map(() => undefined));
    });
  }

  /**
   * Reloads the signed-in user's details from `GET /auth/me`. The answer belongs to the sign-in
   * that asked (F02): if the session was cleared or replaced while it was out, it is dropped, so a
   * late answer for one account never overwrites another's details.
   */
  reloadCurrentUser(): Observable<SessionUser> {
    return defer(() => {
      const askedBy = this.session.generation();
      return getCurrentUser(this.http, this.rootUrl).pipe(
        map((response) => {
          if (this.session.generation() !== askedBy) {
            throw new AuthAttemptSupersededError();
          }
          this.session.updateUser(response.body);
          return response.body;
        }),
      );
    });
  }

  private owns(id: number): boolean {
    return id === this.epoch;
  }

  /** A new attempt: everything older becomes stale, and a challenge from before is dropped. */
  private begin(keepPending = false): number {
    if (!keepPending) {
      this.#pending.set(null);
    }
    // A refresh in flight is now obsolete: later callers must start their own, not join it.
    this.inFlightRefresh = null;
    return ++this.epoch;
  }

  /** Makes every attempt in flight stale and drops the pending challenge. */
  private invalidate(): void {
    this.epoch++;
    this.inFlightRefresh = null;
    this.#pending.set(null);
  }

  private locked<T>(work: () => Promise<T>): Promise<T> {
    return withCrossTabLock(REFRESH_LOCK, work, this.tabMutex);
  }

  /** True while a sign-in is pending or in flight, or the cookie jar may hold an unowned session. */
  private refreshSuppressed(): boolean {
    return this.#pending() !== null || this.activeAttempts > 0 || this.marker.isSet();
  }

  /** An earlier request left a record, or an earlier refresh may still be storing its cookies. */
  private interruptedWorkPending(): boolean {
    return this.marker.isSet() || this.recovery.isPending();
  }

  private keepsChallenge(error: unknown): boolean {
    return error instanceof HttpErrorResponse && RETAINS_CHALLENGE.has(error.status);
  }

  /**
   * 8C.1 R2 (F01). Settles whatever an earlier page (or a cleanup that failed) left unresolved,
   * before anything adopts or replaces the cookie jar's session. The caller holds the lock.
   *
   * 1. An interrupted refresh is waited for ({@link RefreshRecovery}), so its rotated cookie lands.
   * 2. A record whose request may still be answered is waited for, but never past the recovery
   *    budget ({@link UncertainSessionMarker.awaitLanding}).
   * 3. The record is then judged by the CSRF cookie alone ({@link decideRecovery}): harmless → the
   *    record is resolved (`clean`); otherwise the session it may have left is ended with a
   *    `POST /auth/logout` (`ended`), and if that cannot be done the record stays (`failed`).
   *
   * Running out of the budget is **not** a verdict that nothing will land: it only stops waiting.
   * A cookie that has not changed by then is judged harmless, so a response that arrives later than
   * the budget is not caught (a documented limit). A record is never resolved just because time
   * passed while the jar still holds a cookie the record accounts for: that session is ended, or
   * the record is left in place and the caller treats the page as anonymous.
   */
  private async settle(): Promise<Settlement> {
    await this.recovery.awaitInterruptedRefresh(() => this.xsrf.getToken());
    const record = this.marker.read();
    if (!record) {
      return 'clean';
    }
    await this.marker.awaitLanding(record, () => this.xsrf.getToken());
    const current = this.marker.read();
    if (current?.id !== record.id) {
      // Resolved by its writer meanwhile (clean), or replaced by someone else's (not ours to judge).
      return current === null ? 'clean' : 'failed';
    }
    const cookie = this.xsrf.getToken();
    if (!cookie || decideRecovery(record, cookie) === 'resolve') {
      this.marker.resolve(record.id);
      return 'clean';
    }
    return (await this.sendLogout(cookie, 'cleanup')) ? 'ended' : 'failed';
  }

  /**
   * Runs one login or verification so that its response can only ever help the attempt that still
   * owns the tab, and so that its cookies cannot interleave with another writer.
   *
   * **Two different things can go stale, and they are handled differently:**
   * 1. *The response body* (tokens, user, challenge) is simply not applied. Discarding it is free.
   * 2. *The browser's Set-Cookie* for that response cannot be discarded: the browser applies it
   *    whatever the page does, and a cancelled request (XHR abort) may still have had its
   *    headers processed. Where a session may have been created that nobody owns, it is ended
   *    with a best-effort `POST /auth/logout` ({@link endJarSession}); if that fails, the
   *    {@link UncertainSessionMarker} keeps any page from adopting it. A 202 sets no cookie.
   *    Cleanup only ever ends the session whose CSRF cookie the response just left: if the cookie
   *    has changed since, a newer writer owns the jar and is never touched.
   *
   * 8C.1 R2 (F01): the request itself is recorded in that marker **before it is sent** and the
   * record is removed only when the outcome is known to be safe (see {@link settle} for what a
   * later page does with one that is still there). So a reload, a close or a crash while the
   * request is out leaves a record the next page acts on, instead of silently adopting or losing
   * the session the request may have created.
   *
   * The request runs under {@link REFRESH_LOCK}, the lock refreshes and logout use, so the cookie
   * jar changes one request at a time across every browser tab where Web Locks exist, and within
   * this tab where they do not. **Without Web Locks other tabs are not coordinated:** a sibling's
   * live request can look interrupted and be cleaned up, and the F03 recheck of a pending challenge
   * is best effort. A request that never completes holds the lock. A cancel that arrives while
   * waiting for the lock means nothing is ever sent.
   */
  private attempt<R>(
    id: number,
    send: () => Observable<HttpResponse<unknown>>,
    spec: {
      readonly operation: AuthOperation;
      /** Login only: end any previous cookie-backed session before the credentials leave (D4). */
      readonly endPriorSession: boolean;
      /**
       * Checked under the lock, right before sending, with the CSRF cookie then in the jar; a
       * returned error stops the attempt.
       */
      readonly precheck?: (xsrfBefore: string | null) => Error | null;
    },
    /** `landed` is the CSRF cookie in the jar when the response arrived. */
    apply: (classified: ClassifiedAuthResponse, landed: string | null) => R,
  ): Observable<R> {
    return new Observable<R>((subscriber) => {
      const progress = { settled: false };
      this.activeAttempts++;
      // The caller hears the outcome first; the lock is released only after any cleanup, so a slow
      // or failing cleanup logout never delays or changes what the person sees.
      const fail = async (error: unknown, cleanup?: () => Promise<unknown>): Promise<void> => {
        subscriber.error(error);
        await cleanup?.();
      };

      void this.locked(async () => {
        if (!this.owns(id)) {
          // Cancelled while waiting for the lock: the credentials or the code are never sent.
          return fail(new AuthAttemptSupersededError());
        }
        if (spec.endPriorSession) {
          const csrf = this.xsrf.getToken();
          if (csrf || this.interruptedWorkPending()) {
            const ended = await this.endPriorSession(csrf);
            if (!this.owns(id)) {
              return fail(new AuthAttemptSupersededError());
            }
            if (!ended) {
              progress.settled = true;
              return fail(new PriorSessionNotEndedError());
            }
          } else {
            // No readable XSRF cookie and nothing unresolved: nothing can be ended or refreshed
            // from a page. (No await, so an ordinary first sign-in sends without a delay.)
            this.session.clear();
          }
        }
        const xsrfBefore = this.xsrf.getToken();
        const refusal = spec.precheck?.(xsrfBefore);
        if (refusal) {
          progress.settled = true;
          return fail(refusal);
        }
        // Recorded before the request leaves; removed only once its outcome is known to be safe.
        const ticket = this.marker.begin(spec.operation, xsrfBefore);
        let response: HttpResponse<unknown>;
        try {
          response = await firstValueFrom(send());
        } catch (error: unknown) {
          const cleanup = this.cleanupAfterError(error, xsrfBefore, ticket);
          if (!this.owns(id)) {
            return fail(new AuthAttemptSupersededError(), cleanup);
          }
          progress.settled = true;
          return fail(error, cleanup);
        }
        const landed = this.xsrf.getToken();
        const cleanup = () =>
          this.cleanupAfterResponse(response.status, landed, xsrfBefore, ticket);
        if (!this.owns(id)) {
          // Stale: the body is dropped; its cookies are dealt with by the cleanup.
          return fail(new AuthAttemptSupersededError(), cleanup);
        }
        let classified: ClassifiedAuthResponse;
        try {
          classified = classifyAuthResponse(response.status, response.body, spec.operation);
        } catch (error: unknown) {
          progress.settled = true;
          return fail(error, cleanup);
        }
        progress.settled = true;
        let value: R;
        try {
          value = apply(classified, landed);
        } catch (error: unknown) {
          return fail(error, cleanup);
        }
        // Accepted and owned (a session now held by this page, or a challenge, which sets no cookie).
        this.marker.resolve(ticket);
        subscriber.next(value);
        subscriber.complete();
      }).catch((error: unknown) => subscriber.error(error));
      // The caller stopped listening before the attempt settled: it no longer owns anything.
      return () => {
        this.activeAttempts--;
        if (!progress.settled && this.owns(id)) {
          this.invalidate();
        }
      };
    });
  }

  /**
   * What an unusable response leaves in the cookie jar. A 200 always set cookies (contract); any
   * other status only if the CSRF cookie visibly changed. Resolves `ticket` once the jar is known
   * to hold nothing unowned.
   */
  private cleanupAfterResponse(
    status: number,
    landed: string | null,
    xsrfBefore: string | null,
    ticket: string,
  ): Promise<boolean> {
    return status === 200
      ? this.endJarSession(landed, ticket)
      : this.endIfCookiesChanged(xsrfBefore, ticket);
  }

  /**
   * A request that ended in an error. A definite HTTP refusal (below 500, see
   * {@link isDefinitiveAnswer}) set no cookie, so its record is resolved at once. A 2xx the HTTP layer could not read (for example a body that is not JSON) was
   * a success to the server, so its cookies are real. Status 0, **any 5xx**, or anything else is
   * **ambiguous**: the record is *not* resolved just because no cookie change is visible yet; it is reconciled through
   * {@link settle} (bounded wait, then judged by the CSRF cookie).
   */
  private cleanupAfterError(
    error: unknown,
    xsrfBefore: string | null,
    ticket: string,
  ): (() => Promise<boolean>) | undefined {
    if (error instanceof HttpErrorResponse) {
      if (error.status >= 200 && error.status < 300) {
        return () =>
          this.cleanupAfterResponse(error.status, this.xsrf.getToken(), xsrfBefore, ticket);
      }
    }
    if (isDefinitiveAnswer(error)) {
      this.marker.resolve(ticket);
      return undefined;
    }
    return () => this.reconcileAmbiguous(xsrfBefore, ticket);
  }

  /**
   * An unanswered request: a visible cookie change is cleaned up at once; otherwise the record stays
   * unresolved (phase `sent`) and {@link settle} waits, within the existing recovery budget, for a
   * cookie that may still become visible before judging it. If this page goes away meanwhile, the
   * record is still there for the next one. Runs under the lock, after the caller has been told.
   */
  private async reconcileAmbiguous(xsrfBefore: string | null, ticket: string): Promise<boolean> {
    const now = this.xsrf.getToken();
    if (now !== xsrfBefore) {
      return this.endJarSession(now, ticket);
    }
    return (await this.settle()) !== 'failed';
  }

  private endIfCookiesChanged(xsrfBefore: string | null, ticket: string): Promise<boolean> {
    const now = this.xsrf.getToken();
    if (now === xsrfBefore) {
      this.marker.resolve(ticket);
      return Promise.resolve(true);
    }
    return this.endJarSession(now, ticket);
  }

  /**
   * ADR-0037 D4: before new credentials are sent, whatever cookie-backed session the jar holds is
   * ended, under the lock, and the local session is cleared. Anything an earlier page left
   * unresolved is settled first ({@link settle}), and a session that settling already ended is not
   * ended twice. Resolves false (so sign-in fails closed) when that cannot be confirmed. Without a
   * readable XSRF cookie nothing can be ended or refreshed from a page.
   */
  private async endPriorSession(csrf: string | null): Promise<boolean> {
    let cookie = csrf;
    if (this.interruptedWorkPending()) {
      const settled = await this.settle();
      if (settled === 'failed') {
        return false;
      }
      if (settled === 'ended') {
        this.session.clear();
        return true;
      }
      cookie = this.xsrf.getToken(); // settling may have waited for the jar to change
    }
    if (cookie && !(await this.sendLogout(cookie, 'cleanup'))) {
      return false;
    }
    this.session.clear();
    return true;
  }

  /**
   * Ends the session the cookie jar holds, but only if its CSRF cookie is still `expected`: if it
   * has changed, a newer writer owns the jar and must not be revoked (`ticket` is resolved, the
   * writer's own record is not touched). True when nothing is left to end. Never throws. Callers
   * hold the lock, so this never takes it again.
   */
  private async endJarSession(expected: string | null, ticket: string): Promise<boolean> {
    const csrf = this.xsrf.getToken();
    if (!csrf || csrf !== expected) {
      this.marker.resolve(ticket);
      return true;
    }
    const ended = await this.sendLogout(csrf, 'cleanup');
    if (ended) {
      this.marker.resolve(ticket);
    }
    return ended;
  }

  /**
   * `POST /auth/logout` with the CSRF header, recorded first (it replaces any earlier record: ending
   * the session this request names supersedes it). Success removes the record. A definite HTTP
   * refusal (4xx) marks it answered-but-unfinished (`failed`: nothing can land later). An
   * **unanswered or ambiguous** failure (status 0, no HTTP answer, or any 5xx) leaves it `sent`: the logout may still have cookie effects,
   * so recovery waits for them, within the budget, before judging the cookie again.
   */
  private async sendLogout(csrf: string, kind: 'logout' | 'cleanup'): Promise<boolean> {
    const ticket = this.marker.begin(kind, csrf);
    try {
      await firstValueFrom(logout(this.http, this.rootUrl, { 'X-CSRF-Token': csrf }));
      this.marker.resolve(ticket);
      return true;
    } catch (error: unknown) {
      // The session may still be live in the jar, so no page may adopt it either way.
      if (isDefinitiveAnswer(error)) {
        this.marker.fail(ticket);
      }
      return false;
    }
  }

  private start(response: AuthResponse): void {
    this.session.start(response.accessToken, response.expiresIn, response.user);
  }

  private csrfToken(): string {
    return this.xsrf.getToken() ?? '';
  }
}
