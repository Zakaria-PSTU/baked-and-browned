import { HttpXsrfTokenExtractor, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Observable, firstValueFrom } from 'rxjs';
import { AuthAttemptSupersededError } from './auth-attempt';
import {
  AUTH_LOCK_ACQUIRE_TIMEOUT,
  AUTH_QUEUE_TTL,
  AUTH_REQUEST_TIMEOUT,
  AuthLockTimeoutError,
  AuthQueueExpiredError,
  AuthRequestTimeoutError,
  OWNER_LOCK_ACQUIRE_TIMEOUT,
  STARTUP_RENDER_DEADLINE,
  withRequestDeadline,
} from './auth-deadlines';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { AuthSession } from './auth-session';
import { withCrossTabLock } from './cross-tab-lock';
import { CsrfBootstrap, LOGOUT_MESSAGES, LogoutReconciliation } from './logout-reconciliation';
import { inFlightKey } from './refresh-recovery';
import {
  OTHER_SID,
  SID,
  installLocks,
  provideHttpClientRefreshTransport,
} from './refresh-transport.testing';
import { LOGOUT_KEY_PREFIX, OWNER_LOCK, SessionOwnerStore } from './session-owner';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const body = (token: string, who: typeof user = user, sessionId: string = SID) => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user: who,
  sessionId,
  revokedSessionIds: [] as string[],
  sweepComplete: true,
});
const challenge = { mfaRequired: true, challengeToken: 'challenge-secret', expiresIn: 300 };
const accepted = { status: 202, statusText: 'Accepted' };
const noContent = { status: 204, statusText: 'No Content' };

const LOGIN = '/api/v1/auth/login';
const VERIFY = '/api/v1/auth/mfa/verify';
const REFRESH = '/api/v1/auth/refresh';
const LOGOUT = '/api/v1/auth/logout';
const CSRF = '/api/v1/auth/csrf';

/** What an operation has done so far, without waiting for it. */
function watch(source: Observable<unknown> | Promise<unknown>) {
  const seen: { done: boolean; value?: unknown; error?: unknown } = { done: false };
  const promise = source instanceof Observable ? firstValueFrom(source) : source;
  promise.then(
    (value) => Object.assign(seen, { done: true, value }),
    (error: unknown) => Object.assign(seen, { done: true, error }),
  );
  return seen;
}

