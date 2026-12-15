import { Injectable } from '@angular/core';
/** How long after a request was sent a later page may wait for its cookies (ADR-0023 rev 4). */
export const RECOVERY_BUDGET_MS = 5000;

/** How often the CSRF cookie is polled while waiting. */
export const RECOVERY_POLL_MS = 100;

/** `localStorage` key of the uncertain-session marker. */
export const UNCERTAIN_SESSION_KEY = 'bb.auth.uncertain-session.v1';

/**
 * Which request the marker was written for.
 * - `login`, `verify`: may leave a **new** session in the cookie jar that no page owns.
 * - `logout`, `cleanup`: meant to end the session whose CSRF cookie was `xsrf`; it may still be live.
 */
export type UncertainKind = 'login' | 'verify' | 'logout' | 'cleanup';

/**
 * - `sent`: the request left this page and no answer was seen. If the page was unloaded, the
 *   request may still be processed and its cookies stored a little later.
 * - `failed`: an answer (or an error) was seen and the cleanup it called for did not succeed. The
 *   request cannot land later, so recovery has nothing to wait for.
 */
export type UncertainPhase = 'sent' | 'failed';

/** What the marker stores. All of it is non-secret: no token, no password, no code, no user. */
export interface UncertainRecord {
  /** Distinguishes this record from a later one, so a writer only ever resolves its own. */
  readonly id: string;
  /** When the request was sent (epoch ms). */
  readonly ts: number;
  readonly kind: UncertainKind;
  /**
   * The readable `XSRF-TOKEN` value when the request was sent (a value the page can read by
   * design; the refresh-recovery marker stores it the same way). `null`: no cookie. `undefined`:
   * unknown (a marker written by R1, which stored only `ts`).
   */
  readonly xsrf: string | null | undefined;
  readonly phase: UncertainPhase;
}

/** What recovery does with a record, given the CSRF cookie it finds. See {@link decideRecovery}. */
export type RecoveryDecision = 'resolve' | 'end';

const KINDS: readonly string[] = ['login', 'verify', 'logout', 'cleanup'];

/** A record that could not be read is treated as an unresolved one: fail closed, not open. */
const UNREADABLE: UncertainRecord = {
  id: 'unreadable',
  ts: 0,
  kind: 'cleanup',
  xsrf: undefined,
  phase: 'failed',
};

function newId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parse(raw: string): UncertainRecord {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) {
      return UNREADABLE;
    }
    const v = value as Record<string, unknown>;
    if (typeof v['ts'] !== 'number' || !Number.isFinite(v['ts'])) {
      return UNREADABLE;
    }
    if (
      typeof v['id'] !== 'string' ||
      typeof v['kind'] !== 'string' ||
      !KINDS.includes(v['kind'])
    ) {
      // The R1 format: `{ "ts": … }`. Its session may be live and its cookie is unknown.
      return { ...UNREADABLE, id: 'legacy', ts: v['ts'] };
    }
    return {
      id: v['id'],
      ts: v['ts'],
      kind: v['kind'] as UncertainKind,
      xsrf: typeof v['xsrf'] === 'string' || v['xsrf'] === null ? v['xsrf'] : undefined,
      phase: v['phase'] === 'sent' ? 'sent' : 'failed',
    };
  } catch {
    return UNREADABLE;
  }
}

/**
 * What to do with an unresolved record once the cookie jar has had its chance to settle.
 *
 * - A **creating** request (`login`, `verify`) is judged by the cookie *changing*: if the CSRF
 *   cookie is the one from before the request (or there is none), nothing landed and the record
 *   is resolved; if a different one is there, the request left a session nobody owns: `end` it.
 * - An **ending** request (`logout`, `cleanup`) targeted one cookie: if that cookie is still the
 *   jar's, the session is still live, so `end` it; if the cookie is gone it worked; if it is a
 *   *different* one, a newer writer's session is in the jar and is **never** touched: `resolve`.
 *   (A record from R1 does not know its cookie, so any cookie present is ended.)
 */
