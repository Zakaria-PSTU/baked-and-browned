import { Injectable } from '@angular/core';

/** `localStorage` key of the in-flight refresh marker. */
export const IN_FLIGHT_KEY = 'bb.auth.refresh-in-flight.v2';

/** How long after a refresh started a later page waits for its rotated cookies (ADR-0023 rev 4). */
export const RECOVERY_BUDGET_MS = 5000;

/** How often the readable `XSRF-TOKEN` cookie is checked while waiting. */
export const RECOVERY_POLL_MS = 100;

interface InFlightMarker {
  /** When the refresh was sent (epoch ms). */
  ts: number;
  /** The session's `bb_rot_<id>` evidence value then; not a secret. Only its sign-in or refresh response replaces it. */
  xsrf: string | null;
}

/**
 * QA-01 recovery across page loads. A refresh writes a marker before it is sent and removes it
 * when its response arrives. If the page unloads first, the `keepalive` request still completes
 * and the browser stores the rotated cookies a little later; the next page finds the marker and
 * waits for `XSRF-TOKEN` to change before refreshing, instead of presenting the spent token.
 *
 * Callers hold the cross-tab refresh lock, so markers never interleave. Storage failures (blocked
 * or full storage) only disable the recovery; they never fail a refresh.
 */
@Injectable({ providedIn: 'root' })
export class RefreshRecovery {
  /** Records that a refresh is about to be sent while `xsrf` is the current CSRF cookie. */
  markInFlight(xsrf: string | null, now = Date.now()): void {
    const marker: InFlightMarker = { ts: now, xsrf };
    this.write(JSON.stringify(marker));
  }

  /** True while an interrupted refresh's marker is still stored (see {@link awaitInterruptedRefresh}). */
  isPending(): boolean {
    return this.read() !== null;
  }

  /** The refresh's response (or error) arrived in this page. */
  clearInFlight(): void {
    this.write(null);
  }

  /**
   * If an earlier refresh was interrupted, waits until the readable CSRF cookie holds a value other
   * than the one it was sent with (its rotation was stored), but no longer than
   * {@link RECOVERY_BUDGET_MS} after it was sent. A missing cookie proves nothing, and a value that appears after one was seen missing is not proof either.
   *
   * - `clear`: nothing to recover, or the rotation was stored. The marker is removed by `consumeAwaited()`.
   * - `unresolved`: the cookie is unchanged. It may be spent, so the caller must not send it
   *   (F-R3-02, ADR-0023 amendment). The marker is kept and elapsed time alone never clears it, so
   *   every later page also fails closed without waiting. A new sign-in rotates the CSRF cookie,
   *   which is what clears it. The client's own request deadline does not show that the server did
   *   not rotate.
   *
   * The marker stays in place while waiting: if this page is itself unloaded mid-wait (rapid
   * reloads), the next page still finds it.
   */
  async awaitInterruptedRefresh(readXsrf: () => string | null): Promise<'clear' | 'unresolved'> {
    const marker = this.read();
    if (!marker) {
      return 'clear';
    }
    const raw = this.readRaw();
    // Once the cookie has been seen missing, a later value may come from an unrelated CSRF bootstrap
    // rather than from the refresh's response, so it can no longer prove a rotation (which replaces
    // the value in place). Fails closed; sampled every poll, so a sub-poll clear is not excluded.
    let seenMissing = false;
    // No evidence cookie when the refresh was sent means no later value can prove anything.
    const rotated = (): boolean => {
      const now = readXsrf();
      seenMissing ||= now === null;
      return marker.xsrf !== null && !seenMissing && now !== marker.xsrf;
    };
    // A marker from the future (clock change) waits at most one budget.
    const deadline = Math.min(marker.ts, Date.now()) + RECOVERY_BUDGET_MS;
    while (Date.now() < deadline && !rotated()) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(RECOVERY_POLL_MS, deadline - Date.now())),
      );
    }
    if (!rotated()) {
      return 'unresolved';
    }
    // Removed by consumeAwaited(), once the caller is still wanted: an obsolete caller must leave it.
    this.awaited = raw;
    return 'clear';
  }

  /** The marker read by the last `clear` verdict, if any. */
  private awaited: string | null = null;

  /** Removes the marker the last `clear` verdict was based on, unless a newer one replaced it. */
  consumeAwaited(): void {
    if (this.awaited !== null && this.readRaw() === this.awaited) {
      this.write(null);
    }
    this.awaited = null;
  }

  private readRaw(): string | null {
    try {
      return globalThis.localStorage?.getItem(IN_FLIGHT_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private read(): InFlightMarker | null {
    try {
      const raw = globalThis.localStorage?.getItem(IN_FLIGHT_KEY);
      if (!raw) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as InFlightMarker).ts === 'number' &&
        Number.isFinite((parsed as InFlightMarker).ts) &&
        (typeof (parsed as InFlightMarker).xsrf === 'string' ||
          (parsed as InFlightMarker).xsrf === null)
      ) {
        return parsed as InFlightMarker;
      }
    } catch {
      // Unreadable storage or a malformed marker: nothing to recover.
    }
    this.write(null);
    return null;
  }

  private write(value: string | null): void {
    try {
      if (value === null) {
        globalThis.localStorage?.removeItem(IN_FLIGHT_KEY);
      } else {
        globalThis.localStorage?.setItem(IN_FLIGHT_KEY, value);
      }
    } catch {
      // Storage blocked or full: the refresh still works, only the recovery is lost.
    }
  }
}
