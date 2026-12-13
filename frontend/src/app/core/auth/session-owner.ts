import { Injectable } from '@angular/core';
import type { User } from '../api/generated/models';

/**
 * ADR-0038 (CP3-R1b.3a): which server session this browser owns. Three kinds of key, none of them a
 * credential: no token, password or code is ever written here.
 *
 * - `bb.auth.epoch`: a decimal counter, moved on by every change of owner.
 * - `bb.auth.owner`: the one session that may be restored, stamped with the epoch that wrote it.
 * - `bb.auth.logout.<sessionId>`: the intention to log that session out. Its **presence** blocks
 *   restore and refresh, whatever it holds; only a server confirmation removes it.
 *
 * Reconciling unconfirmed intentions (retries, cross-tab reaction, what the person is told) is
 * CP3-R1b.3b: here an unconfirmed intention only blocks.
 */
export const EPOCH_KEY = 'bb.auth.epoch';
export const OWNER_KEY = 'bb.auth.owner';
export const LOGOUT_KEY_PREFIX = 'bb.auth.logout.';
const PROBE_KEY = 'bb.auth.storage-probe';

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The server's canonical form: 36 characters, lowercase, hyphenated. */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

export interface SessionOwner {
  readonly sessionId: string;
  readonly userId: string;
  readonly role: User['role'];
  readonly epoch: number;
}

const OWNER_FIELDS = 'epoch,role,sessionId,userId';

function parseOwner(raw: string): SessionOwner | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    // Exactly these fields: an obsolete or foreign format is not half-trusted.
    if (Object.keys(value).sort().join() !== OWNER_FIELDS) {
      return null;
    }
    const v = value as Record<string, unknown>;
    return isSessionId(v['sessionId']) &&
      typeof v['userId'] === 'string' &&
      v['userId'].length > 0 &&
      (v['role'] === 'CUSTOMER' || v['role'] === 'ADMIN') &&
      Number.isSafeInteger(v['epoch'])
      ? (value as SessionOwner)
      : null;
  } catch {
    return null;
  }
}

@Injectable({ providedIn: 'root' })
export class SessionOwnerStore {
  /** Intentions of this tab, so a failed write still blocks here (a reload loses them). */
  private readonly unpersisted = new Set<string>();

  /** True when storage can be read, written and read back. Authentication is refused without it. */
  isAvailable(): boolean {
    // A throwaway key: rewriting a real one could undo another tab's write.
    try {
      globalThis.localStorage.setItem(PROBE_KEY, '1');
      const readBack = globalThis.localStorage.getItem(PROBE_KEY);
      globalThis.localStorage.removeItem(PROBE_KEY);
      return readBack === '1';
    } catch {
      return false;
    }
  }

  /** The current epoch; 0 when none (or nothing readable) is stored. */
  epoch(): number {
    const stored = Number(this.get(EPOCH_KEY));
    return Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
  }

  /**
   * The session that may be restored, or null: nothing stored, a malformed record, one from an
   * earlier epoch, or one with a logout intention.
   */
  read(): SessionOwner | null {
    const raw = this.get(OWNER_KEY);
    const owner = raw === null ? null : parseOwner(raw);
    return owner && owner.epoch === this.epoch() && !this.hasLogoutIntent(owner.sessionId)
      ? owner
      : null;
  }

  /** Makes a newly authenticated session the owner. False when it could not be recorded. */
  adopt(sessionId: string, user: User): boolean {
    if (!isSessionId(sessionId) || this.hasLogoutIntent(sessionId)) {
      return false;
    }
    try {
      const epoch = this.epoch() + 1;
      globalThis.localStorage.setItem(EPOCH_KEY, String(epoch));
      const owner: SessionOwner = { sessionId, userId: user.id, role: user.role, epoch };
      globalThis.localStorage.setItem(OWNER_KEY, JSON.stringify(owner));
      return true;
    } catch {
      return false;
    }
  }

  /** Removes the owner record, only if it names `sessionId`: another session's is never touched. */
  release(sessionId: string): void {
    if (!this.names(sessionId)) {
      return;
    }
    try {
      globalThis.localStorage.removeItem(OWNER_KEY);
      globalThis.localStorage.setItem(EPOCH_KEY, String(this.epoch() + 1));
    } catch {
      // Blocked or full storage: a logout intention (or the server) still keeps it unusable.
    }
  }

  hasLogoutIntent(sessionId: string): boolean {
    return this.unpersisted.has(sessionId) || this.get(LOGOUT_KEY_PREFIX + sessionId) !== null;
  }

  /** Records that `sessionId` is to be logged out. False when it is held in this tab only. */
  recordLogoutIntent(sessionId: string): boolean {
    try {
      globalThis.localStorage.setItem(
        LOGOUT_KEY_PREFIX + sessionId,
        JSON.stringify({ sessionId, requestedAt: Date.now() }),
      );
      return true;
    } catch {
      this.unpersisted.add(sessionId);
      return false;
    }
  }

  /**
   * The server confirmed that `sessionId` is revoked. The owner record naming it goes **first**, and
   * the intention only once it is gone, so removing the intention can never make it restorable.
   */
  confirmLogout(sessionId: string): void {
    this.release(sessionId);
    if (this.names(sessionId)) {
      return;
    }
    this.unpersisted.delete(sessionId);
    try {
      globalThis.localStorage.removeItem(LOGOUT_KEY_PREFIX + sessionId);
    } catch {
      // Stays recorded: blocking a revoked session is harmless.
    }
  }

  /** Whether the stored owner record, valid or not, is `sessionId`'s. */
  private names(sessionId: string): boolean {
    const raw = this.get(OWNER_KEY);
    return raw !== null && parseOwner(raw)?.sessionId === sessionId;
  }

  private get(key: string): string | null {
    try {
      return globalThis.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
}
