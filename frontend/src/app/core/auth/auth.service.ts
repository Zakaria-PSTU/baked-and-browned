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
import {
  getCurrentUser,
  issueCsrfToken,
  login,
  logout,
  register,
  verifyMfa,
} from '../api/generated/functions';
import type { RegisterRequest, SignInResponse } from '../api/generated/models';
import {
  AuthAttemptSupersededError,
  AuthOperation,
  AuthStateConflictError,
  ClassifiedAuthResponse,
  CsrfUnavailableError,
  LoginOutcome,
  MfaChallengeExpiredError,
  MfaChallengeObsoleteError,
  MfaVerificationInProgressError,
  NoPendingMfaChallengeError,
  UnexpectedAuthResponseError,
  UnsupportedBrowserError,
  classifyAuthResponse,
} from './auth-attempt';
import { AuthSession, SessionUser } from './auth-session';
import { webLocksAvailable, withCrossTabLock } from './cross-tab-lock';
import { RefreshRecovery } from './refresh-recovery';
import { REFRESH_TRANSPORT } from './refresh-transport';
import { SessionOwnerStore, isSessionId } from './session-owner';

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
  /** The ownership epoch then: a later one means a sign-in or logout happened since (ADR-0038). */
  readonly epoch: number;
}

/** Statuses after which a challenge may still be answerable: nothing was spent or it may be retried. */
const RETAINS_CHALLENGE = new Set([401, 422, 429, 503]);

