import { MonoTypeOperatorFunction, throwError, timeout } from 'rxjs';

/**
 * ADR-0038 section 9: every wait in the authentication lifecycle is bounded. All values are in
 * milliseconds. None of them shows that the server did, or did not, do anything.
 */

/** From `AuthService.restore()` (app initializer) until it resolves and the public app renders. */
export const STARTUP_RENDER_DEADLINE = 3000;
/** From asking for `bb-auth-refresh` until it is granted. */
export const AUTH_LOCK_ACQUIRE_TIMEOUT = 10_000;
/**
 * From the moment an operation is queued (`login`, the sign-in that follows `register`,
 * `verifyMfa`, `refresh`) until its request is dispatched. Never restarted by a later stage.
 */
export const AUTH_QUEUE_TTL = 10_000;
/** From dispatching one request (login, MFA, refresh, logout, CSRF) until its response. */
export const AUTH_REQUEST_TIMEOUT = 15_000;
/** From asking for `bb-auth-owner` until it is granted. */
export const OWNER_LOCK_ACQUIRE_TIMEOUT = 3000;

/** A lock was not granted in time, so the work behind it never ran. Says nothing about a session. */
export class AuthLockTimeoutError extends Error {
  constructor() {
    super('Another tab is still busy with sign-in.');
    this.name = 'AuthLockTimeoutError';
  }
}

/** A queued operation ran out of time before its request was sent. Nothing was sent for it. */
export class AuthQueueExpiredError extends Error {
  constructor() {
    super('The request waited too long and was not sent.');
    this.name = 'AuthQueueExpiredError';
  }
}

/** No response in time. The request left, so the server may or may not have acted on it. */
export class AuthRequestTimeoutError extends Error {
  constructor() {
    super('The server did not respond in time.');
    this.name = 'AuthRequestTimeoutError';
  }
}

/** Monotonic elapsed time where the platform has it (a changed wall clock does not move it). */
export function monotonicNow(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

/** True once `ttl` has passed since `since` (a {@link monotonicNow} value), timers or no timers. */
export function elapsed(since: number, ttl: number): boolean {
  return monotonicNow() - since >= ttl;
}

/**
 * Runs `work` with a signal that is aborted after `timeout`, and rejects with
 * {@link AuthRequestTimeoutError} then. Whatever `work` produces afterwards is ignored, and so is a
 * result that arrives after `timeout` while the timer has not run yet.
 */
export function withRequestDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeout = AUTH_REQUEST_TIMEOUT,
): Promise<T> {
  const controller = new AbortController();
  const started = monotonicNow();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AuthRequestTimeoutError());
      controller.abort();
    }, timeout);
    work(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        if (elapsed(started, timeout)) {
          reject(new AuthRequestTimeoutError());
          return;
        }
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * As {@link withRequestDeadline} for an `HttpClient` call: unsubscribing aborts the request, so a
 * late response is never observed.
 */
export function requestDeadline<T>(): MonoTypeOperatorFunction<T> {
  return timeout({
    first: AUTH_REQUEST_TIMEOUT,
    with: () => throwError(() => new AuthRequestTimeoutError()),
  });
}
