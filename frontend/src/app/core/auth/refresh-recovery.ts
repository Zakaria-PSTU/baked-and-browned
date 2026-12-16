import { Injectable } from '@angular/core';

/** Prefix of the per-session `localStorage` key of the in-flight refresh marker. */
export const IN_FLIGHT_KEY_PREFIX = 'bb.auth.refresh-in-flight.v3.';

/** `localStorage` key of the in-flight refresh marker of one session. */
export const inFlightKey = (sessionId: string): string => IN_FLIGHT_KEY_PREFIX + sessionId;

interface InFlightMarker {
  /** When the refresh was sent (epoch ms); informational, elapsed time never clears a marker. */
  ts: number;
}

/**
 * QA-01 recovery across page loads, fail-closed (ADR-0023, amendment V36). A refresh writes a marker
 * for its session before it is sent and removes it when its response arrives. If the page unloads
 * first, the `keepalive` request may still complete, and whether the browser then stored the rotated
 * HttpOnly refresh cookie cannot be proven from script: the readable evidence cookie is set by the
 * same response, but a browser may accept it and reject the refresh cookie (partial acceptance, V36).
 * Sending a spent refresh cookie is read as theft and revokes the session, so a later page never
 * sends the refresh of a session whose marker is still stored. It fails closed and the user signs
 * in again; a new sign-in is a new session with no marker.
 *
 * Callers hold the cross-tab refresh lock, so markers never interleave. Storage failures (blocked or
 * full storage) only disable the recovery; they never fail a refresh.
 */
@Injectable({ providedIn: 'root' })
export class RefreshRecovery {
  /** Records that a refresh of `sessionId` is about to be sent. */
  markInFlight(sessionId: string, now = Date.now()): void {
    const marker: InFlightMarker = { ts: now };
    this.write(sessionId, JSON.stringify(marker));
  }

  /** True while an interrupted refresh of `sessionId` left its marker. */
  isInterrupted(sessionId: string): boolean {
    return this.read(sessionId) !== null;
  }

  /** The refresh's response (or a definitive error) arrived in this page, or the session ended. */
  clearInFlight(sessionId: string): void {
    this.write(sessionId, null);
  }

  private read(sessionId: string): InFlightMarker | null {
    try {
      const raw = globalThis.localStorage?.getItem(inFlightKey(sessionId));
      if (!raw) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as InFlightMarker).ts === 'number' &&
        Number.isFinite((parsed as InFlightMarker).ts)
      ) {
        return parsed as InFlightMarker;
      }
    } catch {
      // Unreadable storage or a malformed marker: nothing to recover.
    }
    this.write(sessionId, null);
    return null;
  }

  private write(sessionId: string, value: string | null): void {
    try {
      if (value === null) {
        globalThis.localStorage?.removeItem(inFlightKey(sessionId));
      } else {
        globalThis.localStorage?.setItem(inFlightKey(sessionId), value);
      }
    } catch {
      // Storage blocked or full: the refresh still works, only the recovery is lost.
    }
  }
}
