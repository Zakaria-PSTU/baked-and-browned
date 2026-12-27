import { Injectable } from '@angular/core';
import type { User } from '../api/generated/models';
import { OWNER_LOCK_ACQUIRE_TIMEOUT } from './auth-deadlines';
import { webLocksAvailable, withCrossTabLock } from './cross-tab-lock';

/**
 * ADR-0038: which server session this browser owns, shared by every tab. None of these keys holds a
 * credential: no token, password or code is ever written here.
 *
 * - `bb.auth.epoch`: `{ intent, owner }`, two random ids. `intent` names the latest explicit user
 *   intention (sign-in, verification, logout): an older operation may not apply its result.
 *   `owner` names the write the owner record must come from (`null`: no owner). They move
 *   separately, so starting a sign-in supersedes older work without ending a legitimate session.
 * - `bb.auth.owner`: the one session that may be restored, stamped with the `owner` id above and
 *   with the logout generation its sign-in started under.
 * - `bb.auth.logout-generation`: `{ id, keep }`. Every explicit logout writes a new random `id`
 *   (absent: no logout yet), and **nothing else writes this key**. An owner record from another
 *   generation is not accepted, whatever a sign-in writes later. `keep` names the one session that
 *   was already the accepted owner and was not the one being logged out (a logout from a tab that
 *   had not yet heard of a newer sign-in), or null.
 * - `bb.auth.logout.<sessionId>`: the intention to log that session out. Its **presence** blocks
 *   restore and refresh, whatever it holds; only a server confirmation removes it. No expiry.
 *   `confirmed: true` in it records a confirmation whose clean-up is still owed, so it is not sent
 *   again.
 * - `bb.auth.logout-seen.<sessionId>`: the person dismissed the notice that this sign-out is
 *   unconfirmed. It only quiets that notice; the intention above is unaffected.
 *
 * A read that fails is never taken to mean "nothing there": every such case fails closed.
 *
 * Writes to two keys are **not atomic**. Adopting and releasing an owner, and recording a sign-in's
 * intention, therefore run {@link SessionOwnerStore.exclusively}. A logout waits for no lock: its
 * generation is what makes a sign-in that overlaps it unacceptable.
 */
export const EPOCH_KEY = 'bb.auth.epoch';
export const OWNER_KEY = 'bb.auth.owner';
export const GENERATION_KEY = 'bb.auth.logout-generation';
/** Web Lock for short, storage-only ownership changes. Never held across a request. */
export const OWNER_LOCK = 'bb-auth-owner';
export const LOGOUT_KEY_PREFIX = 'bb.auth.logout.';
export const PROBE_KEY_PREFIX = 'bb.auth.storage-probe.';
export const NOTICE_SEEN_KEY_PREFIX = 'bb.auth.logout-seen.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The server's canonical form: 36 characters, lowercase, hyphenated. */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export interface SessionOwner {
  readonly sessionId: string;
  readonly userId: string;
  readonly role: User['role'];
  /** The id of the write that recorded this owner. */
  readonly epoch: string;
  /** The logout generation its sign-in started under (null: before any logout). */
  readonly generation: string | null;
}

/** Whether an operation's intention is still the latest one. */
export type IntentState = 'current' | 'superseded' | 'unreadable';

/** `superseded`: a newer intention exists. `failed`: it could not be reliably recorded. */
export type AdoptResult = 'adopted' | 'superseded' | 'failed';

interface Marker {
  readonly intent: string;
  readonly owner: string | null;
}

interface Barrier {
  readonly id: string;
  readonly keep: string | null;
}

/** A read that found a record, none or a malformed one, or that failed. */
type Read<T> =
  | { readonly status: 'ok'; readonly value: T }
  | { readonly status: 'absent' }
  | { readonly status: 'malformed' }
  | { readonly status: 'failed' };

type Raw =
  | { readonly status: 'ok'; readonly value: string }
  | { readonly status: 'absent' | 'failed'; readonly value?: undefined };