/**
 * Login, registration, logout and access-token refresh against `/api/v1/auth`.
 *
 * Refresh tokens rotate on every use and a reused one ends the session server-side, so
 * {@link refresh} is single-flight within the tab (concurrent callers share one request) and
 * serialized across tabs with a Web Lock.
 *
 * ADR-0038 (CP3-R1b.3a): each session has its own refresh cookie, so every refresh and logout names
 * its `sessionId`, chosen **before** any wait and never replaced by a newer one. The only session
 * this page restores is the recorded owner ({@link SessionOwnerStore}); a session no page adopted is
 * never refreshed and is swept by the next sign-in. Without Web Locks and working storage nothing
 * signs in or restores.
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
  private readonly owners = inject(SessionOwnerStore);
  /** Epoch ms before which the CSRF bootstrap is not asked again (its `Retry-After`). */
  private csrfRetryAt = 0;
  /** Logins and verifications queued, waiting for the lock or in flight (see {@link attempt}). */
  private activeAttempts = 0;

  private inFlightRefresh: Observable<string> | null = null;
  private inFlightTarget: string | null = null;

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
      if (!this.supported()) {
        return throwError(() => new UnsupportedBrowserError());
      }
      const id = this.begin();
      return this.attempt(
        id,
        () => login(this.http, this.rootUrl, { body: { identifier, password } }),
        { operation: 'login', clearSession: true },
        (classified, landed): LoginOutcome => {
          if (classified.kind === 'session') {
            this.adopt(classified.response);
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
            epoch: this.owners.epoch(),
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
      if (!this.supported()) {
        return throwError(() => new UnsupportedBrowserError());
      }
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
          clearSession: false,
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
              this.owners.epoch() !== pending.epoch
            ) {
              return new MfaChallengeObsoleteError();
            }
            return null;
          },
        },
        (classified) => {
          this.#pending.set(null);
          if (classified.kind === 'session') {
            this.adopt(classified.response);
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
    return defer(() => {
      // Refused before the account is created: registering ends in a sign-in that would be refused.
      if (!this.supported()) {
        return throwError(() => new UnsupportedBrowserError());
      }
      return register(this.http, this.rootUrl, { body: request }).pipe(
        switchMap(() => this.login(request.phone, request.password)),
        map((outcome) => {
          if (outcome.kind !== 'signed-in') {
            this.invalidate();
            throw new UnexpectedAuthResponseError(202);
          }
        }),
      );
    });
  }

  /**
   * Rotates this session's refresh cookie and returns the new access token. A 401/403 means the
   * session is over (expired, revoked or reused), so the local session is cleared too; a 401 also
   * gives up ownership of it.
   *
   * The target is the signed-in session, or, when resuming, the recorded owner. It is captured here,
   * before any wait, and a response for any other `sessionId` is dropped.
   *
   * Ownership is captured here, before waiting for the lock, and checked again once the lock is
   * held and once the response is in. A refresh that a login, verification, cancel or logout
   * overtook is obsolete: it sends nothing (or discards what it got), installs nothing, emits no
   * token, and its failure clears nothing; it ends with {@link AuthAttemptSupersededError}. It is
   * also refused outright while a sign-in is pending or in flight, and for a session that has a
   * logout intention, so it can never adopt a session by accident.
   *
   * 8C.1 R2 (F02): a refresh also belongs to the authentication **lifecycle** that asked for it
   * ({@link AuthSession.generation}). It rotates the token only inside that lifecycle; if the session
   * was cleared or replaced meanwhile (even by a sign-in of the same account), its token is dropped
   * and its failure clears nothing.
   */
  refresh(): Observable<string> {
    if (!this.supported()) {
      return throwError(() => new UnsupportedBrowserError());
    }
    const startedGeneration = this.session.generation();
    const owner = startedGeneration === null ? this.owners.read() : null;
    const target =
      startedGeneration === null ? (owner?.sessionId ?? null) : this.session.sessionId();
    if (target === null || this.refreshSuppressed(target)) {
      return throwError(() => new AuthAttemptSupersededError());
    }
    if (this.inFlightRefresh && this.inFlightTarget === target) {
      return this.inFlightRefresh;
    }
    const startedEpoch = this.epoch;
    /** Still allowed to send, or to apply, a refresh of `target`. */
    const stillWanted = (): boolean =>
      startedEpoch === this.epoch &&
      !this.refreshSuppressed(target) &&
      // Resuming: another tab may have signed in or out since the owner was read.
      (startedGeneration !== null || this.owners.read()?.sessionId === target);
    const shared: Observable<string> = defer(() =>
      this.locked(async () => {
        // A refresh interrupted by an earlier page may still be storing its rotated cookies.
        await this.recovery.awaitInterruptedRefresh(() => this.xsrf.getToken());
        // Waiting for the lock (and the recovery) took time: re-validate before sending anything.
        if (!stillWanted()) {
          throw new AuthAttemptSupersededError();
        }
        if (!this.xsrf.getToken()) {
          await this.bootstrapCsrf();
          if (!stillWanted()) {
            throw new AuthAttemptSupersededError();
          }
        }
        // The CSRF cookie is read inside the lock: another tab may just have rotated it.
        const csrfToken = this.csrfToken();
        this.recovery.markInFlight(this.xsrf.getToken());
        try {
          const response = await this.transport(csrfToken, target);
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
        // refresh never changes who is signed in, so one for another account or session is dropped.
        const current = this.session.user();
        if (startedEpoch !== this.epoch || (current && current.id !== response.user.id)) {
          throw new AuthAttemptSupersededError();
        }
        if (response.sessionId !== target || (owner && owner.userId !== response.user.id)) {
          throw new UnexpectedAuthResponseError(200);
        }
        if (startedGeneration === null) {
          // Resuming from the cookie: only if nobody signed in or out while the request was out.
          if (this.session.isAuthenticated() || !stillWanted()) {
            throw new AuthAttemptSupersededError();
          }
          this.session.start(
            response.accessToken,
            response.expiresIn,
            response.user,
            Date.now(),
            target,
          );
        } else if (
          this.owners.hasLogoutIntent(target) ||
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
          if (error.status === 401) {
            this.owners.release(target); // a 403 (CSRF) says nothing about the session
          }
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
    this.inFlightTarget = target;
    return shared;
  }

  /**
   * App start: resume the recorded owner session, if there is one. Without an owner record, or in a
   * browser that cannot coordinate tabs, no request is made. Never fails: anonymous is a valid
   * outcome, and public pages work either way.
   */
  async restore(): Promise<void> {
    if (!this.supported() || !this.owners.read()) {
      return;
    }
    try {
      await firstValueFrom(this.refresh());
    } catch {
      // Expired or revoked: continue anonymously.
    }
  }

  /**
   * Signs out. The local session is cleared and ownership given up at once, so this browser does not
   * restore it. The server session named **at this moment** is then ended under the same lock as the
   * other cookie writers, reading the CSRF cookie only once the lock is held. The intention is
   * recorded before the request leaves and removed only by the server's confirmation (204).
   *
   * CP3-R1b.3b still owes: recording it before any wait, sending outside the lock, retrying, and
   * telling the person when the server has not confirmed.
   */
  logout(): Observable<void> {
    return defer(() => {
      const target = this.session.sessionId() ?? this.owners.read()?.sessionId ?? null;
      // Anything in flight is stale from here on: a late 200 must not bring the session back.
      this.invalidate();
      this.session.clear();
      if (target !== null) {
        this.owners.release(target);
      }
      const end = async (): Promise<void> => {
        if (target !== null) {
          await this.endSession(target);
        }
      };
      // Ending one named session is idempotent and needs no coordination where there are no locks.
      return from(webLocksAvailable() ? this.locked(end) : end());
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
    return withCrossTabLock(REFRESH_LOCK, work);
  }

  /** What authentication needs from the browser (ADR-0038 section 11). */
  private supported(): boolean {
    return webLocksAvailable() && this.owners.isAvailable();
  }

  /** True while a sign-in is pending or in flight, or `sessionId` is to be logged out. */
  private refreshSuppressed(sessionId: string): boolean {
    return (
      this.#pending() !== null || this.activeAttempts > 0 || this.owners.hasLogoutIntent(sessionId)
    );
  }

  private keepsChallenge(error: unknown): boolean {
    return error instanceof HttpErrorResponse && RETAINS_CHALLENGE.has(error.status);
  }

  /**
   * Asks the server for a CSRF cookie (`POST /auth/csrf`), for a browser that has none. It opens no
   * session. Fails with {@link CsrfUnavailableError}, never with the HTTP error, so its status is
   * not mistaken for an answer about a session. A 429 is not asked again before `Retry-After`.
   */
  private async bootstrapCsrf(): Promise<void> {
    if (Date.now() < this.csrfRetryAt) {
      throw new CsrfUnavailableError();
    }
    try {
      await firstValueFrom(issueCsrfToken(this.http, this.rootUrl));
    } catch (error: unknown) {
      if (error instanceof HttpErrorResponse && error.status === 429) {
        const seconds = Number(error.headers.get('Retry-After'));
        this.csrfRetryAt = Date.now() + (seconds > 0 ? seconds : 60) * 1000;
      }
      throw new CsrfUnavailableError();
    }
    if (!this.xsrf.getToken()) {
      throw new CsrfUnavailableError();
    }
  }

  /**
   * `POST /auth/logout` for exactly `sessionId`, with its intention recorded first. True only for a
   * confirmed revocation (204); every other outcome leaves the intention in place. Retried once, and
   * only after a 403 `CSRF_REJECTED`, which changed nothing. Never throws. Callers hold the lock.
   */
  private async endSession(sessionId: string): Promise<boolean> {
    this.owners.recordLogoutIntent(sessionId);
    const send = async (): Promise<number> => {
      if (!this.xsrf.getToken()) {
        await this.bootstrapCsrf();
      }
      const params = { 'X-CSRF-Token': this.csrfToken(), 'X-Session-Id': sessionId };
      return (await firstValueFrom(logout(this.http, this.rootUrl, params))).status;
    };
    try {
      const status = await send().catch((error: unknown) => {
        if (error instanceof HttpErrorResponse && isCsrfRejection(error)) {
          return send();
        }
        throw error;
      });
      if (status !== 204) {
        return false;
      }
      this.owners.confirmLogout(sessionId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Runs one login or verification so that its response can only ever help the attempt that still
   * owns the tab, and so that its cookies cannot interleave with another writer.
   *
   * A response that is stale (superseded, cancelled) or refused is not applied. If it is a 200 that
   * names its session, that session is ended precisely ({@link endSession}); no other session is
   * touched. A response that is lost, ambiguous or unreadable names nothing: no page owns that
   * session, so none ever restores it, and the next sign-in's sweep revokes it (ADR-0038 sections 6
   * and 12). No earlier session is ended before the credentials leave (section 7), and nothing is
   * retried.
   *
   * The request runs under {@link REFRESH_LOCK}, the lock refreshes and logout use, so the cookie
   * jar changes one request at a time across every browser tab. A request that never completes holds
   * the lock. A cancel that arrives while waiting for the lock means nothing is ever sent.
   */
  private attempt<R>(
    id: number,
    send: () => Observable<HttpResponse<unknown>>,
    spec: {
      readonly operation: AuthOperation;
      /** Login only: drop this tab's in-memory session before the credentials leave. */
      readonly clearSession: boolean;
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
        if (spec.clearSession) {
          this.session.clear();
        }
        const refusal = spec.precheck?.(this.xsrf.getToken());
        if (refusal) {
          progress.settled = true;
          return fail(refusal);
        }
        let response: HttpResponse<unknown>;
        try {
          response = await firstValueFrom(send());
        } catch (error: unknown) {
          if (!this.owns(id)) {
            return fail(new AuthAttemptSupersededError());
          }
          progress.settled = true;
          return fail(error);
        }
        const cleanup = this.cleanupFor(response);
        if (!this.owns(id)) {
          // Stale: the body is dropped; the session it names is ended.
          return fail(new AuthAttemptSupersededError(), cleanup);
        }
        let value: R;
        try {
          const classified = classifyAuthResponse(response.status, response.body, spec.operation);
          progress.settled = true;
          value = apply(classified, this.xsrf.getToken());
        } catch (error: unknown) {
          progress.settled = true;
          return fail(error, cleanup);
        }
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

  /** Ends the session an unused 200 opened, if the response says which one that is. */
  private cleanupFor(response: HttpResponse<unknown>): (() => Promise<boolean>) | undefined {
    const sessionId = (response.body as { sessionId?: unknown } | null)?.sessionId;
    return response.status === 200 && isSessionId(sessionId)
      ? () => this.endSession(sessionId)
      : undefined;
  }

  /**
   * Takes ownership of a session this page just opened. The sweep's confirmations are applied first;
   * an id it does not list is unknown, not ended, whatever `sweepComplete` says.
   */
  private adopt(response: SignInResponse): void {
    for (const revoked of response.revokedSessionIds) {
      this.owners.confirmLogout(revoked);
    }
    if (!this.owners.adopt(response.sessionId, response.user)) {
      throw new UnsupportedBrowserError(); // storage failed: the session is not used
    }
    this.session.start(
      response.accessToken,
      response.expiresIn,
      response.user,
      Date.now(),
      response.sessionId,
    );
  }

  private csrfToken(): string {
    return this.xsrf.getToken() ?? '';
  }
}

/** The one refusal after which an idempotent logout may be sent again (ADR-0038 section 5). */
function isCsrfRejection(error: HttpErrorResponse): boolean {
  // The generated logout reads its answer as text, so a problem body arrives unparsed.
  return error.status === 403 && String(JSON.stringify(error.error)).includes('CSRF_REJECTED');
}
