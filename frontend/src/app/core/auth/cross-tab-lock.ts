import {
  AUTH_LOCK_ACQUIRE_TIMEOUT,
  AuthLockTimeoutError,
  elapsed,
  monotonicNow,
} from './auth-deadlines';

/** Whether tabs can be coordinated. Authentication is refused without it (ADR-0038 section 11). */
export function webLocksAvailable(): boolean {
  return typeof (globalThis.navigator as Navigator | undefined)?.locks?.request === 'function';
}

/**
 * Runs `work` while holding a browser-wide Web Lock, so only one tab at a time does it.
 *
 * Refresh tokens rotate and a reused token revokes the whole session, so two tabs must never
 * refresh with the same cookie at once. Under the lock, a second tab's request is created only
 * after the first tab's response has updated the cookie jar, so it presents the new token.
 *
 * Where Web Locks are unavailable it rejects without running `work`: there is no per-tab fallback,
 * which could not coordinate the tabs that share the cookies.
 *
 * The lock is held for as long as the work runs, so the work must bound its own waits. Waiting for
 * the lock is bounded here: after `timeout` the waiter is withdrawn, `work` never runs and the
 * promise rejects with {@link AuthLockTimeoutError}. Aborting `signal` withdraws a waiter too. Neither
 * affects work that already holds the lock.
 */
export function withCrossTabLock<T>(
  name: string,
  work: () => Promise<T>,
  options: { readonly timeout?: number; readonly signal?: AbortSignal } = {},
): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) {
    return Promise.reject(new Error('Web Locks are not available.'));
  }
  const { timeout = AUTH_LOCK_ACQUIRE_TIMEOUT, signal } = options;
  const asked = monotonicNow();
  const waiter = new AbortController();
  let granted = false;
  let timedOut = false;
  const expire = (): void => {
    timedOut = true;
    waiter.abort();
  };
  const cancel = (): void => waiter.abort();
  const timer = setTimeout(expire, timeout);
  signal?.addEventListener('abort', cancel);
  if (signal?.aborted) {
    cancel();
  }
  const stopWaiting = (): void => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  };
  return new Promise<T>((resolve, reject) => {
    const failed = (error: unknown): void => {
      stopWaiting();
      reject(!granted && timedOut ? new AuthLockTimeoutError() : error);
    };
    locks
      .request(name, { signal: waiter.signal }, () => {
        stopWaiting();
        // A throttled timer may not have fired yet: the clock decides.
        if (elapsed(asked, timeout)) {
          return Promise.reject(new AuthLockTimeoutError());
        }
        granted = true;
        return work();
      })
      .then((value) => resolve(value as T), failed);
  });
}

/**
 * Runs `work` only if nobody holds the named lock, never waiting for it: otherwise resolves with
 * `busy`, because someone else is doing that work. Without Web Locks there is nobody to ask and
 * `work` runs, so use it only for work that is safe to do twice.
 */
export function unlessHeldElsewhere<T>(name: string, work: () => Promise<T>, busy: T): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) {
    return work();
  }
  return locks.request(name, { ifAvailable: true }, (lock) =>
    lock ? work() : Promise.resolve(busy),
  );
}
