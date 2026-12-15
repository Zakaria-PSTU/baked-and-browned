import { Injectable, computed, signal } from '@angular/core';
import type { User } from '../api/generated/models';

/** The signed-in user (contract `User`, generated from the OpenAPI document). */
export type SessionUser = User;

interface ActiveSession {
  readonly accessToken: string;
  /** Epoch milliseconds after which the access token should be treated as expired. */
  readonly expiresAt: number;
  readonly user: SessionUser;
  /** The server's session (refresh family). An identifier, never a credential (ADR-0038). */
  readonly sessionId: string | null;
  /** Which sign-in this session belongs to; see {@link AuthSession.generation}. */
  readonly generation: number;
}

/** Refresh this long before the server-side expiry, to absorb clock skew and request latency. */
const EXPIRY_MARGIN_MS = 30_000;

/**
 * In-memory session state. The access token lives only here: never in localStorage,
 * sessionStorage or a readable cookie, so injected script cannot read it after a reload.
 * The refresh token is an HttpOnly cookie the browser handles; this class never sees it.
 */
@Injectable({ providedIn: 'root' })
export class AuthSession {
  private readonly state = signal<ActiveSession | null>(null);
  /** Last generation handed out. Never reused, so an old number can never match a newer session. */
  private lastGeneration = 0;

  readonly user = computed(() => this.state()?.user ?? null);
  readonly isAuthenticated = computed(() => this.state() !== null);
  readonly isAdmin = computed(() => this.state()?.user.role === 'ADMIN');
  /** Memoized by value: dependants re-run only when the sign-in changes, not on a profile update or rotation. */
  private readonly generationValue = computed(() => this.state()?.generation ?? null);

  /**
   * Starts a new authentication lifecycle (a login, a verification, or the first adoption of a
   * cookie-backed session at app start) and gives it a fresh {@link generation}. `expiresIn` is in
   * seconds. Without a `sessionId` the session can never be refreshed.
   */
  start(
    accessToken: string,
    expiresIn: number,
    user: SessionUser,
    now = Date.now(),
    sessionId: string | null = null,
  ): void {
    this.state.set({
      accessToken,
      expiresAt: now + expiresIn * 1000 - EXPIRY_MARGIN_MS,
      user,
      sessionId,
      generation: ++this.lastGeneration,
    });
  }

  /**
   * Installs a refresh's new token **inside the lifecycle it was asked for**: the generation is kept.
   * Refuses (false, nothing changed) when that lifecycle is over, whether the session was cleared or
   * replaced, even by a later sign-in of the same account.
   */
  rotate(
    accessToken: string,
    expiresIn: number,
    user: SessionUser,
    generation: number,
    now = Date.now(),
  ): boolean {
    const current = this.state();
    if (current?.generation !== generation) {
      return false;
    }
    this.state.set({
      accessToken,
      expiresAt: now + expiresIn * 1000 - EXPIRY_MARGIN_MS,
      user,
      sessionId: current.sessionId,
      generation,
    });
    return true;
  }

  /**
   * Identifies the current sign-in, or null when nobody is signed in. Ordinary refresh rotation
   * keeps it; every {@link start} (so every login, and every logout followed by a login, even for
   * the same account) changes it. Work begun under one generation must not act on another.
   * It is local to this tab and holds no secret.
   */
  generation(): number | null {
    return this.generationValue();
  }

  /** The signed-in server session, or null. */
  sessionId(): string | null {
    return this.state()?.sessionId ?? null;
  }

  /** Replaces the user details (for example after `GET /auth/me`), keeping the token. */
  updateUser(user: SessionUser): void {
    this.state.update((session) => (session ? { ...session, user } : session));
  }

  clear(): void {
    this.state.set(null);
  }

  accessToken(): string | null {
    return this.state()?.accessToken ?? null;
  }

  /** True when there is a token but it is (about to be) expired, so it should be refreshed first. */
  needsRefresh(now = Date.now()): boolean {
    const session = this.state();
    return session !== null && now >= session.expiresAt;
  }
}
