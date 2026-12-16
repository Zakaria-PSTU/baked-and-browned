import {
  HttpClient,
  HttpErrorResponse,
  HttpResponse,
  HttpXsrfTokenExtractor,
} from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import {
  Observable,
  catchError,
  concat,
  defer,
  finalize,
  firstValueFrom,
  from,
  ignoreElements,
  map,
  shareReplay,
  switchMap,
  throwError,
} from 'rxjs';
import { ApiConfiguration } from '../api/generated/api-configuration';
import { getCurrentUser, login, register, verifyMfa } from '../api/generated/functions';
import type { RegisterRequest, SignInResponse, User } from '../api/generated/models';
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
  UnexpectedAuthResponseError,
  UnsupportedBrowserError,
  RefreshRecoveryUnresolvedError,
  classifyAuthResponse,
} from './auth-attempt';
import {
  AUTH_LOCK_ACQUIRE_TIMEOUT,
  AUTH_QUEUE_TTL,
  AUTH_REQUEST_TIMEOUT,
  AuthLockTimeoutError,
  AuthQueueExpiredError,
  AuthRequestTimeoutError,
  STARTUP_RENDER_DEADLINE,
  elapsed,
  monotonicNow,
  requestDeadline,
  withRequestDeadline,
} from './auth-deadlines';
import { AuthSession, SessionUser } from './auth-session';
import { webLocksAvailable, withCrossTabLock } from './cross-tab-lock';
import {
  AUTOMATIC_RETRY_SPACING_MS,
  CsrfBootstrap,
  LogoutOutcome,
  LogoutReconciliation,
  LogoutStatus,
} from './logout-reconciliation';
import { RefreshRecovery } from './refresh-recovery';
import { REFRESH_TRANSPORT } from './refresh-transport';
import { LOGOUT_KEY_PREFIX, SessionOwner, SessionOwnerStore, isSessionId } from './session-owner';

/** Web Lock name serializing refreshes across tabs (see {@link withCrossTabLock}). */
export const REFRESH_LOCK = 'bb-auth-refresh';

/** A value, or a promise of it where the short ownership lock was busy. */
type Soon<T> = T | Promise<T>;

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
  /** The latest intention then: a newer one means a sign-in or logout happened since (ADR-0038). */
  readonly intent: string;
  /** The logout generation its login started under: any logout since makes it obsolete. */
  readonly generation: string | null;
}

/** Statuses after which a challenge may still be answerable: nothing was spent or it may be retried. */
const RETAINS_CHALLENGE = new Set([401, 422, 429, 503]);

/** Who held the browser at an earlier moment. */
export interface ExpectedOwnership {
  /** The owning session, or null for none. */
  readonly owner: string | null;
  /** The latest sign-in intention, or null for none. */
  readonly intent: string | null;
  /** The logout generation, or null before any logout. */
  readonly generation: string | null;
}