export function decideRecovery(record: UncertainRecord, cookie: string | null): RecoveryDecision {
  if (cookie === null) {
    return 'resolve';
  }
  if (record.kind === 'login' || record.kind === 'verify') {
    return record.xsrf === undefined || cookie !== record.xsrf ? 'end' : 'resolve';
  }
  return record.xsrf === undefined || cookie === record.xsrf ? 'end' : 'resolve';
}

/**
 * 8C.1 R2 (F01). A non-secret record, in `localStorage` so every tab and the next page see it, that
 * says "a request that can create or end a cookie-backed session was sent and its outcome is not
 * known". It is written **before** such a request leaves, under the cross-tab refresh lock, and
 * removed **only** after a definitive safe outcome (an accepted and owned session, a response that
 * set no cookie, or a session that was ended). While it is set, nothing adopts a session from the
 * cookie jar: `refresh()` refuses, `restore()` reconciles instead, and sign-in ends first.
 *
 * Because the writer holds the lock for the whole life of the request, a record that is still
 * there when someone else gets the lock was left by a page that went away (reload, close, crash)
 * or by a cleanup that failed.
 *
 * **Limits, stated plainly:**
 * - Where storage is blocked or full the record lives in memory, for this tab only; a reload loses
 *   it. Nothing in the page can detect that it was lost.
 * - Recovery cannot tell a request that is *still being answered* from one that will never be: it
 *   waits at most {@link RECOVERY_BUDGET_MS} after the request was sent. A response delayed past
 *   that, or a page killed so abruptly that the record was not written, is not caught.
 * - Without Web Locks another tab's live request looks like an interrupted one, so recovery there
 *   may end a session a sibling tab has just created.
 */
@Injectable({ providedIn: 'root' })
export class UncertainSessionMarker {
  /** Used only while storage fails. */
  private inMemory: UncertainRecord | null = null;

  /** Records that a request of `kind` is about to be sent. Returns the id to resolve it with. */
  begin(kind: UncertainKind, xsrf: string | null, now = Date.now()): string {
    const record: UncertainRecord = { id: newId(), ts: now, kind, xsrf, phase: 'sent' };
    this.write(record);
    return record.id;
  }

  /** The request was answered but what it called for could not be completed: nothing can land later. */
  fail(id: string): void {
    const record = this.read();
    if (record?.id === id) {
      this.write({ ...record, phase: 'failed' });
    }
  }

  /** Removes the record, but only if it is still `id`'s: a newer writer's record is never erased. */
  resolve(id: string): void {
    if (this.read()?.id === id) {
      this.remove();
    }
  }

  read(): UncertainRecord | null {
    if (this.inMemory) {
      return this.inMemory;
    }
    try {
      const raw = globalThis.localStorage?.getItem(UNCERTAIN_SESSION_KEY);
      return raw == null ? null : parse(raw);
    } catch {
      return null;
    }
  }

  isSet(): boolean {
    return this.read() !== null;
  }

  /**
   * For a record whose request may still be answered (`phase: 'sent'`): waits for the CSRF cookie to
   * differ from the one at the time of sending, but not past {@link RECOVERY_BUDGET_MS} after it was
   * sent, and stops early if the record is resolved or replaced. A record whose request was already
   * answered, or from R1 (no baseline), has nothing to wait for.
   */
  async awaitLanding(record: UncertainRecord, readXsrf: () => string | null): Promise<void> {
    if (record.phase !== 'sent' || record.xsrf === undefined) {
      return;
    }
    // A timestamp from the future (clock change) still waits at most one budget.
    const deadline = Math.min(record.ts, Date.now()) + RECOVERY_BUDGET_MS;
    while (Date.now() < deadline && readXsrf() === record.xsrf && this.read()?.id === record.id) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(RECOVERY_POLL_MS, deadline - Date.now())),
      );
    }
  }

  private write(record: UncertainRecord): void {
    try {
      globalThis.localStorage?.setItem(UNCERTAIN_SESSION_KEY, JSON.stringify(record));
      this.inMemory = null;
    } catch {
      this.inMemory = record;
    }
  }

  private remove(): void {
    this.inMemory = null;
    try {
      globalThis.localStorage?.removeItem(UNCERTAIN_SESSION_KEY);
    } catch {
      // Storage blocked: nothing stored to remove.
    }
  }
}
