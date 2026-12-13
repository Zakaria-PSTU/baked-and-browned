import { HttpClient, HttpErrorResponse, HttpXsrfTokenExtractor } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiConfiguration } from '../api/generated/api-configuration';
import { issueCsrfToken, logout } from '../api/generated/functions';
import { CsrfUnavailableError } from './auth-attempt';
import { unlessHeldElsewhere } from './cross-tab-lock';
import { SessionOwnerStore } from './session-owner';

/**
 * What a logout can truthfully claim (ADR-0038 section 8).
 *
 * - `confirmed`: the server revoked the session.
 * - `unconfirmed`: this browser will not restore it, but the server has not confirmed.
 * - `unprotected`: neither: the browser could not save the request and nothing was confirmed.
 * - `nothing`: there was no session to end.
 */
export type LogoutOutcome = 'confirmed' | 'unconfirmed' | 'unprotected' | 'nothing';

/** What the person is told. No identifier or internal detail appears in any of them. */
export const LOGOUT_MESSAGES: Record<Exclude<LogoutOutcome, 'nothing'>, string> = {
  confirmed: 'You have been signed out.',
  unconfirmed: 'Signed out on this device. Server sign-out could not yet be confirmed.',
  unprotected:
    'You have been signed out in this tab, but the browser could not save the sign-out request. ' +
    'Server sign-out may still be incomplete.',
};

/** Prefix of the per-session Web Lock that keeps two tabs from sending one logout at once. */
export const LOGOUT_LOCK_PREFIX = 'bb-auth-logout:';

/** The most sessions one reconciliation pass tries; the server sweeps the same number. */
export const MAX_PER_PASS = 10;

/** How soon an automatic trigger may try the same session again. */
export const AUTOMATIC_RETRY_SPACING_MS = 5000;

/** `Retry-After` in milliseconds; a minute when it is missing or unreadable. */
function retryAfterMs(error: HttpErrorResponse): number {
  const seconds = Number(error.headers.get('Retry-After'));
  return (seconds > 0 ? seconds : 60) * 1000;
}

/**
 * The one refusal after which an idempotent logout may be sent again (ADR-0038 section 5): a 403
 * whose problem body has exactly the code `CSRF_REJECTED`. The generated logout reads its answer as
 * text, so the body usually arrives unparsed.
 */
export function isCsrfRejection(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 403) {
    return false;
  }
  let body: unknown = error.error;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return false;
    }
  }
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: unknown }).code === 'CSRF_REJECTED'
  );
}

/** The server-issued CSRF cookie (`POST /auth/csrf`), for a browser that has none. */
@Injectable({ providedIn: 'root' })
export class CsrfBootstrap {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;
  private readonly xsrf = inject(HttpXsrfTokenExtractor);
  /** Epoch ms before which the bootstrap is not asked again (its `Retry-After`). */
  private retryAt = 0;
  private inFlight: Promise<void> | null = null;

  /**
   * One request at a time: a startup retry and a refresh may both need the cookie. Opens no session. Fails with {@link CsrfUnavailableError}, never with the HTTP error, so its
   * status is not mistaken for an answer about a session.
   */
  run(): Promise<void> {
    this.inFlight ??= this.request().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private async request(): Promise<void> {
    if (Date.now() < this.retryAt) {
      throw new CsrfUnavailableError();
    }
    try {
      await firstValueFrom(issueCsrfToken(this.http, this.rootUrl));
    } catch (error: unknown) {
      if (error instanceof HttpErrorResponse && error.status === 429) {
        this.retryAt = Date.now() + retryAfterMs(error);
      }
      throw new CsrfUnavailableError();
    }
    if (!this.xsrf.getToken()) {
      throw new CsrfUnavailableError();
    }
  }
}

/**
 * Delivers logouts, each for exactly one `sessionId`, and retries unconfirmed ones when a trigger
 * asks. It never schedules a retry by itself, and only a 204 (here) or the sign-in sweep removes an
 * intention. It never waits for the authentication lock.
 */
@Injectable({ providedIn: 'root' })
export class LogoutReconciliation {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;
  private readonly xsrf = inject(HttpXsrfTokenExtractor);
  private readonly csrf = inject(CsrfBootstrap);
  private readonly owners = inject(SessionOwnerStore);

