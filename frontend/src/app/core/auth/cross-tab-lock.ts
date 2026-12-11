/**
 * A first-come-first-served mutex for one tab, used where Web Locks do not exist. It starts the
 * work synchronously when nothing holds it, so an uncontended call behaves exactly like an
 * unguarded one.
 */
export class TabMutex {
  private held = false;
  private readonly waiters: (() => void)[] = [];

  run<T>(work: () => Promise<T>): Promise<T> {
    if (!this.held) {
      this.held = true;
      return this.execute(work);
    }
    return new Promise<T>((resolve, reject) => {
      this.waiters.push(() => void this.execute(work).then(resolve, reject));
    });
  }

  private execute<T>(work: () => Promise<T>): Promise<T> {
    let result: Promise<T>;
    try {
      result = work();
    } catch (error: unknown) {
      result = Promise.reject(error);
    }
    return result.finally(() => {
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.held = false;
      }
    });
  }
}

/**
 * Runs `work` while holding a browser-wide Web Lock, so only one tab at a time does it.
 *
 * Refresh tokens rotate and a reused token revokes the whole session, so two tabs must never
 * refresh with the same cookie at once. Under the lock, a second tab's request is created only
 * after the first tab's response has updated the cookie jar, so it presents the new token.
 *
 * Where Web Locks are unavailable (old browsers, test environments) the work is serialized only
 * within this tab, by `tabMutex` when one is given.
 *
 * **Limits, stated plainly:**
 * - Without Web Locks, tabs cannot coordinate with each other, so two tabs may write cookies at the
 *   same moment. The cleanup after a response therefore only ever ends the session whose CSRF
 *   cookie it just saw (see `AuthService.endJarSession`), never one a newer writer put in the jar.
 *   The same gap means a sibling tab's live request can look like an interrupted one, so recovery
 *   (`AuthService.settle`) may end a session that tab has just created, and the recheck that
 *   discards a pending MFA challenge when the cookie state moved (F03) is best effort.
 * - Even with Web Locks, the lock is held for as long as the work runs: a request that never
 *   completes holds it, and every later sign-in, verification, logout or refresh waits behind it.
 *   There is no timeout, because releasing it early would let two cookie writers overlap.
 */
export function withCrossTabLock<T>(
  name: string,
  work: () => Promise<T>,
  tabMutex?: TabMutex,
): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) {
    return locks.request(name, () => work());
  }
  return tabMutex ? tabMutex.run(work) : work();
}