const OWNER_FIELDS = 'epoch,generation,role,sessionId,userId';
const MARKER_FIELDS = 'intent,owner';
const BARRIER_FIELDS = 'id,keep';

function record(raw: string, fields: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    // Exactly these fields: an obsolete or foreign format is not half-trusted.
    return Object.keys(value).sort().join() === fields ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseOwner(raw: string): SessionOwner | null {
  const v = record(raw, OWNER_FIELDS);
  return v &&
    isSessionId(v['sessionId']) &&
    typeof v['userId'] === 'string' &&
    v['userId'].length > 0 &&
    (v['role'] === 'CUSTOMER' || v['role'] === 'ADMIN') &&
    isSessionId(v['epoch']) &&
    (v['generation'] === null || isSessionId(v['generation']))
    ? (v as unknown as SessionOwner)
    : null;
}

function parseMarker(raw: string): Marker | null {
  const v = record(raw, MARKER_FIELDS);
  return v && isSessionId(v['intent']) && (v['owner'] === null || isSessionId(v['owner']))
    ? (v as unknown as Marker)
    : null;
}

function parseBarrier(raw: string): Barrier | null {
  const v = record(raw, BARRIER_FIELDS);
  return v && isSessionId(v['id']) && (v['keep'] === null || isSessionId(v['keep']))
    ? (v as unknown as Barrier)
    : null;
}

/** A collision-resistant id; null where the platform has none. */
function newId(): string | null {
  return globalThis.crypto?.randomUUID?.() ?? null;
}

@Injectable({ providedIn: 'root' })
export class SessionOwnerStore {
  /** Intentions of this tab, so a failed write still blocks here (a reload loses them). */
  private readonly unpersisted = new Set<string>();
  /** Confirmed by the server, clean-up still owed. */
  private readonly confirmed = new Set<string>();

  /** True when storage can be written and read back and random ids exist. */
  isAvailable(): boolean {
    const id = newId();
    if (id === null) {
      return false;
    }
    // A key of this probe alone, so it cannot disturb another tab's probe or a real record.
    const key = PROBE_KEY_PREFIX + id;
    try {
      globalThis.localStorage.setItem(key, id);
      const readBack = globalThis.localStorage.getItem(key);
      globalThis.localStorage.removeItem(key);
      return readBack === id;
    } catch {
      return false;
    }
  }

  /**
   * Runs `work`, which must only touch storage, while no other tab is changing ownership. Without Web
   * Locks nothing can sign in, so the cleanup that is still possible there runs directly.
   *
   * If the lock is not granted in time, `work` never runs and this rejects with
   * `AuthLockTimeoutError`: there is no unlocked fallback.
   */
  exclusively<T>(work: () => T): Promise<T> {
    return webLocksAvailable()
      ? withCrossTabLock(OWNER_LOCK, async () => work(), { timeout: OWNER_LOCK_ACQUIRE_TIMEOUT })
      : new Promise<T>((resolve) => resolve(work()));
  }

  /** The session that may be restored, or null (none, or it cannot be reliably established). */
  read(): SessionOwner | null {
    const owner = this.readOwner();
    const marker = this.readMarker();
    const barrier = this.readBarrier();
    if (
      owner.status !== 'ok' ||
      marker.status !== 'ok' ||
      owner.value.epoch !== marker.value.owner ||
      barrier.status === 'failed' ||
      barrier.status === 'malformed' ||
      this.hasLogoutIntent(owner.value.sessionId)
    ) {
      return null;
    }
    const current =
      barrier.status === 'absent'
        ? owner.value.generation === null
        : owner.value.generation === barrier.value.id ||
          owner.value.sessionId === barrier.value.keep;
    return current ? owner.value : null;
  }

  /** True when every ownership record can be read and, where present, is well formed. */
  isIntact(): boolean {
    return [this.readOwner(), this.readMarker(), this.readBarrier()].every(
      (read) => read.status === 'ok' || read.status === 'absent',
    );
  }

  /** The current logout generation: null before any logout, undefined when it cannot be told. */
  logoutGeneration(): string | null | undefined {
    const barrier = this.readBarrier();
    if (barrier.status === 'ok') {
      return barrier.value.id;
    }
    return barrier.status === 'absent' ? null : undefined;
  }

  /**
   * For an explicit logout only: ends the current generation, keeping `keep` acceptable. False when
   * it could not be recorded, so a sign-in overlapping this logout would not learn of it.
   */
  advanceLogoutGeneration(keep: string | null): boolean {
    const id = newId();
    if (id === null) {
      return false;
    }
    const raw = JSON.stringify({ id, keep });
    try {
      globalThis.localStorage.setItem(GENERATION_KEY, raw);
    } catch {
      return false;
    }
    return this.get(GENERATION_KEY).value === raw;
  }

  /**
   * The session of an owner record that a logout has made unacceptable, if one is stored. Read right
   * after {@link advanceLogoutGeneration}: a sign-in that wrote its record before the new generation
   * is seen here, and one that writes it afterwards sees the new generation itself.
   */
  supersededOwner(): string | null {
    const owner = this.readOwner();
    const barrier = this.readBarrier();
    return owner.status === 'ok' &&
      barrier.status === 'ok' &&
      owner.value.generation !== barrier.value.id &&
      owner.value.sessionId !== barrier.value.keep
      ? owner.value.sessionId
      : null;
  }

  /** False when the owner records cannot be read, so "no owner" proves nothing. */
  isReadable(): boolean {
    return (
      this.readOwner().status !== 'failed' &&
      this.readMarker().status !== 'failed' &&
      this.readBarrier().status !== 'failed'
    );
  }

  /** The latest intention's id; null when none is recorded; undefined when it cannot be told. */
  intent(): string | null | undefined {
    const marker = this.readMarker();
    if (marker.status === 'ok') {
      return marker.value.intent;
    }
    return marker.status === 'absent' ? null : undefined;
  }

  intentState(intent: string | null): IntentState {
    const latest = this.intent();
    if (latest === undefined) {
      return 'unreadable';
    }
    return latest === intent ? 'current' : 'superseded';
  }

  /**
   * Records a new explicit user intention, superseding older operations in every tab. The current
   * owner stays valid. Null when it cannot be recorded.
   */
  beginIntent(): string | null {
    const intent = newId();
    const marker = this.readMarker();
    if (intent === null || marker.status === 'failed') {
      return null;
    }
    // A malformed marker is replaced: with no owner id, so nothing stored is accepted.
    const owner = marker.status === 'ok' ? marker.value.owner : null;
    return this.writeMarker({ intent, owner }) ? intent : null;
  }

  /**
   * Makes a newly authenticated session the owner, only while `intent` is still the latest one and
   * no logout has happened since `generation`, the one captured when its sign-in started. The record
   * is read back, and a write that is not accepted is withdrawn. Call it {@link exclusively}.
   */
  adopt(
    sessionId: string,
    user: User,
    intent: string,
    generation: string | null | undefined = this.logoutGeneration(),
  ): AdoptResult {
    if (!isSessionId(sessionId) || generation === undefined || this.hasLogoutIntent(sessionId)) {
      return 'failed';
    }
    const before = this.stillLatest(intent, generation);
    if (before !== 'current') {
      return before === 'superseded' ? 'superseded' : 'failed';
    }
    const owner: SessionOwner = {
      sessionId,
      userId: user.id,
      role: user.role,
      epoch: intent,
      generation,
    };
    const raw = JSON.stringify(owner);
    try {
      globalThis.localStorage.setItem(OWNER_KEY, raw);
      // Asked again after the write: another tab may have recorded an intention or logged out.
      let after = this.stillLatest(intent, generation);
      if (after === 'current') {
        const written =
          this.writeMarker({ intent, owner: intent }) && this.get(OWNER_KEY).value === raw;
        // And once more: a logout takes no lock, and the marker write may have covered its own.
        after = written ? this.stillLatest(intent, generation) : 'unreadable';
      }
      if (after === 'current') {
        return 'adopted';
      }
      this.withdraw(raw);
      return after === 'superseded' ? 'superseded' : 'failed';
    } catch {
      // Falls through: nothing half-written is left in place.
    }
    this.withdraw(raw);
    return 'failed';
  }

  /**
   * Invalidates the owner record if it names `sessionId`: another session's is never touched. It
   * records no new intention, so a cleanup supersedes nobody's sign-in. True when, on reading back,
   * no accepted owner record can name that session. Call it {@link exclusively}.
   */
  release(sessionId: string): boolean {
    const before = this.readOwner();
    if (before.status === 'failed') {
      return false;
    }
    if (before.status !== 'ok' || before.value.sessionId !== sessionId) {
      return true;
    }
    // Either write is enough. The marker keeps its intention and stops naming any owner record.
    const current = this.readMarker();
    const intent = current.status === 'ok' ? current.value.intent : newId();
    if (intent !== null) {
      this.writeMarker({ intent, owner: null });
    }
    try {
      globalThis.localStorage.removeItem(OWNER_KEY);
    } catch {
      // Judged by the read-back below.
    }
    const after = this.readOwner();
    if (after.status === 'absent') {
      return true;
    }
    const marker = this.readMarker();
    return (
      after.status === 'ok' && marker.status === 'ok' && after.value.epoch !== marker.value.owner
    );
  }

  /** True unless it is certain that `sessionId` has no logout intention. */
  hasLogoutIntent(sessionId: string): boolean {
    return (
      this.unpersisted.has(sessionId) || this.get(LOGOUT_KEY_PREFIX + sessionId).status !== 'absent'
    );
  }

  /** Records that `sessionId` is to be logged out. False when it is held in this tab only. */
  recordLogoutIntent(sessionId: string): boolean {
    const key = LOGOUT_KEY_PREFIX + sessionId;
    // Already there: presence is all that counts, and a rewrite would wake every other tab again.
    if (this.get(key).status === 'ok') {
      return true;
    }
    try {
      globalThis.localStorage.setItem(key, JSON.stringify({ sessionId, requestedAt: Date.now() }));
      if (this.get(key).status === 'ok') {
        return true;
      }
    } catch {
      // Held in memory below.
    }
    this.unpersisted.add(sessionId);
    return false;
  }

  /** Every session still to be logged out that this tab can learn of. */
  pendingLogouts(): string[] {
    const ids = new Set(this.unpersisted);
    try {
      const storage = globalThis.localStorage;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(LOGOUT_KEY_PREFIX)) {
          const id = key.slice(LOGOUT_KEY_PREFIX.length);
          if (isSessionId(id)) {
            ids.add(id);
          }
        }
      }
    } catch {
      // Unreadable: nothing is concluded, and the intentions stay.
    }
    return [...ids];
  }

  /** Pending intentions the server has not confirmed. */
  unconfirmedLogouts(): string[] {
    return this.pendingLogouts().filter((id) => !this.isLogoutConfirmed(id));
  }

  /**
   * Keeps the fact of a confirmation when its clean-up could not run. The intention stays, so the
   * session stays blocked. Writes one key only, so it needs no lock.
   */
  markLogoutConfirmed(sessionId: string): void {
    this.confirmed.add(sessionId);
    const key = LOGOUT_KEY_PREFIX + sessionId;
    try {
      if (this.get(key).status === 'ok') {
        globalThis.localStorage.setItem(key, JSON.stringify({ sessionId, confirmed: true }));
      }
    } catch {
      // Held in memory above.
    }
  }

  isLogoutConfirmed(sessionId: string): boolean {
    if (this.confirmed.has(sessionId)) {
      return true;
    }
    const raw = this.get(LOGOUT_KEY_PREFIX + sessionId);
    if (raw.status !== 'ok') {
      return false;
    }
    try {
      const stored = JSON.parse(raw.value) as { sessionId?: unknown; confirmed?: unknown } | null;
      // Only a record that says so about this very session.
      return stored?.confirmed === true && stored.sessionId === sessionId;
    } catch {
      return false;
    }
  }

  /** Quiets the notice about this unconfirmed sign-out. Unsaved, the notice simply returns. */
  markLogoutNoticeSeen(sessionId: string): void {
    try {
      globalThis.localStorage.setItem(NOTICE_SEEN_KEY_PREFIX + sessionId, '1');
    } catch {
      // Shown again on the next load.
    }
  }

  isLogoutNoticeSeen(sessionId: string): boolean {
    return this.get(NOTICE_SEEN_KEY_PREFIX + sessionId).status === 'ok';
  }

  /**
   * The server confirmed that `sessionId` is revoked. The intention is removed only once no owner
   * record names that session, so removing it can never make the session restorable. Call it
   * {@link exclusively}.
   *
   * True when the clean-up is complete. Otherwise the confirmation is kept
   * ({@link markLogoutConfirmed}) and the intention stays, to be cleaned up later.
   */
  confirmLogout(sessionId: string): boolean {
    this.release(sessionId);
    const owner = this.readOwner();
    const named =
      owner.status === 'failed' || (owner.status === 'ok' && owner.value.sessionId === sessionId);
    if (!named) {
      const key = LOGOUT_KEY_PREFIX + sessionId;
      try {
        globalThis.localStorage.removeItem(key);
      } catch {
        // Judged by the read-back below.
      }
      if (this.get(key).status === 'absent') {
        try {
          globalThis.localStorage.removeItem(NOTICE_SEEN_KEY_PREFIX + sessionId);
        } catch {
          // A leftover only quiets a notice for a session that no longer exists.
        }
        this.unpersisted.delete(sessionId);
        this.confirmed.delete(sessionId);
        return true;
      }
    }
    // Blocking a revoked session is harmless; forgetting that it was confirmed is not.
    this.markLogoutConfirmed(sessionId);
    return false;
  }

  private readOwner(): Read<SessionOwner> {
    return this.parsed(OWNER_KEY, parseOwner);
  }

  private readMarker(): Read<Marker> {
    return this.parsed(EPOCH_KEY, parseMarker);
  }

  private readBarrier(): Read<Barrier> {
    return this.parsed(GENERATION_KEY, parseBarrier);
  }

  /** Whether a sign-in's intention and logout generation both still stand. */
  private stillLatest(intent: string, generation: string | null): IntentState {
    const latest = this.logoutGeneration();
    if (latest === undefined) {
      return 'unreadable';
    }
    return latest === generation ? this.intentState(intent) : 'superseded';
  }

  private parsed<T>(key: string, parse: (raw: string) => T | null): Read<T> {
    const raw = this.get(key);
    if (raw.status !== 'ok') {
      return { status: raw.status };
    }
    const value = parse(raw.value);
    return value === null ? { status: 'malformed' } : { status: 'ok', value };
  }

  private writeMarker(marker: Marker): boolean {
    const raw = JSON.stringify(marker);
    try {
      globalThis.localStorage.setItem(EPOCH_KEY, raw);
    } catch {
      return false;
    }
    return this.get(EPOCH_KEY).value === raw;
  }

  /** Removes the owner record only while it is still exactly the one this write made. */
  private withdraw(raw: string): void {
    if (this.get(OWNER_KEY).value !== raw) {
      return;
    }
    try {
      globalThis.localStorage.removeItem(OWNER_KEY);
    } catch {
      // Not accepted unless the marker names it.
    }
  }

  private get(key: string): Raw {
    try {
      const value = globalThis.localStorage.getItem(key);
      return value === null ? { status: 'absent' } : { status: 'ok', value };
    } catch {
      return { status: 'failed' };
    }
  }
}