/**
 * Login, registration, logout and access-token refresh against `/api/v1/auth`.
 *
 * Refresh tokens rotate on every use and a reused one ends the session server-side, so
 * {@link refresh} is single-flight within the tab (concurrent callers share one request) and
 * serialized across tabs with a Web Lock.
 *
 * ADR-0038: each session has its own refresh cookie, so every refresh and logout names its
 * `sessionId`, chosen **before** any wait and never replaced by a newer one. The only session this
 * page restores is the recorded owner ({@link SessionOwnerStore}); a session no page adopted is
 * never refreshed and is swept by the next sign-in. Without Web Locks and working storage nothing
 * signs in or restores.
 *
 * Kept apart: the server's session (`sessionId`), this tab's operation (`epoch`), the browser-wide
 * latest user intention (the store's `intent`) and the logout generation the operation started
 * under. An operation applies its result only while the last three are still its own.
 *
 * QA-01 (ADR-0023 rev 4, amendment V36): the refresh is sent with `keepalive`, so a navigation, reload
 * or tab close does not drop it, but the next page never sends the refresh of a session whose
 * previous refresh was interrupted ({@link RefreshRecovery}); the user signs in again.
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
  private readonly csrf = inject(CsrfBootstrap);
  private readonly logouts = inject(LogoutReconciliation);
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

  /** One per operation that may be waiting for the lock; aborted once it is superseded. */
  private readonly waiters = new Set<AbortController>();
  /** The sessions the shown sign-out notice is about and the server has not confirmed. */
  private readonly unconfirmed = new Set<string>();

  readonly #logoutStatus = signal<LogoutStatus | null>(null);
  /** What can truthfully be said about signing out (see `LOGOUT_MESSAGES`). */
  readonly logoutStatus = this.#logoutStatus.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(this.logouts.onConfirmed((id) => this.noteConfirmed(id)));
    const view = globalThis.window;
    if (!view) {
      return;
    }
    // Another tab wrote: a tab is not told of its own writes.
    const onStorage = (event: StorageEvent): void => {
      this.syncOwnership();
      const id = event.key?.startsWith(LOGOUT_KEY_PREFIX)
        ? event.key.slice(LOGOUT_KEY_PREFIX.length)
        : null;
      if (isSessionId(id) && event.newValue !== null) {
        void this.logouts.retry(id, this.#pending() === null, AUTOMATIC_RETRY_SPACING_MS);
      } else if (isSessionId(id)) {
        this.noteConfirmed(id); // only a confirmation removes an intention
      }
    };
    const onOnline = (): void => {
      void this.logouts.reconcile({
        // A new CSRF cookie would discard a challenge that is waiting for its code.
        bootstrap: this.#pending() === null,
        spacing: AUTOMATIC_RETRY_SPACING_MS,
      });
    };
    view.addEventListener('storage', onStorage);
    view.addEventListener('online', onOnline);
    inject(DestroyRef).onDestroy(() => {
      view.removeEventListener('storage', onStorage);
      view.removeEventListener('online', onOnline);
    });
  }

  /**
   * Sends the credentials. An administrator's correct password answers 202: the outcome is
   * `mfa-required` and the challenge is held privately for {@link verifyMfa}; no session, no
   * cookie. Everyone else gets 200 and a session, as before.
   *
   * Unsubscribing cancels the attempt (see {@link attempt}); the credentials are not kept.
   */
  /**
   * `expected` is for a sign-in that follows from something begun earlier (registration): it goes
   * ahead only if the browser is still held as it was then, checked in the same lock that records
   * this sign-in's intention. Otherwise nothing is sent and no intention is recorded. An explicit
   * sign-in passes none and replaces whoever is there.
   */
  login(
    identifier: string,
    password: string,
    expected?: ExpectedOwnership,
  ): Observable<LoginOutcome> {
    return this.signIn(identifier, password, expected?.generation, expected);
  }

  /** `since` is the logout generation of an operation that began earlier (registration). */
  private signIn(
    identifier: string,
    password: string,
    since?: string | null,
    expected?: ExpectedOwnership,
  ): Observable<LoginOutcome> {
    return defer(() => {
      if (!this.supported()) {
        return throwError(() => new UnsupportedBrowserError());
      }
      // Older unconfirmed logouts are tried again; the sign-in does not wait for them.
      void this.logouts.reconcile({ bootstrap: false });
      const generation = since === undefined ? this.owners.logoutGeneration() : since;
      if (generation === undefined) {
        return throwError(() => new UnsupportedBrowserError());
      }
      const id = this.begin();
      // Asked for now, so sign-ins record their intentions in the order they were made.
      const claim = this.claimIntent(id, generation, expected && (() => this.unmet(expected)));
      return this.attempt(
        id,
        generation,
        claim,
        () => login(this.http, this.rootUrl, { body: { identifier, password } }),
        { operation: 'login', clearSession: true },
        (classified, landed, intent): Soon<LoginOutcome> => {
          if (classified.kind === 'session') {
            const done = (): LoginOutcome => ({ kind: 'signed-in' });
            const adopting = this.adopt(classified.response, id, intent, generation);
            return adopting ? adopting.then(done) : done();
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
            intent,
            generation,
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
      // Checked before this verification records its own intention over the challenge's.
      if (
        this.owners.logoutGeneration() !== pending.generation ||
        this.owners.intentState(pending.intent) !== 'current'
      ) {
        this.#pending.set(null);
        return throwError(() => new MfaChallengeObsoleteError());
      }
      const id = this.begin(true);
      this.verifyingEpoch = id;
      let challenge = pending;
      const claim = this.claimIntent(
        id,
        pending.generation,
        () =>
          this.#pending() === pending && this.owners.intentState(pending.intent) === 'current'
            ? null
            : new MfaChallengeObsoleteError(),
        (intent) => {
          challenge = { ...pending, intent };
          this.#pending.set(challenge);
        },
      );
      return this.attempt(
        id,
        pending.generation,
        claim,
        () => verifyMfa(this.http, this.rootUrl, { body: { challengeToken: pending.token, code } }),
        {
          operation: 'verify',
          clearSession: false,
          // Rechecked under the lock, right before sending: a proof queued behind another
          // writer must not go out after its challenge ran out, another session appeared, or the
          // shared cookie state moved on since the challenge was issued (F03, best effort).
          precheck: (xsrfBefore, intent) => {
            if (Date.now() >= pending.expiresAt) {
              return new MfaChallengeExpiredError();
            }
            if (this.session.isAuthenticated()) {
              return new AuthStateConflictError();
            }
            if (
              this.#pending() !== challenge ||
              xsrfBefore !== challenge.jarXsrf ||
              this.owners.logoutGeneration() !== challenge.generation ||
              this.owners.intentState(intent) !== 'current'
            ) {
              return new MfaChallengeObsoleteError();
            }
            return null;
          },
        },
        (classified, _landed, intent): Soon<void> => {
          this.#pending.set(null);
          if (classified.kind === 'session') {
            return this.adopt(classified.response, id, intent, pending.generation);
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
      // A logout while the account is being created also cancels the sign-in that would follow.
      const since = this.owners.logoutGeneration();
      if (since === undefined) {
        return throwError(() => new UnsupportedBrowserError());
      }
      return register(this.http, this.rootUrl, { body: request }).pipe(
        switchMap(() => this.signIn(request.phone, request.password, since)),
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
   * before any wait, together with the owner record and the latest intention. Before sending and
   * before applying, the record must still be the same one, nobody may have signed in or out since,
   * the session must have no logout intention and all of that must be readable. A signed-in session
   * that is no longer the shared owner is dropped from memory and not refreshed.
   *
   * A refresh that is overtaken is obsolete: it sends nothing (or discards what it got), installs
   * nothing, emits no token, and its failure clears nothing; it ends with
   * {@link AuthAttemptSupersededError}. It is also refused while a sign-in is pending or in flight,
   * so it can never adopt a session by accident.
   *
   * 8C.1 R2 (F02): a refresh also belongs to the authentication **lifecycle** that asked for it
   * ({@link AuthSession.generation}). It rotates the token only inside that lifecycle; if the session
   * was cleared or replaced meanwhile (even by a sign-in of the same account), its token is dropped
   * and its failure clears nothing.
   *
   * `accepted` is the caller's own limit, asked again before sending and before applying (the
   * startup deadline, which must hold even if its timer is late).
   */
  refresh(accepted: () => boolean = () => true): Observable<string> {
    if (!this.supported()) {
      return throwError(() => new UnsupportedBrowserError());
    }
    // Never "resume" whoever owns the browser now in place of a session just dropped.
    if (this.syncOwnership()) {
      return throwError(() => new AuthAttemptSupersededError());
    }
    const startedGeneration = this.session.generation();
    const owner = this.owners.read();
    const target =
      startedGeneration === null ? (owner?.sessionId ?? null) : this.session.sessionId();
    const intent = this.owners.intent();
    const generation = this.owners.logoutGeneration();
    if (
      owner === null ||
      intent === undefined ||
      target === null ||
      owner.sessionId !== target ||
      this.refreshSuppressed(target)
    ) {
      return throwError(() => new AuthAttemptSupersededError());
    }
    if (this.inFlightRefresh && this.inFlightTarget === target) {
      return this.inFlightRefresh;
    }
    const startedEpoch = this.epoch;
    const queued = monotonicNow();
    const waiter = this.waiter();
    const expired = (): void => {
      if (elapsed(queued, AUTH_QUEUE_TTL)) {
        throw new AuthQueueExpiredError();
      }
    };
    /** Still allowed to send, or to apply, a refresh of `target`. */
    const stillWanted = (): boolean => {
      if (!accepted() || startedEpoch !== this.epoch || this.refreshSuppressed(target)) {
        return false;
      }
      const now = this.owners.read();
      return (
        now !== null &&
        now.sessionId === target &&
        now.userId === owner.userId &&
        now.role === owner.role &&
        now.epoch === owner.epoch &&
        now.generation === owner.generation &&
        this.owners.logoutGeneration() === generation &&
        this.owners.intentState(intent) === 'current'
      );
    };
    const abandon = (): AuthAttemptSupersededError => {
      this.syncOwnership();
      return new AuthAttemptSupersededError();
    };
    const shared: Observable<string> = defer(() =>
      this.locked(async () => {
        // A refresh interrupted by an earlier page may or may not have stored its rotated cookies,
        // and the HttpOnly refresh cookie cannot be inspected (V36): never send it then.
        const interrupted = this.recovery.isInterrupted(target);
        // Waiting for the lock (and the recovery) took time: re-validate before sending anything.
        if (!stillWanted()) {
          throw abandon();
        }
        if (interrupted) {
          // The cookie may be spent: sending it would be read as theft (F-R3-02, V36).
          throw new RefreshRecoveryUnresolvedError();
        }
        if (!this.xsrf.getToken()) {
          await this.csrf.run().catch((error: unknown) => {
            expired();
            throw error;
          });
          if (!stillWanted()) {
            throw abandon();
          }
        }
        expired();
        // The CSRF cookie is read inside the lock: another tab may just have rotated it.
        const csrfToken = this.csrfToken();
        this.recovery.markInFlight(target);
        try {
          const response = await withRequestDeadline((signal) =>
            this.transport(csrfToken, target, signal),
          );
          this.recovery.clearInFlight(target);
          return response;
        } catch (error: unknown) {
          // The marker stays unless the answer shows that nothing was rotated. Status 0 or a
          // timeout: no response reached this page (an unload aborts the page's promise while the
          // keepalive request still completes). 5xx: the API failed, or a gateway lost its answer,
          // perhaps after the rotation committed. Either way the cookie may be spent.
          const unknown =
            error instanceof AuthRequestTimeoutError ||
            (error instanceof HttpErrorResponse && (error.status === 0 || error.status >= 500));
          if (!unknown) {
            this.recovery.clearInFlight(target);
          }
          throw error;
        }
      }, waiter.signal),
    ).pipe(
      map((response) => {
        // The browser has already applied the rotated cookies; only the body can be dropped. A
        // refresh never changes who is signed in, so one for another account or session is dropped.
        const current = this.session.user();
        if (startedEpoch !== this.epoch || (current && current.id !== response.user.id)) {
          throw new AuthAttemptSupersededError();
        }
        if (
          response.sessionId !== target ||
          owner.userId !== response.user.id ||
          !keepsRole(owner, current, response.user)
        ) {
          throw new UnexpectedAuthResponseError(200);
        }
        if (!stillWanted()) {
          throw abandon();
        }
        if (startedGeneration === null) {
          // Resuming from the cookie: only if nobody signed in meanwhile.
          if (this.session.isAuthenticated()) {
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
        if (
          startedEpoch !== this.epoch ||
          this.session.generation() !== startedGeneration ||
          this.owners.intentState(intent) === 'superseded'
        ) {
          // Obsolete: whatever happened to it says nothing about the newer state.
          return throwError(() => new AuthAttemptSupersededError());
        }
        if (error instanceof RefreshRecoveryUnresolvedError) {
          // Local sign-out only; nothing was sent, so nothing is known about the server session.
          this.session.clear();
          void this.owners.exclusively(() => this.owners.release(target)).catch(() => undefined);
        }
        if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403)) {
          this.session.clear();
          if (error.status === 401) {
            // A 403 (CSRF) says nothing about the session.
            // If the lock is not to be had, the record stays and its next refresh is refused too.
            void this.owners.exclusively(() => this.owners.release(target)).catch(() => undefined);
          }
        }
        return throwError(() => error);
      }),
      finalize(() => {
        this.waiters.delete(waiter);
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
   * Drops the in-memory session unless it is, verifiably, still the shared owner (see
   * {@link syncOwnership}); true while a session remains. Sends and writes nothing.
   */
  confirmOwnership(): boolean {
    this.syncOwnership();
    return this.session.isAuthenticated();
  }

  /**
   * A {@link refresh} whose request is sent after this is subscribed: for a caller that needs the
   * server's answer as of now, not one asked for earlier.
   *
   * A refresh already under way for this session is waited for, never run beside: its success is
   * not this caller's answer, so another follows it; its failure is passed on and nothing more is
   * sent, whether the session was refused or the outcome is unknown. `stillWanted` is asked before
   * that second request.
   */
  refreshAfterCurrent(stillWanted: () => boolean): Observable<string> {
    return defer(() => {
      const earlier = this.inFlightRefresh;
      if (!earlier || this.inFlightTarget !== this.session.sessionId()) {
        return this.refresh();
      }
      const next = defer(() => {
        // It has completed, but its own clean-up has not run yet: do not join it again.
        if (this.inFlightRefresh === earlier) {
          this.inFlightRefresh = null;
        }
        return stillWanted() ? this.refresh() : throwError(() => new AuthAttemptSupersededError());
      });
      return concat(earlier.pipe(ignoreElements()), next);
    });
  }

  /**
   * App start: retry unconfirmed logouts (not waited for), then resume the recorded owner session,
   * if there is one. Without an owner record, or in a browser that cannot coordinate tabs, no
   * refresh is made. Never fails: anonymous is a valid outcome, and public pages work either way.
   */
  async restore(): Promise<void> {
    const started = monotonicNow();
    this.announceEarlierLogouts();
    void this.logouts.reconcile();
    if (!this.supported() || !this.owners.read()) {
      return;
    }
    const epoch = this.epoch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        // Superseded, not aborted: a rotation already sent may still store its cookie, but its
        // response can no longer sign this page in.
        if (this.epoch === epoch) {
          this.invalidate();
        }
        resolve();
      }, STARTUP_RENDER_DEADLINE);
    });
    const inTime = (): boolean => !elapsed(started, STARTUP_RENDER_DEADLINE);
    const restored = firstValueFrom(this.refresh(inTime)).then(
      () => undefined,
      () => undefined, // expired, revoked or unreachable: continue anonymously
    );
    await Promise.race([restored, deadline]);
    clearTimeout(timer);
  }

  /**
   * Signs out. All of this happens at once, before anything is waited for: the target is the session
   * this tab is signed in to (else the recorded owner), local authentication ends, the logout
   * generation advances and the intention is recorded. The request then leaves without waiting for
   * any lock and is never re-pointed at a newer session. The result says only what is known, and
   * `confirmed` only when every session this logout named was confirmed. {@link logoutStatus} says
   * `pending` or `unprotected` at once, without waiting for the server.
   */
  logout(): Observable<LogoutOutcome> {
    return defer(() => {
      const owner = this.owners.read();
      const target = this.session.sessionId() ?? owner?.sessionId ?? null;
      const readable = this.owners.isReadable();
      // A sign-in this tab had not heard of, already accepted: it is not the one being signed out.
      const keep = owner && owner.sessionId !== target ? owner.sessionId : null;
      // Anything in flight, here or in another tab, is stale from here on.
      this.invalidate();
      this.session.clear();
      const barred = this.owners.advanceLogoutGeneration(keep);
      this.owners.beginIntent();
      this.#logoutStatus.set(null);
      this.unconfirmed.clear();
      // A sign-in that completed around this logout is ended with it.
      const overtaken = barred ? this.owners.supersededOwner() : null;
      const targets = [...new Set([target, overtaken])].filter((id) => id !== null);
      if (targets.length === 0) {
        return this.concluded(Promise.resolve(readable && barred ? 'nothing' : 'unprotected'));
      }
      // Every intention is stored before any request leaves.
      targets.forEach((id) => this.owners.recordLogoutIntent(id));
      targets.forEach((id) => this.unconfirmed.add(id));
      this.#logoutStatus.set(barred ? 'pending' : 'unprotected');
      // The new generation is what keeps this sign-out in place across tabs and reloads.
      const unconfirmed: LogoutOutcome = barred ? 'unconfirmed' : 'unprotected';
      return this.concluded(
        Promise.all(targets.map((id) => this.logouts.end(id))).then((ended) =>
          ended.every(Boolean) ? 'confirmed' : unconfirmed,
        ),
      );
    });
  }

  private concluded(outcome: Promise<LogoutOutcome>): Observable<LogoutOutcome> {
    const started = this.epoch;
    return from(
      outcome.then((value) => {
        if (started === this.epoch) {
          // Nothing newer has happened in this tab. Another tab may have had the confirmation.
          const confirmedMeanwhile = value !== 'nothing' && this.#logoutStatus() === 'confirmed';
          this.#logoutStatus.set(confirmedMeanwhile ? 'confirmed' : value);
        }
        return value;
      }),
    );
  }

  /**
   * The person has read that sign-outs are unconfirmed, just after one failed or on a later page:
   * later pages do not say it again for the same sessions. Nothing else changes; they stay blocked
   * here and are still sent. A notice dismissed while the answer is still awaited does not count.
   */
  acknowledgeLogoutNotice(): void {
    const status = this.#logoutStatus();
    if (status === 'earlier' || status === 'unconfirmed') {
      this.unconfirmed.forEach((id) => this.owners.markLogoutNoticeSeen(id));
    }
  }

  /** A sign-out from before this page loaded that the server has not confirmed. */
  private announceEarlierLogouts(): void {
    const pending = this.owners
      .unconfirmedLogouts()
      .filter((id) => !this.owners.isLogoutNoticeSeen(id));
    if (pending.length > 0 && this.#logoutStatus() === null) {
      pending.forEach((id) => this.unconfirmed.add(id));
      this.#logoutStatus.set('earlier');
    }
  }

  /** Updates the notice once every session it speaks of has been confirmed. */
  private noteConfirmed(sessionId: string): void {
    if (!this.unconfirmed.delete(sessionId) || this.unconfirmed.size > 0) {
      return;
    }
    const status = this.#logoutStatus();
    if (status === 'earlier') {
      this.#logoutStatus.set(null);
    } else if (status !== null && status !== 'nothing') {
      this.#logoutStatus.set('confirmed');
    }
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
    this.#logoutStatus.set(null);
    this.unconfirmed.clear();
    // A refresh in flight is now obsolete: later callers must start their own, not join it.
    this.inFlightRefresh = null;
    this.abandonWaiters();
    return ++this.epoch;
  }

  /** Makes every attempt in flight stale and drops the pending challenge. */
  private invalidate(): void {
    this.epoch++;
    this.inFlightRefresh = null;
    this.#pending.set(null);
    this.abandonWaiters();
  }

  private waiter(): AbortController {
    const waiter = new AbortController();
    this.waiters.add(waiter);
    return waiter;
  }

  /** Withdraws superseded lock waiters; it does nothing to an operation that holds the lock. */
  private abandonWaiters(): void {
    const superseded = [...this.waiters];
    this.waiters.clear();
    superseded.forEach((waiter) => waiter.abort());
  }

  private locked<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return withCrossTabLock(REFRESH_LOCK, work, { timeout: AUTH_LOCK_ACQUIRE_TIMEOUT, signal });
  }

  /** What authentication needs from the browser (ADR-0038 section 11). */
  private supported(): boolean {
    return webLocksAvailable() && this.owners.isAvailable();
  }

  /** Why `expected` no longer holds, or null. Call it under the ownership lock. */
  private unmet(expected: ExpectedOwnership): Error | null {
    // The logout generation is compared by the claim itself.
    return this.owners.isIntact() &&
      this.owners.intent() === expected.intent &&
      (this.owners.read()?.sessionId ?? null) === expected.owner
      ? null
      : new AuthAttemptSupersededError();
  }

  /** True while a sign-in is pending or in flight, or `sessionId` is to be logged out. */
  private refreshSuppressed(sessionId: string): boolean {
    return (
      this.#pending() !== null || this.activeAttempts > 0 || this.owners.hasLogoutIntent(sessionId)
    );
  }

  /**
   * Drops the in-memory session unless it is, verifiably, still the shared owner: another tab signed
   * in or out, a logout is pending, or storage cannot be read. Writes nothing, so a newer owner is
   * never touched. True when it dropped one.
   */
  private syncOwnership(): boolean {
    const sessionId = this.session.sessionId();
    if (sessionId === null) {
      return false;
    }
    const owner = this.owners.read();
    if (owner?.sessionId === sessionId && owner.userId === this.session.user()?.id) {
      return false;
    }
    this.session.clear();
    return true;
  }

  private keepsChallenge(error: unknown): boolean {
    return error instanceof HttpErrorResponse && RETAINS_CHALLENGE.has(error.status);
  }

  /**
   * Runs one login or verification so that its response can only ever help the attempt that still
   * owns the tab, and so that its cookies cannot interleave with another writer.
   *
   * A response that is stale (superseded here or in another tab, or cancelled) or refused is not
   * applied. If it is a 200 that names its session, an intention for exactly that session is recorded
   * and its logout sent; no other session is touched, and the lock is not held for it. A response that is lost, ambiguous or unreadable names nothing: no page owns that
   * session, so none ever restores it, and the next sign-in's sweep revokes it (ADR-0038 sections 6
   * and 12). No earlier session is ended before the credentials leave (section 7), and nothing is
   * retried.
   *
   * The request runs under {@link REFRESH_LOCK}, the lock refreshes use, so sign-ins and rotations
   * change the cookie jar one request at a time across every browser tab (a logout does not wait).
   * A cancel or a newer intention that arrives while waiting for the lock means nothing is ever
   * sent, and so does waiting longer than {@link AUTH_QUEUE_TTL}. The request itself is cancelled
   * after `AUTH_REQUEST_TIMEOUT`, which releases the lock.
   */
  private attempt<R>(
    id: number,
    generation: string | null,
    claim: () => Soon<string | Error>,
    send: () => Observable<HttpResponse<unknown>>,
    spec: {
      readonly operation: AuthOperation;
      /** Login only: drop this tab's in-memory session before the credentials leave. */
      readonly clearSession: boolean;
      /**
       * Checked under the lock, right before sending, with the CSRF cookie then in the jar; a
       * returned error stops the attempt.
       */
      readonly precheck?: (xsrfBefore: string | null, intent: string) => Error | null;
    },
    /** `landed` is the CSRF cookie in the jar when the response arrived. */
    apply: (classified: ClassifiedAuthResponse, landed: string | null, intent: string) => Soon<R>,
  ): Observable<R> {
    return new Observable<R>((subscriber) => {
      const progress = { settled: false };
      const queued = monotonicNow();
      const waiter = this.waiter();
      this.activeAttempts++;
      // The caller hears the outcome first. A cleanup records its intention at once and is not
      // waited for, so a slow or failing one delays neither the person nor the next sign-in.
      const fail = (error: unknown, cleanup?: () => void): void => {
        subscriber.error(error);
        cleanup?.();
      };
      /** Null while this attempt may still apply what it gets. */
      const stale = (intent: string): Error | null => {
        if (!this.owns(id)) {
          return new AuthAttemptSupersededError();
        }
        const latest = this.owners.logoutGeneration();
        if (latest === undefined) {
          return new UnsupportedBrowserError();
        }
        if (latest !== generation) {
          return new AuthAttemptSupersededError();
        }
        const state = this.owners.intentState(intent);
        if (state === 'current') {
          return null;
        }
        return state === 'superseded'
          ? new AuthAttemptSupersededError()
          : new UnsupportedBrowserError();
      };

      void this.locked(async () => {
        const claimed = claim();
        const intent = claimed instanceof Promise ? await claimed : claimed;
        if (!this.owns(id)) {
          // Cancelled while waiting for the lock: the credentials or the code are never sent.
          return fail(new AuthAttemptSupersededError());
        }
        if (typeof intent !== 'string') {
          progress.settled = true;
          // Nothing has been sent, whichever lock ran out.
          return fail(
            intent instanceof AuthLockTimeoutError ? new AuthQueueExpiredError() : intent,
          );
        }
        if (elapsed(queued, AUTH_QUEUE_TTL)) {
          progress.settled = true;
          return fail(new AuthQueueExpiredError());
        }
        const refusal = spec.precheck?.(this.xsrf.getToken(), intent) ?? stale(intent);
        if (refusal) {
          progress.settled = true;
          return fail(refusal);
        }
        if (spec.clearSession) {
          this.session.clear();
        }
        let response: HttpResponse<unknown>;
        const dispatched = monotonicNow();
        try {
          response = await firstValueFrom(send().pipe(requestDeadline()));
        } catch (error: unknown) {
          if (!this.owns(id)) {
            return fail(new AuthAttemptSupersededError());
          }
          progress.settled = true;
          return fail(error);
        }
        const cleanup = this.cleanupFor(response);
        // Too late counts even if the timer has not run; the response still names its session.
        const obsolete =
          stale(intent) ??
          (elapsed(dispatched, AUTH_REQUEST_TIMEOUT) ? new AuthRequestTimeoutError() : null);
        if (obsolete) {
          // Stale or late: the body is dropped; the session it names is ended.
          progress.settled = true;
          return fail(obsolete, cleanup);
        }
        let value: R;
        try {
          const classified = classifyAuthResponse(response.status, response.body, spec.operation);
          // Not settled until applied: a caller that stops listening meanwhile still cancels.
          const applied = apply(classified, this.xsrf.getToken(), intent);
          value = applied instanceof Promise ? await applied : applied;
          progress.settled = true;
        } catch (error: unknown) {
          progress.settled = true;
          return fail(error, cleanup);
        }
        subscriber.next(value);
        subscriber.complete();
      }, waiter.signal)
        .catch((error: unknown) => {
          // The lock was never granted (or the work itself threw): nothing more is sent.
          progress.settled = true;
          if (!this.owns(id)) {
            return subscriber.error(new AuthAttemptSupersededError());
          }
          subscriber.error(
            error instanceof AuthLockTimeoutError ? new AuthQueueExpiredError() : error,
          );
        })
        .finally(() => this.waiters.delete(waiter));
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
  private cleanupFor(response: HttpResponse<unknown>): (() => void) | undefined {
    const sessionId = (response.body as { sessionId?: unknown } | null)?.sessionId;
    return response.status === 200 && isSessionId(sessionId)
      ? () => void this.logouts.end(sessionId)
      : undefined;
  }

  /**
   * Records this sign-in's intention, in turn with other tabs' ownership changes. The lock is asked
   * for now; the returned function gives the id, or the reason the attempt no longer stands. An
   * attempt that a logout has already overtaken records nothing, so it supersedes nobody. `check`
   * runs before the intention is recorded, `claimed` right after.
   */
  private claimIntent(
    id: number,
    generation: string | null,
    check: () => Error | null = () => null,
    claimed: (intent: string) => void = () => undefined,
  ): () => Soon<string | Error> {
    let result: string | Error | undefined;
    const claiming = this.owners.exclusively(() => {
      const claim = (): string | Error => {
        if (!this.owns(id) || this.owners.logoutGeneration() !== generation) {
          return new AuthAttemptSupersededError();
        }
        const refusal = check();
        if (refusal) {
          return refusal;
        }
        const intent = this.owners.beginIntent();
        if (intent === null) {
          return new UnsupportedBrowserError();
        }
        claimed(intent);
        return intent;
      };
      return (result = claim());
    });
    // A lock that is not to be had is an answer too, never an unhandled rejection.
    const done = claiming.catch((error: unknown) => (result = error as Error));
    return () => result ?? done;
  }

  /**
   * Takes ownership of a session this page just opened, while its intention and logout generation
   * still stand, and only then authenticates this tab. Then the sweep's confirmations are applied; an
   * id it does not list is unknown, not ended, whatever `sweepComplete` says.
   */
  private adopt(
    response: SignInResponse,
    id: number,
    intent: string,
    generation: string | null,
  ): Soon<void> {
    let adopted = false;
    const done = this.owners.exclusively(() => {
      if (!this.owns(id)) {
        throw new AuthAttemptSupersededError();
      }
      const result = this.owners.adopt(response.sessionId, response.user, intent, generation);
      if (result === 'superseded') {
        // A late response resolves no other session's intention (ADR-0038 section 7).
        throw new AuthAttemptSupersededError();
      }
      for (const revoked of response.revokedSessionIds) {
        this.owners.confirmLogout(revoked);
      }
      if (result === 'failed') {
        throw new UnsupportedBrowserError(); // storage failed: the session is not used
      }
      // Immediately before using the token: a logout takes no lock.
      if (
        this.owners.read()?.sessionId !== response.sessionId ||
        this.owners.logoutGeneration() !== generation
      ) {
        throw new AuthAttemptSupersededError();
      }
      this.session.start(
        response.accessToken,
        response.expiresIn,
        response.user,
        Date.now(),
        response.sessionId,
      );
      adopted = true;
    });
    if (adopted) {
      return undefined;
    }
    return done.catch((error: unknown) => {
      // The sweep's confirmations are true although they could not be applied: keep the fact,
      // change no ownership. A sign-in that no longer stands resolves nothing.
      if (
        error instanceof AuthLockTimeoutError &&
        this.owns(id) &&
        this.owners.intentState(intent) === 'current' &&
        this.owners.logoutGeneration() === generation
      ) {
        response.revokedSessionIds.forEach((revoked) => this.owners.markLogoutConfirmed(revoked));
      }
      throw error;
    });
  }

  private csrfToken(): string {
    return this.xsrf.getToken() ?? '';
  }
}

/**
 * A refresh never raises privileges: ADMIN only for a session recorded and still held as ADMIN. A
 * demotion (ADMIN to CUSTOMER, finding F-2) is accepted.
 */
function keepsRole(owner: SessionOwner, current: User | null, next: User): boolean {
  if (next.role === 'ADMIN') {
    return owner.role === 'ADMIN' && (current === null || current.role === 'ADMIN');
  }
  return next.role === 'CUSTOMER';
}