describe('Bounded authentication lifecycle (CP3-R1c)', () => {
  let auth: AuthService;
  let session: AuthSession;
  let owners: SessionOwnerStore;
  let http: HttpTestingController;
  let csrfCookie: string | null;
  let locks: ReturnType<typeof installLocks>;

  function boot(): void {
    locks = installLocks();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => csrfCookie } },
      ],
    });
    auth = TestBed.inject(AuthService);
    session = TestBed.inject(AuthSession);
    owners = TestBed.inject(SessionOwnerStore);
    http = TestBed.inject(HttpTestingController);
  }

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    });
    csrfCookie = 'csrf-1';
    localStorage.clear();
    boot();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    locks.uninstall();
    http.verify({ ignoreCancelled: true });
  });

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const owned = (sessionId: string = SID) =>
    expect(owners.adopt(sessionId, user, owners.beginIntent()!)).toBe('adopted');
  const signedIn = (sessionId: string = SID) => {
    owned(sessionId);
    session.start('t1', 900, user, Date.now(), sessionId);
  };
  const pending = (sessionId: string = SID) =>
    localStorage.getItem(LOGOUT_KEY_PREFIX + sessionId) !== null;
  const login = () => auth.login('+8801712345678', 'a long password');
  const challenged = async () => {
    const outcome = watch(login());
    await pass(0);
    http.expectOne(LOGIN).flush(challenge, accepted);
    await pass(0);
    expect(outcome.done).toBe(true);
  };
  /** The clock moves on without any timer firing, as in a throttled background tab. */
  const clockJumps = (ms: number) => {
    const at = performance.now() + ms;
    vi.spyOn(performance, 'now').mockReturnValue(at);
  };

  it('keeps the approved values', () => {
    expect([
      STARTUP_RENDER_DEADLINE,
      AUTH_LOCK_ACQUIRE_TIMEOUT,
      AUTH_QUEUE_TTL,
      AUTH_REQUEST_TIMEOUT,
      OWNER_LOCK_ACQUIRE_TIMEOUT,
    ]).toEqual([3000, 10_000, 10_000, 15_000, 3000]);
  });

  describe('startup', () => {
    async function releasedAtTheDeadline() {
      const restored = watch(auth.restore());
      await pass(STARTUP_RENDER_DEADLINE - 1);
      expect(restored.done).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
      await pass(1);
      expect(restored.done).toBe(true);
      expect(session.isAuthenticated()).toBe(false);
    }

    it('a held authentication lock delays rendering no longer, and nothing is sent after', async () => {
      owned();
      const holder = locks.hold();
      await releasedAtTheDeadline();
      holder.release();
      await pass(0);
      http.expectNone(REFRESH);
    });

    it('a held ownership lock and a hung logout do not delay it either', async () => {
      owned();
      owners.recordLogoutIntent(OTHER_SID);
      locks.hold(OWNER_LOCK);
      const restored = watch(auth.restore());
      await pass(0);
      http.expectOne(LOGOUT); // never answered
      http.expectOne(REFRESH); // never answered
      await pass(STARTUP_RENDER_DEADLINE);
      expect(restored.done).toBe(true);
    });

    it('a refresh answered after the deadline does not sign the page in', async () => {
      owned();
      const restored = watch(auth.restore());
      await pass(0);
      const request = http.expectOne(REFRESH);
      await pass(STARTUP_RENDER_DEADLINE);
      expect(restored.done).toBe(true);
      // Not aborted: the browser may still store the rotated cookie.
      expect(request.cancelled).toBe(false);
      request.flush(body('late'));
      await pass(0);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()?.sessionId).toBe(SID);
    });

    it('a hung CSRF bootstrap delays it no longer, and no refresh follows', async () => {
      owned();
      csrfCookie = null;
      const restored = watch(auth.restore());
      await pass(0);
      const bootstrap = http.expectOne(CSRF);
      await pass(STARTUP_RENDER_DEADLINE);
      expect(restored.done).toBe(true);
      csrfCookie = 'csrf-2';
      bootstrap.flush(null, noContent);
      await pass(0);
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('unavailable storage releases it at once', async () => {
      const blocked = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
      const restored = watch(auth.restore());
      await pass(0);
      expect(restored.done).toBe(true);
    });

    it('announces a sign-out left unconfirmed, and withdraws it once confirmed', async () => {
      owners.recordLogoutIntent(SID);
      await auth.restore();
      expect(auth.logoutStatus()).toBe('earlier');
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
      expect(auth.logoutStatus()).toBeNull();
    });
  });

  describe('lock waiting and queue lifetime', () => {
    it('an expired waiter never runs, even when the lock is released later', async () => {
      const holder = locks.hold();
      const work = vi.fn(async () => 'ran');
      const outcome = watch(withCrossTabLock('bb-auth-refresh', work));
      await pass(AUTH_LOCK_ACQUIRE_TIMEOUT);
      expect(outcome.error).toBeInstanceOf(AuthLockTimeoutError);
      holder.release();
      await pass(0);
      expect(work).not.toHaveBeenCalled();
    });

    it('nor when its timer is late: the clock decides', async () => {
      const holder = locks.hold();
      const work = vi.fn(async () => 'ran');
      const outcome = watch(withCrossTabLock('bb-auth-refresh', work));
      clockJumps(AUTH_LOCK_ACQUIRE_TIMEOUT);
      holder.release();
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthLockTimeoutError);
      expect(work).not.toHaveBeenCalled();
    });

    it('a password that waited too long is never sent', async () => {
      const holder = locks.hold();
      const outcome = watch(login());
      await pass(AUTH_QUEUE_TTL - 1);
      expect(outcome.done).toBe(false);
      await pass(1);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
      holder.release();
      await pass(0);
      http.expectNone(LOGIN);
    });

    it('nor when the timers are late', async () => {
      const holder = locks.hold();
      const outcome = watch(login());
      clockJumps(AUTH_QUEUE_TTL);
      holder.release();
      await pass(0);
      expect(outcome.done).toBe(true);
      http.expectNone(LOGIN);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
    });

    it('nor when the time runs out after the lock is held', async () => {
      const begin = owners.beginIntent.bind(owners);
      const holder = locks.hold(OWNER_LOCK);
      // The page is suspended between recording the intention and sending.
      vi.spyOn(owners, 'beginIntent').mockImplementation(() => {
        const intent = begin();
        clockJumps(AUTH_QUEUE_TTL);
        return intent;
      });
      const outcome = watch(login());
      await pass(0);
      holder.release();
      await pass(0);
      http.expectNone(LOGIN);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
    });

    it('an MFA proof that waited too long is never sent', async () => {
      await challenged();
      const holder = locks.hold();
      const outcome = watch(auth.verifyMfa('123456'));
      await pass(AUTH_QUEUE_TTL);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      holder.release();
      await pass(0);
      http.expectNone(VERIFY);
    });

    it('a superseded operation is withdrawn at once and stays cancelled', async () => {
      const holder = locks.hold();
      const first = watch(login());
      const second = watch(login());
      await pass(0);
      expect(first.error).toBeInstanceOf(AuthAttemptSupersededError);
      holder.release();
      await pass(0);
      http.expectOne(LOGIN).flush(body('t'));
      await pass(0);
      expect(second.value).toEqual({ kind: 'signed-in' });
    });

    it('the lifetime runs from queue entry, not from the last stage', async () => {
      signedIn();
      csrfCookie = null;
      const holder = locks.hold();
      const outcome = watch(auth.refresh());
      await pass(6000);
      holder.release();
      await pass(0);
      const bootstrap = http.expectOne(CSRF);
      await pass(4000);
      csrfCookie = 'csrf-2';
      bootstrap.flush(null, noContent);
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
      http.expectNone(REFRESH);
      expect(session.accessToken()).toBe('t1');
    });

    it('a refresh that never left neither ends the session nor redirects', async () => {
      signedIn();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      locks.hold();
      const outcome = watch(TestBed.inject(HttpClient).get('/api/v1/orders'));
      await pass(0);
      // The token was attached, so this 401 asks for a refresh, which then cannot start.
      const request = http.expectOne('/api/v1/orders');
      expect(request.request.headers.get('Authorization')).toBe('Bearer t1');
      request.flush(null, { status: 401, statusText: 'Unauthorized' });
      await pass(AUTH_LOCK_ACQUIRE_TIMEOUT);
      expect((outcome.error as HttpErrorResponse).status).toBe(401);
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(true);
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('a late timer (V23)', () => {
    it('cannot let a startup refresh sign the page in after 3 seconds', async () => {
      owned();
      const restored = watch(auth.restore());
      await pass(0);
      const request = http.expectOne(REFRESH);
      clockJumps(STARTUP_RENDER_DEADLINE);
      request.flush(body('late'));
      await pass(0);
      expect(restored.done).toBe(true);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()?.sessionId).toBe(SID);
    });

    it('nor let one that had not been sent leave after the deadline', async () => {
      owned();
      const holder = locks.hold();
      const restored = watch(auth.restore());
      clockJumps(STARTUP_RENDER_DEADLINE);
      holder.release();
      await pass(0);
      http.expectNone(REFRESH);
      expect(restored.done).toBe(true);
    });

    it('cannot let a login sign in after 15 seconds, and ends the session it names', async () => {
      const outcome = watch(login());
      await pass(0);
      const request = http.expectOne(LOGIN);
      clockJumps(AUTH_REQUEST_TIMEOUT);
      request.flush(body('late'));
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()).toBeNull();
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-Session-Id')).toBe(SID);
      cleanup.flush(null, noContent);
      await pass(0);
    });

    it('cannot let a late challenge be kept', async () => {
      const outcome = watch(login());
      await pass(0);
      const request = http.expectOne(LOGIN);
      clockJumps(AUTH_REQUEST_TIMEOUT);
      request.flush(challenge, accepted);
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('cannot let an MFA verification sign in after 15 seconds', async () => {
      await challenged();
      const outcome = watch(auth.verifyMfa('123456'));
      await pass(0);
      const request = http.expectOne(VERIFY);
      clockJumps(AUTH_REQUEST_TIMEOUT);
      request.flush(body('late', { ...user, role: 'ADMIN' as never }));
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
    });

    it('cannot let a refresh rotate the local session after 15 seconds', async () => {
      signedIn();
      const outcome = watch(auth.refresh());
      await pass(0);
      const request = http.expectOne(REFRESH);
      clockJumps(AUTH_REQUEST_TIMEOUT);
      request.flush(body('late'));
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(session.accessToken()).toBe('t1');
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
    });

    it('still accepts a login just before the deadline', async () => {
      const outcome = watch(login());
      await pass(0);
      const request = http.expectOne(LOGIN);
      clockJumps(AUTH_REQUEST_TIMEOUT - 1);
      request.flush(body('t2'));
      await pass(0);
      expect(outcome.value).toEqual({ kind: 'signed-in' });
    });

    it('still accepts a refresh just before the deadline', async () => {
      signedIn();
      const outcome = watch(auth.refresh());
      await pass(0);
      const request = http.expectOne(REFRESH);
      clockJumps(AUTH_REQUEST_TIMEOUT - 1);
      request.flush(body('t2'));
      await pass(0);
      expect(outcome.value).toBe('t2');
    });

    it('still accepts a startup refresh just before the deadline', async () => {
      owned();
      const restored = watch(auth.restore());
      await pass(0);
      const request = http.expectOne(REFRESH);
      clockJumps(STARTUP_RENDER_DEADLINE - 1);
      request.flush(body('t2'));
      await pass(0);
      expect(restored.done).toBe(true);
      expect(session.accessToken()).toBe('t2');
    });
  });

  describe('ownership lock', () => {
    it('a sign-in waits for it only so long, and sends nothing', async () => {
      const holder = locks.hold(OWNER_LOCK);
      const outcome = watch(login());
      await pass(OWNER_LOCK_ACQUIRE_TIMEOUT - 1);
      expect(outcome.done).toBe(false);
      await pass(1);
      expect(outcome.error).toBeInstanceOf(AuthQueueExpiredError);
      holder.release();
      await pass(0);
      http.expectNone(LOGIN);
    });

    it('a session that cannot be recorded in time is not adopted, and is ended', async () => {
      const outcome = watch(login());
      await pass(0);
      const request = http.expectOne(LOGIN);
      const holder = locks.hold(OWNER_LOCK);
      request.flush(body('t'));
      await pass(OWNER_LOCK_ACQUIRE_TIMEOUT);
      expect(outcome.error).toBeInstanceOf(AuthLockTimeoutError);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()).toBeNull();
      expect(pending()).toBe(true);
      http.expectOne(LOGOUT).flush(null, noContent);
      holder.release();
      await pass(OWNER_LOCK_ACQUIRE_TIMEOUT);
      expect(owners.read()).toBeNull();
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a confirmation stands when the clean-up cannot run, and is not sent again', async () => {
      signedIn();
      const holder = locks.hold(OWNER_LOCK);
      const outcome = watch(auth.logout());
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(OWNER_LOCK_ACQUIRE_TIMEOUT);
      expect(outcome.value).toBe('confirmed');
      expect(auth.logoutStatus()).toBe('confirmed');
      expect(pending()).toBe(true); // still blocks the session
      expect(owners.isLogoutConfirmed(SID)).toBe(true);
      expect(owners.unconfirmedLogouts()).toEqual([]);
      expect(owners.read()).toBeNull();

      holder.release();
      await pass(0);
      await TestBed.inject(LogoutReconciliation).reconcile();
      http.expectNone(LOGOUT);
      expect(pending()).toBe(false);
      expect(owners.read()).toBeNull();
    });
  });

  describe('request timeouts', () => {
    it('cancels a login, which can then not sign anyone in', async () => {
      const outcome = watch(login());
      await pass(0);
      const request = http.expectOne(LOGIN);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(request.cancelled).toBe(true);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()).toBeNull();
      expect(locks.held()).toBe(false);
      await pass(60_000);
      http.expectNone(LOGIN); // the password is not sent again
    });

    it('cancels an MFA verification, drops the challenge and sends the proof once', async () => {
      await challenged();
      const outcome = watch(auth.verifyMfa('123456'));
      await pass(0);
      const request = http.expectOne(VERIFY);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(request.cancelled).toBe(true);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      await pass(60_000);
      http.expectNone(VERIFY);
    });

    it('cancels a refresh, keeps the rotation marker and retries nothing', async () => {
      signedIn();
      const outcome = watch(auth.refresh());
      await pass(0);
      const request = http.expectOne(REFRESH);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(request.cancelled).toBe(true);
      expect(session.accessToken()).toBe('t1');
      expect(owners.read()?.sessionId).toBe(SID);
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
      expect(locks.held()).toBe(false);
      await pass(60_000);
      http.expectNone(REFRESH);
    });

    it('ignores whatever a timed-out transport produces afterwards', async () => {
      let finish!: (value: string) => void;
      let signal!: AbortSignal;
      const outcome = watch(
        withRequestDeadline((s) => {
          signal = s;
          return new Promise<string>((resolve) => (finish = resolve));
        }),
      );
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(signal.aborted).toBe(true);
      finish('late');
      await pass(0);
      expect(outcome.error).toBeInstanceOf(AuthRequestTimeoutError);
      expect(outcome.value).toBeUndefined();
    });

    it('leaves a logout intention in place, which a later trigger sends again', async () => {
      signedIn();
      const outcome = watch(auth.logout());
      const request = http.expectOne(LOGOUT);
      expect(auth.logoutStatus()).toBe('pending');
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(request.cancelled).toBe(true);
      expect(outcome.value).toBe('unconfirmed');
      expect(auth.logoutStatus()).toBe('unconfirmed');
      expect(pending()).toBe(true);
      await pass(60_000);
      http.expectNone(LOGOUT); // no timer retries by itself

      void TestBed.inject(LogoutReconciliation).reconcile();
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
      expect(pending()).toBe(false);
      expect(auth.logoutStatus()).toBe('confirmed');
    });

    it('keeps honouring Retry-After', async () => {
      signedIn();
      auth.logout().subscribe();
      http.expectOne(LOGOUT).flush(null, {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'Retry-After': '120' },
      });
      await pass(0);
      await pass(119_000);
      void TestBed.inject(LogoutReconciliation).reconcile();
      http.expectNone(LOGOUT);
      await pass(1000);
      void TestBed.inject(LogoutReconciliation).reconcile();
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
    });

    it('releases a hung CSRF bootstrap, and an old one cannot disturb a newer one', async () => {
      csrfCookie = null;
      const csrf = TestBed.inject(CsrfBootstrap);
      const first = watch(csrf.run());
      const old = http.expectOne(CSRF);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(first.done).toBe(true);
      expect(first.error).toBeDefined();
      expect(old.cancelled).toBe(true);

      const second = watch(csrf.run());
      const newer = http.expectOne(CSRF);
      const joined = watch(csrf.run());
      http.expectNone(CSRF); // still one flight
      csrfCookie = 'csrf-2';
      newer.flush(null, noContent);
      await pass(0);
      expect(second.done && joined.done).toBe(true);
      expect(second.error).toBeUndefined();
    });

    it('a hung CSRF bootstrap does not hold a targeted logout for ever', async () => {
      signedIn();
      csrfCookie = null;
      const outcome = watch(auth.logout());
      await pass(0);
      http.expectOne(CSRF);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(outcome.value).toBe('unconfirmed');
      expect(pending()).toBe(true);
      http.expectNone(LOGOUT);
    });
  });

  describe('sign-out notices', () => {
    it('never speak of the whole device or browser session set', () => {
      for (const message of Object.values(LOGOUT_MESSAGES)) {
        expect(message).not.toMatch(/device|all sessions|everywhere/i);
      }
      expect(LOGOUT_MESSAGES.pending).toContain('this session');
      expect(LOGOUT_MESSAGES.unconfirmed).toContain('this session');
    });

    it('a logout with nothing to send does not inherit an earlier confirmation', async () => {
      signedIn();
      auth.logout().subscribe();
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
      expect(auth.logoutStatus()).toBe('confirmed');
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
      const again = watch(auth.logout());
      await pass(0);
      expect(again.value).toBe('unprotected');
      expect(auth.logoutStatus()).toBe('unprotected');
    });

    it('is updated when this logout is confirmed, whatever an older one still awaits', async () => {
      signedIn();
      auth.logout().subscribe();
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await pass(0);
      signedIn(OTHER_SID);
      auth.logout().subscribe();
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await pass(0);
      expect(auth.logoutStatus()).toBe('unconfirmed');
      void TestBed.inject(LogoutReconciliation).retry(OTHER_SID);
      http.expectOne(LOGOUT).flush(null, noContent);
      await pass(0);
      expect(auth.logoutStatus()).toBe('confirmed');
      expect(pending(SID)).toBe(true);
    });

    it('is updated when another tab gets the confirmation', async () => {
      signedIn();
      auth.logout().subscribe();
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await pass(0);
      expect(auth.logoutStatus()).toBe('unconfirmed');
      owners.confirmLogout(SID);
      window.dispatchEvent(
        new StorageEvent('storage', { key: LOGOUT_KEY_PREFIX + SID, newValue: null }),
      );
      expect(auth.logoutStatus()).toBe('confirmed');
    });

    it('keeps overlapping logouts apart', async () => {
      signedIn();
      const first = watch(auth.logout());
      const firstRequest = http.expectOne(LOGOUT);
      await pass(1000);
      signedIn(OTHER_SID);
      const second = watch(auth.logout());
      const secondRequest = http.expectOne(LOGOUT);
      secondRequest.flush(null, noContent);
      await pass(0);
      expect(second.value).toBe('confirmed');
      expect(pending(SID)).toBe(true);
      expect(pending(OTHER_SID)).toBe(false);
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(firstRequest.cancelled).toBe(true);
      expect(first.value).toBe('unconfirmed');
      // The older outcome does not replace what is said about the newer logout.
      expect(auth.logoutStatus()).toBe('confirmed');
    });

    it('a late logout outcome says nothing over a newer sign-in', async () => {
      signedIn();
      const out = watch(auth.logout());
      http.expectOne(LOGOUT);
      const back = watch(login());
      await pass(0);
      http.expectOne(LOGIN).flush(body('t2', user, OTHER_SID));
      await pass(AUTH_REQUEST_TIMEOUT);
      expect(back.value).toEqual({ kind: 'signed-in' });
      expect(out.value).toBe('unconfirmed');
      expect(auth.logoutStatus()).toBeNull();
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
    });
  });
});
