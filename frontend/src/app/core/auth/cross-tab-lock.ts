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
 * The lock is held for as long as the work runs: a request that never completes holds it, and
 * every later sign-in, verification, logout or refresh waits behind it. The deadlines are CP3-R1c.
 */
export function withCrossTabLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) {
    return Promise.reject(new Error('Web Locks are not available.'));
  }
  return locks.request(name, () => work());
}