  private readonly inFlight = new Map<string, Promise<boolean>>();
  private readonly attemptedAt = new Map<string, number>();
  /** Epoch ms before which no logout is sent (the server's `Retry-After`, one limit per client). */
  private retryAt = 0;

  /**
   * Records the intention, then sends: for an explicit logout and for a session nobody may use. The
   * request leaves before this returns when a CSRF cookie is present. True only on confirmation.
   */
  end(sessionId: string): Promise<boolean> {
    this.owners.recordLogoutIntent(sessionId);
    // Tidying only: the intention already blocks the session, so nothing waits for this.
    void this.owners.exclusively(() => this.owners.release(sessionId));
    const sent = this.send(sessionId, true);
    // Marks this logout as being sent, so other tabs do not send it too. The send does not wait.
    void unlessHeldElsewhere(LOGOUT_LOCK_PREFIX + sessionId, () => sent, false);
    return sent;
  }

  /**
   * One attempt for each pending intention, independently per session, skipping one already being
   * sent here or in another tab. `spacing` skips sessions tried that recently. Without `bootstrap`
   * nothing is sent when there is no CSRF cookie.
   */
  async reconcile(options: { bootstrap?: boolean; spacing?: number } = {}): Promise<void> {
    const { bootstrap = true, spacing = 0 } = options;
    const last = (id: string): number => this.attemptedAt.get(id) ?? 0;
    const due = this.owners
      .pendingLogouts()
      .filter((id) => !this.inFlight.has(id) && !this.triedWithin(id, spacing))
      .sort((a, b) => last(a) - last(b))
      .slice(0, MAX_PER_PASS);
    await Promise.all(due.map((id) => this.retry(id, bootstrap)));
  }

  /** As {@link reconcile}, for one session another tab recorded. */
  retry(sessionId: string, bootstrap = true, spacing = 0): Promise<boolean> {
    if (this.triedWithin(sessionId, spacing)) {
      return Promise.resolve(false);
    }
    return unlessHeldElsewhere(
      LOGOUT_LOCK_PREFIX + sessionId,
      // Confirmed by someone else while this was waiting to start: nothing to send.
      () =>
        this.owners.hasLogoutIntent(sessionId)
          ? this.send(sessionId, bootstrap)
          : Promise.resolve(true),
      false,
    );
  }

  private triedWithin(sessionId: string, spacing: number): boolean {
    const at = this.attemptedAt.get(sessionId);
    return at !== undefined && Date.now() - at < spacing;
  }

  private send(sessionId: string, bootstrap: boolean): Promise<boolean> {
    const running = this.inFlight.get(sessionId);
    if (running) {
      return running;
    }
    if (Date.now() < this.retryAt || (!bootstrap && !this.xsrf.getToken())) {
      return Promise.resolve(false);
    }
    this.attemptedAt.set(sessionId, Date.now());
    const sent = this.deliver(sessionId).finally(() => this.inFlight.delete(sessionId));
    this.inFlight.set(sessionId, sent);
    return sent;
  }

  /** `POST /auth/logout` for exactly `sessionId`. Never throws. */
  private async deliver(sessionId: string): Promise<boolean> {
    const post = async (): Promise<number> => {
      if (!this.xsrf.getToken()) {
        await this.csrf.run();
      }
      // Read immediately before sending: another tab may just have rotated it.
      const params = { 'X-CSRF-Token': this.xsrf.getToken() ?? '', 'X-Session-Id': sessionId };
      return (await firstValueFrom(logout(this.http, this.rootUrl, params))).status;
    };
    try {
      const status = await post().catch((error: unknown) => {
        if (isCsrfRejection(error)) {
          return post(); // once: the refusal changed nothing
        }
        throw error;
      });
      if (status !== 204) {
        return false;
      }
      await this.owners.exclusively(() => this.owners.confirmLogout(sessionId));
      return true;
    } catch (error: unknown) {
      if (error instanceof HttpErrorResponse && error.status === 429) {
        this.retryAt = Date.now() + retryAfterMs(error);
      }
      return false;
    }
  }
}
