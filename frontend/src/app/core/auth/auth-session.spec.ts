import { TestBed } from '@angular/core/testing';
import { AuthSession } from './auth-session';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };

describe('AuthSession', () => {
  let session: AuthSession;

  beforeEach(() => {
    session = TestBed.inject(AuthSession);
  });

  it('starts signed out', () => {
    expect(session.isAuthenticated()).toBe(false);
    expect(session.accessToken()).toBeNull();
    expect(session.needsRefresh()).toBe(false);
  });

  it('holds the token in memory and derives roles', () => {
    session.start('t1', 900, { ...user, role: 'ADMIN' });
    expect(session.accessToken()).toBe('t1');
    expect(session.isAdmin()).toBe(true);
    session.clear();
    expect(session.isAuthenticated()).toBe(false);
  });

  it('asks for a refresh 30 s before the server-side expiry', () => {
    session.start('t1', 900, user, 0);
    expect(session.needsRefresh(869_999)).toBe(false);
    expect(session.needsRefresh(870_000)).toBe(true);
  });

  describe('generation (8C.1 R2, F02): which sign-in a piece of work belongs to', () => {
    const other = { ...user, id: 'u2', fullName: 'Rahim' };

    it('is null while signed out and a number while signed in', () => {
      expect(session.generation()).toBeNull();
      session.start('t1', 900, user);
      expect(session.generation()).not.toBeNull();
      session.clear();
      expect(session.generation()).toBeNull();
    });

    it('every start is a new generation, even for the same account right after a clear', () => {
      session.start('t1', 900, user);
      const first = session.generation();
      session.clear();
      session.start('t2', 900, user);
      const second = session.generation();
      expect(second).not.toBe(first);
      session.start('t3', 900, user); // replaced without a clear
      expect(session.generation()).not.toBe(second);
    });

    it('a generation is never reused after a clear', () => {
      session.start('t1', 900, user);
      const seen = new Set([session.generation()]);
      for (let i = 0; i < 5; i++) {
        session.clear();
        session.start(`t${i + 2}`, 900, user);
        expect(seen.has(session.generation())).toBe(false);
        seen.add(session.generation());
      }
    });

    it('rotate() installs the new token inside the lifecycle and keeps its generation', () => {
      session.start('t1', 900, user, 0);
      const generation = session.generation() as number;
      expect(session.rotate('t2', 900, user, generation, 1000)).toBe(true);
      expect(session.accessToken()).toBe('t2');
      expect(session.generation()).toBe(generation);
      expect(session.needsRefresh(1000 + 869_999)).toBe(false);
      expect(session.needsRefresh(1000 + 870_000)).toBe(true);
    });

    it('rotate() refuses once the session was cleared, and installs nothing', () => {
      session.start('t1', 900, user);
      const generation = session.generation() as number;
      session.clear();
      expect(session.rotate('t2', 900, user, generation)).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('rotate() refuses once another sign-in replaced the session, even the same account', () => {
      session.start('t1', 900, user);
      const generation = session.generation() as number;
      session.start('t-new', 900, user);
      expect(session.rotate('t2', 900, user, generation)).toBe(false);
      expect(session.accessToken()).toBe('t-new');

      session.start('t-other', 900, other);
      expect(session.rotate('t3', 900, user, generation)).toBe(false);
      expect(session.user()?.id).toBe('u2');
    });

    it('updateUser() keeps the generation', () => {
      session.start('t1', 900, user);
      const generation = session.generation();
      session.updateUser({ ...user, fullName: 'Nusrat J.' });
      expect(session.generation()).toBe(generation);
    });
  });

  it('holds the server sessionId for the lifecycle, and rotation keeps it (ADR-0038)', () => {
    session.start('t1', 900, user, 0, 'sid-1');
    session.rotate('t2', 900, user, session.generation() as number);
    expect(session.sessionId()).toBe('sid-1');
    session.clear();
    expect(session.sessionId()).toBeNull();
  });

  it('never persists the token to web storage', () => {
    session.start('secret-token', 900, user);
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret-token');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('secret-token');
  });
});
