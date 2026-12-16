import {
  HttpErrorResponse,
  HttpXsrfTokenExtractor,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthAttemptSupersededError, UnsupportedBrowserError } from './auth-attempt';
import { AuthLockTimeoutError, OWNER_LOCK_ACQUIRE_TIMEOUT } from './auth-deadlines';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { AuthSession } from './auth-session';
import {
  CsrfBootstrap,
  LOGOUT_LOCK_PREFIX,
  LOGOUT_MESSAGES,
  LogoutReconciliation,
  MAX_PER_PASS,
  isCsrfRejection,
} from './logout-reconciliation';
import { RefreshRecovery } from './refresh-recovery';
import {
  OTHER_SID,
  SID,
  THIRD_SID,
  installLocks,
  provideHttpClientRefreshTransport,
} from './refresh-transport.testing';
import {
  EPOCH_KEY,
  GENERATION_KEY,
  LOGOUT_KEY_PREFIX,
  OWNER_KEY,
  OWNER_LOCK,
  SessionOwnerStore,
} from './session-owner';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const other = { ...user, id: 'u2', fullName: 'Rahim' };
const admin = { ...user, id: 'a1', role: 'ADMIN' as const };
type Who = typeof user | typeof admin;
const body = (token: string, who: Who = user, sessionId: string = SID) => ({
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
const failed = (status: number) => ({ status, statusText: 'x' });
const tick = () => new Promise((resolve) => setTimeout(resolve));
const blocked = (): never => {
  throw new DOMException('blocked', 'SecurityError');
};

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const VERIFY = '/api/v1/auth/mfa/verify';
const REFRESH = '/api/v1/auth/refresh';
const LOGOUT = '/api/v1/auth/logout';

/**
 * CP3-R1b.3b. "Another tab" is modelled by writing the shared storage through the store, followed,
 * where the reaction matters, by the `storage` event a browser would deliver to this tab.
 */
describe('Durable logout and cross-tab ownership (CP3-R1b.3b)', () => {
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

  function reload(): void {
    TestBed.resetTestingModule();
    boot();
  }

  beforeEach(() => {
    csrfCookie = 'csrf-1';
    localStorage.clear();
    boot();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    locks.uninstall();
    http.verify();
  });

  /** The sign-in of this or another tab: a new intention, then the owner record. */
  const owned = (sessionId: string = SID, who: Who = user) =>
    expect(owners.adopt(sessionId, who, owners.beginIntent()!)).toBe('adopted');
  const signedIn = (token = 't1', sessionId: string = SID, who: Who = user) => {
    owned(sessionId, who);
    session.start(token, 900, who, Date.now(), sessionId);
  };
  const storedOwner = () => JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null');
  const pending = (sessionId: string = SID) =>
    localStorage.getItem(LOGOUT_KEY_PREFIX + sessionId) !== null;
  const delivered = (key: string | null, newValue: string | null = 'x') =>
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  const logoutOf = (sessionId: string): TestRequest => {
    const request = http.expectOne(LOGOUT);
    expect(request.request.headers.get('X-Session-Id')).toBe(sessionId);
    return request;
  };
  const answerAll = async (status: number): Promise<string[]> => {
    const requests = http.match(LOGOUT);
    requests.forEach((request) => request.flush(null, failed(status)));
    await tick();
    return requests.map((request) => request.request.headers.get('X-Session-Id')!);
  };
  const failReads = (prefix: string) => {
    const read = Storage.prototype.getItem;
    return vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      return key.startsWith(prefix) ? blocked() : read.call(this, key);
    });
  };
  const signIn = () => firstValueFrom(auth.login('+8801712345678', 'a long password'));

  describe('durable intention and dispatch', () => {
    it('is recorded and sent at once while another tab holds the authentication lock', async () => {
      signedIn();
      const holder = locks.hold();
      const done = firstValueFrom(auth.logout());

      // Synchronously, before anything was awaited.
      expect(pending()).toBe(true);
      expect(storedOwner()).toBeNull();
      expect(session.isAuthenticated()).toBe(false);
      const request = logoutOf(SID);
      expect(request.request.keepalive).toBe(true);
      expect(auth.logoutStatus()).toBe('pending'); // no confirmation is claimed yet

      request.flush(null, noContent);
      expect(await done).toBe('confirmed');
      expect(auth.logoutStatus()).toBe('confirmed');
      expect(pending()).toBe(false);
      holder.release();
    });

    it('is sent even when the caller stops listening', async () => {
      signedIn();
      auth.logout().subscribe().unsubscribe();
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(pending()).toBe(false);
    });

    it('never names or removes a newer session, whenever its answer arrives', async () => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      const request = logoutOf(SID);
      owned(OTHER_SID); // another tab signs in while the logout is out
      request.flush(null, noContent);
      expect(await done).toBe('confirmed');
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
      expect(pending(OTHER_SID)).toBe(false);
    });

    it('a logout from an older tab targets its own session, not the newer owner', async () => {
      signedIn();
      owned(OTHER_SID); // no storage event has reached this tab yet
      auth.logout().subscribe();
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
    });

    it.each([
      ['401 LOGOUT_UNCONFIRMED', 401],
      ['403', 403],
      ['429', 429],
      ['500', 500],
      ['network failure', 0],
    ])('%s is reported as unconfirmed, without identifiers', async (_label, status) => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      const request = logoutOf(SID);
      if (status === 0) {
        request.error(new ProgressEvent('error'));
      } else {
        request.flush(null, failed(status));
      }
      expect(await done).toBe('unconfirmed');
      expect(pending()).toBe(true);
      expect(LOGOUT_MESSAGES.unconfirmed).toBe(
        'You have been signed out of this session. Server sign-out could not yet be confirmed.',
      );
      expect(Object.values(LOGOUT_MESSAGES).join()).not.toContain(SID);
    });
  });

  describe('storage failure during logout', () => {
    it('unwritable intention: owner invalidation is still a durable barrier', async () => {
      signedIn();
      const write = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        return key.startsWith(LOGOUT_KEY_PREFIX) ? blocked() : write.call(this, key, value);
      });
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, failed(500));
      expect(await done).toBe('unconfirmed');
      expect(storedOwner()).toBeNull();
    });

    it('unremovable owner: the durable intention prevents restoration', async () => {
      signedIn();
      const write = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        return key === EPOCH_KEY ? blocked() : write.call(this, key, value);
      });
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, failed(500));
      expect(await done).toBe('unconfirmed');
      expect(storedOwner()).not.toBeNull();
      expect(owners.read()).toBeNull();
    });

    it('both fail: the warning is truthful and the retry state is kept in memory', async () => {
      signedIn();
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
      const done = firstValueFrom(auth.logout());
      expect(session.isAuthenticated()).toBe(false);
      logoutOf(SID).flush(null, failed(500)); // revocation is still attempted
      expect(await done).toBe('unprotected');
      expect(auth.logoutStatus()).toBe('unprotected');
      expect(LOGOUT_MESSAGES.unprotected).toContain('could not save the sign-out request');
      expect(owners.pendingLogouts()).toEqual([SID]);
      write.mockRestore();
    });

    it('both fail but the server confirms: it is reported as confirmed', async () => {
      signedIn();
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, noContent);
      expect(await done).toBe('confirmed');
      expect(owners.read()).toBeNull(); // the intention is kept: the record could not be removed
    });

    it('unreadable storage and nobody signed in: nothing is claimed', async () => {
      owned();
      failReads('bb.auth.');
      expect(await firstValueFrom(auth.logout())).toBe('unprotected');
    });
  });

  describe('an operation superseded from another tab', () => {
    it('a late login response is not adopted; its session is ended and remembered', async () => {
      const done = signIn();
      const request = http.expectOne(LOGIN);
      owned(OTHER_SID); // a newer intention elsewhere
      request.flush(body('late'));
      await expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
      expect(pending()).toBe(true); // durable before the request is answered
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(pending()).toBe(false);
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
    });

    it('a late response resolves no other logout intention, whatever it lists', async () => {
      owners.recordLogoutIntent(THIRD_SID);
      csrfCookie = null; // so the sign-in starts no retry of it
      const done = signIn();
      const request = http.expectOne(LOGIN);
      owners.beginIntent();
      csrfCookie = 'csrf-late';
      request.flush({ ...body('late'), revokedSessionIds: [THIRD_SID] });
      await expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(pending(THIRD_SID)).toBe(true);
      logoutOf(SID).flush(null, noContent);
      await tick();
    });

    it('a logout elsewhere also supersedes a sign-in in flight', async () => {
      const done = signIn();
      const request = http.expectOne(LOGIN);
      owners.beginIntent(); // what another tab's logout records first
      request.flush(body('late'));
      await expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(storedOwner()).toBeNull();
      logoutOf(SID).flush(null, failed(500));
      await tick();
      expect(pending()).toBe(true);
    });

    it('a late MFA response is not adopted', async () => {
      const first = signIn();
      http.expectOne(LOGIN).flush(challenge, accepted);
      await first;
      await tick();
      const verified = firstValueFrom(auth.verifyMfa('123456'));
      const request = http.expectOne(VERIFY);
      owned(OTHER_SID);
      request.flush(body('late', admin));
      await expect(verified).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
      logoutOf(SID).flush(null, noContent);
      await tick();
    });

    it('a queued sign-in that was superseded sends no credentials', async () => {
      const holder = locks.hold();
      const done = signIn();
      owners.beginIntent();
      holder.release();
      await expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      http.expectNone(LOGIN);
    });

    it('a failed replacement sign-in leaves the legitimate session and its refresh working', async () => {
      owned(OTHER_SID);
      const before = storedOwner();
      const done = signIn();
      http.expectOne(LOGIN).flush(null, failed(401));
      await expect(done).rejects.toMatchObject({ status: 401 });
      await tick();
      expect(storedOwner()).toEqual(before);
      expect(owners.read()?.sessionId).toBe(OTHER_SID);

      const restored = auth.restore();
      await tick();
      http.expectOne(REFRESH).flush(body('t2', user, OTHER_SID));
      await restored;
      expect(session.accessToken()).toBe('t2');
    });

    it('unreadable ownership state when the answer arrives: not adopted', async () => {
      const done = signIn();
      const request = http.expectOne(LOGIN);
      failReads(EPOCH_KEY);
      request.flush(body('t1'));
      await expect(done).rejects.toBeInstanceOf(UnsupportedBrowserError);
      expect(session.isAuthenticated()).toBe(false);
      logoutOf(SID).flush(null, noContent);
    });

    it('a platform without random ids can neither sign in nor restore', async () => {
      owned();
      vi.spyOn(crypto, 'randomUUID').mockReturnValue(undefined as never);
      await expect(signIn()).rejects.toBeInstanceOf(UnsupportedBrowserError);
      await auth.restore();
      http.expectNone(LOGIN);
      http.expectNone(REFRESH);
    });
  });

  describe('refresh ownership', () => {
    it.each([
      ['another tab signs in', () => owned(OTHER_SID)],
      ['another tab logs this session out', () => owners.recordLogoutIntent(SID)],
      ['another tab records a newer intention', () => owners.beginIntent()],
      ['the owner is released', () => owners.release(SID)],
      ['ownership becomes unreadable', () => failReads(OWNER_KEY)],
    ])('in flight while %s: nothing is applied', async (_label, happen) => {
      signedIn('t1');
      const done = firstValueFrom(auth.refresh());
      await tick();
      const request = http.expectOne(REFRESH);
      happen();
      request.flush(body('t2'));
      await expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).not.toBe('t2');
    });

    it('queued while the owner changes: nothing is sent and the old session leaves memory', async () => {
      signedIn('t1');
      const holder = locks.hold();
      const done = firstValueFrom(auth.refresh());
      const refused = expect(done).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      owned(OTHER_SID);
      holder.release();
      await refused;
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
    });

    it('an in-memory session does not bypass the shared owner, nor switch to it', async () => {
      signedIn('t1');
      owned(OTHER_SID, other);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a session no record names is not refreshed', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone(REFRESH);
    });

    it.each([
      ['another user', body('t2', other)],
      ['a raised role', body('t2', { ...user, role: 'ADMIN' } as unknown as Who)],
    ])('an answer with %s is never applied', async (_label, answer) => {
      signedIn('t1');
      const done = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(answer);
      await expect(done).rejects.toBeTruthy();
      expect(session.accessToken()).toBe('t1');
      expect(session.user()?.role).toBe('CUSTOMER');
    });

    it('a demotion is accepted, so finding F-2 still works', async () => {
      signedIn('a1', SID, admin);
      const done = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(body('a2', { ...admin, role: 'CUSTOMER' } as unknown as Who));
      expect(await done).toBe('a2');
      expect(session.isAdmin()).toBe(false);
    });
  });

  describe('cross-tab reaction', () => {
    it.each([
      ['a logout intention for this session', () => owners.recordLogoutIntent(SID)],
      ['another owner', () => owned(OTHER_SID)],
      ['the owner removed', () => owners.release(SID)],
      ['cleared storage', () => localStorage.clear()],
    ])('%s ends the in-memory session without waiting for a request', (_label, happen) => {
      signedIn();
      happen();
      delivered(null);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a newer intention alone, or another session logged out, ends nothing', async () => {
      signedIn();
      owners.beginIntent();
      delivered(EPOCH_KEY);
      owners.recordLogoutIntent(OTHER_SID);
      delivered(LOGOUT_KEY_PREFIX + OTHER_SID);
      expect(session.accessToken()).toBe('t1');
      expect(storedOwner().sessionId).toBe(SID);
      logoutOf(OTHER_SID).flush(null, noContent);
      await tick();
    });

    it('does not send what another tab is already sending', async () => {
      const sending = locks.hold(LOGOUT_LOCK_PREFIX + SID);
      owners.recordLogoutIntent(SID);
      delivered(LOGOUT_KEY_PREFIX + SID);
      window.dispatchEvent(new Event('online'));
      await tick();
      http.expectNone(LOGOUT);
      expect(pending()).toBe(true);
      sending.release();
    });
  });

  describe('reconciliation', () => {
    it('startup tries each pending session once, independently, and keeps what is unconfirmed', async () => {
      owners.recordLogoutIntent(SID);
      owners.recordLogoutIntent(OTHER_SID);
      await auth.restore();
      const requests = http.match(LOGOUT);
      expect(requests.map((r) => r.request.headers.get('X-Session-Id')).sort()).toEqual([
        SID,
        OTHER_SID,
      ]);
      requests[0].flush(null, noContent);
      requests[1].flush(null, failed(503));
      await tick();
      expect(owners.pendingLogouts()).toEqual([requests[1].request.headers.get('X-Session-Id')]);
    });

    it('startup asks for one CSRF cookie, shared by the retry and the refresh', async () => {
      owned();
      owners.recordLogoutIntent(OTHER_SID);
      csrfCookie = null;
      const restored = auth.restore();
      await tick();
      const bootstrap = http.expectOne('/api/v1/auth/csrf');
      csrfCookie = 'csrf-new';
      bootstrap.flush(null, noContent);
      await tick();
      logoutOf(OTHER_SID).flush(null, noContent);
      http.expectOne(REFRESH).flush(body('t1'));
      await restored;
      expect(session.accessToken()).toBe('t1');
    });

    it('a new sign-in drops the previous logout status', async () => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, noContent);
      await done;
      const login = signIn();
      expect(auth.logoutStatus()).toBeNull();
      http.expectOne(LOGIN).flush(body('t2', user, THIRD_SID));
      await login;
    });

    it('an old intention is never discarded for its age', async () => {
      localStorage.setItem(
        LOGOUT_KEY_PREFIX + SID,
        JSON.stringify({ sessionId: SID, requestedAt: 0 }),
      );
      await auth.restore();
      expect(await answerAll(503)).toEqual([SID]);
      expect(pending()).toBe(true);
    });

    it('repeated reconnects do not overlap or storm', async () => {
      owners.recordLogoutIntent(SID);
      const online = () => window.dispatchEvent(new Event('online'));
      online();
      online();
      online();
      const request = logoutOf(SID); // one, while it is out
      online();
      http.expectNone(LOGOUT);
      request.error(new ProgressEvent('error'));
      await tick();
      online(); // too soon after the attempt
      await tick();
      http.expectNone(LOGOUT);

      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
      online();
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(pending()).toBe(false);
    });

    it('one pass tries a bounded number and reaches the rest later', async () => {
      const ids = Array.from(
        { length: MAX_PER_PASS + 2 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      );
      ids.forEach((id) => owners.recordLogoutIntent(id));
      const reconciliation = TestBed.inject(LogoutReconciliation);
      void reconciliation.reconcile();
      const first = await answerAll(503);
      expect(first).toHaveLength(MAX_PER_PASS);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
      void reconciliation.reconcile();
      const second = await answerAll(503);
      expect(new Set([...first, ...second]).size).toBe(ids.length);
    });

    it('a 429 is respected: nothing more is sent before Retry-After, and it stays unresolved', async () => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'Retry-After': '30' },
      });
      expect(await done).toBe('unconfirmed');
      const now = Date.now();
      const reconciliation = TestBed.inject(LogoutReconciliation);
      await reconciliation.reconcile();
      http.expectNone(LOGOUT);
      expect(pending()).toBe(true);

      vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
      void reconciliation.reconcile();
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(pending()).toBe(false);
    });

    it('a sign-in with no CSRF cookie bootstraps none for old logouts', async () => {
      owners.recordLogoutIntent(OTHER_SID);
      csrfCookie = null;
      const done = signIn();
      http.expectNone('/api/v1/auth/csrf');
      http.expectOne(LOGIN).flush(body('t1'));
      await done;
      expect(pending(OTHER_SID)).toBe(true);
    });

    it('after a reload an unconfirmed logout still blocks restoration', async () => {
      signedIn();
      auth.logout().subscribe();
      logoutOf(SID).flush(null, failed(500));
      await tick();
      reload();
      await auth.restore();
      expect(await answerAll(503)).toEqual([SID]);
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    });
  });

  describe('CSRF rejection', () => {
    const problem = (code: unknown, status = 403) =>
      new HttpErrorResponse({ status, error: JSON.stringify({ status, code }) });

    it('is recognised only from the exact code of a 403 problem body', () => {
      expect(isCsrfRejection(problem('CSRF_REJECTED'))).toBe(true);
      expect(
        isCsrfRejection(new HttpErrorResponse({ status: 403, error: { code: 'CSRF_REJECTED' } })),
      ).toBe(true);
      for (const error of [
        problem('CSRF_REJECTED', 401),
        problem('NOT_CSRF_REJECTED'),
        problem('CSRF_REJECTED_X'),
        problem(['CSRF_REJECTED']),
        new HttpErrorResponse({ status: 403, error: 'CSRF_REJECTED' }),
        new HttpErrorResponse({ status: 403, error: '{"detail":"CSRF_REJECTED"}' }),
        new HttpErrorResponse({ status: 403, error: null }),
        new Error('CSRF_REJECTED'),
      ]) {
        expect(isCsrfRejection(error)).toBe(false);
      }
    });

    it.each(['{"code":"FORBIDDEN"}', '{"code":"FORBIDDEN","detail":"CSRF_REJECTED"}', 'x'])(
      'the 403 %s is not retried',
      async (text) => {
        signedIn();
        const done = firstValueFrom(auth.logout());
        logoutOf(SID).flush(text, failed(403));
        expect(await done).toBe('unconfirmed');
        http.expectNone(LOGOUT);
      },
    );

    it('the one retry can confirm, with the cookie read again', async () => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      const first = logoutOf(SID);
      csrfCookie = 'csrf-2';
      first.flush('{"code":"CSRF_REJECTED"}', failed(403));
      await tick();
      const second = logoutOf(SID);
      expect(second.request.headers.get('X-CSRF-Token')).toBe('csrf-2');
      second.flush(null, noContent);
      expect(await done).toBe('confirmed');
    });
  });

  /**
   * CP3-R1b.3b-R2, finding R1b3b-V09. Another tab is a second set of the real services, so it acts
   * through the public API at the exact point chosen: after adoption's last check, before its write.
   */
  describe('another tab acting during the last step of an adoption', () => {
    function otherTab() {
      const injector = createEnvironmentInjector(
        [
          AuthSession,
          SessionOwnerStore,
          CsrfBootstrap,
          LogoutReconciliation,
          RefreshRecovery,
          AuthService,
        ],
        TestBed.inject(EnvironmentInjector),
      );
      return { auth: injector.get(AuthService), session: injector.get(AuthSession) };
    }

    /** Runs `action` once, just before adoption writes its marker. */
    function beforeAdoptionsMarkerWrite(action: () => void) {
      const write = Storage.prototype.setItem;
      let ran = false;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (!ran && key === EPOCH_KEY) {
          const marker = JSON.parse(value) as { intent: string; owner: string | null };
          if (marker.intent === marker.owner) {
            ran = true;
            action();
          }
        }
        write.call(this, key, value);
      });
      return () => ran;
    }

    /** This tab signs in to SID while a tab signed in to OTHER_SID logs out at that point. */
    async function logoutDuringAdoption() {
      owned(OTHER_SID);
      const tabB = otherTab();
      tabB.session.start('b', 900, user, Date.now(), OTHER_SID);
      const outcome = signIn().then(
        () => 'signed-in',
        (error: Error) => error.constructor.name,
      );
      await tick();
      const request = http.expectOne(LOGIN);
      const ran = beforeAdoptionsMarkerWrite(() => tabB.auth.logout().subscribe());
      request.flush(body('new-token'));
      await tick();
      expect(ran()).toBe(true);
      return outcome;
    }

    it('V09: the obsolete session is not adopted or accepted, and is ended', async () => {
      const outcome = await logoutDuringAdoption();
      expect.soft(outcome).toBe('AuthAttemptSupersededError');
      expect.soft(session.isAuthenticated()).toBe(false);
      expect.soft(owners.read()).toBeNull();
      // Both tabs may end the unused session; a logout is idempotent.
      expect.soft([...new Set(await answerAll(204))].sort()).toEqual([SID, OTHER_SID]);
    });

    it('V09: a reload after that race restores nothing', async () => {
      await logoutDuringAdoption();
      await answerAll(500);
      vi.restoreAllMocks();
      const restoring = otherTab().auth.restore();
      await tick();
      const refreshes = http.match(REFRESH);
      refreshes.forEach((request) => request.flush(null, failed(500)));
      await restoring;
      await answerAll(500);
      expect(refreshes.map((r) => r.request.headers.get('X-Session-Id'))).toEqual([]);
    });

    it('a newer sign-in started at that point is not overwritten by the older one', async () => {
      const tabB = otherTab();
      let newer!: Promise<string>;
      const older = signIn().then(
        () => 'signed-in',
        (error: Error) => error.constructor.name,
      );
      await tick();
      const request = http.expectOne(LOGIN);
      beforeAdoptionsMarkerWrite(() => {
        newer = firstValueFrom(tabB.auth.login('+8801712345678', 'a long password')).then(
          () => 'signed-in',
          (error: Error) => error.constructor.name,
        );
      });
      request.flush(body('older-token'));
      await tick();
      const second = http.match(LOGIN);
      second.forEach((r) => r.flush(body('newer-token', user, THIRD_SID)));
      await older;
      await tick();
      await answerAll(204);
      expect.soft(await newer).toBe('signed-in');
      expect.soft(owners.read()?.sessionId).toBe(THIRD_SID);
    });
  });

  describe('logout generation and ownership lock (CP3-R1b.3b-R2)', () => {
    function otherTab() {
      const injector = createEnvironmentInjector(
        [
          AuthSession,
          SessionOwnerStore,
          CsrfBootstrap,
          LogoutReconciliation,
          RefreshRecovery,
          AuthService,
        ],
        TestBed.inject(EnvironmentInjector),
      );
      return { auth: injector.get(AuthService), session: injector.get(AuthSession) };
    }
    const settled = (done: Promise<unknown>) =>
      done.then(
        () => 'applied',
        (error: Error) => error.constructor.name,
      );
    const storedIds = () => localStorage.getItem(GENERATION_KEY);

    /** Another tab logs out, and its intention is then lost: only the generation is left. */
    async function logoutElsewhereWithoutItsIntention() {
      const marker = localStorage.getItem(EPOCH_KEY)!;
      otherTab().auth.logout().subscribe();
      await tick();
      localStorage.setItem(EPOCH_KEY, marker);
    }

    it('a logout supersedes an earlier successful login by the generation alone', async () => {
      const outcome = settled(signIn());
      await tick();
      const request = http.expectOne(LOGIN);
      await logoutElsewhereWithoutItsIntention();
      request.flush(body('late'));
      expect(await outcome).toBe('AuthAttemptSupersededError');
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()).toBeNull();
      await tick();
      expect(await answerAll(204)).toEqual([SID]);
    });

    it('a logout supersedes an earlier successful verification by the generation alone', async () => {
      const first = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGIN).flush(challenge, accepted);
      await first;
      const outcome = settled(firstValueFrom(auth.verifyMfa('123456')));
      await tick();
      const request = http.expectOne(VERIFY);
      await logoutElsewhereWithoutItsIntention();
      request.flush(body('late', admin));
      expect(await outcome).toBe('AuthAttemptSupersededError');
      expect(session.isAuthenticated()).toBe(false);
      expect(owners.read()).toBeNull();
      await tick();
      expect(await answerAll(204)).toEqual([SID]);
    });

    it('a challenge issued before a logout is obsolete and its code is not sent', async () => {
      const first = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGIN).flush(challenge, accepted);
      await first;
      await logoutElsewhereWithoutItsIntention();
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toThrow();
      http.expectNone(VERIFY);
    });

    it('a sign-in started after a logout succeeds and carries the new generation', async () => {
      signedIn();
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, noContent);
      await done;
      const barrier = storedIds();
      const signing = signIn();
      await tick();
      http.expectOne(LOGIN).flush(body('fresh', user, OTHER_SID));
      await signing;
      expect(session.sessionId()).toBe(OTHER_SID);
      expect(owners.read()?.generation).toBe(owners.logoutGeneration());
      expect(storedIds()).toBe(barrier); // a sign-in never writes it
    });

    it('a failed replacement login leaves the legitimate owner in place', async () => {
      owners.advanceLogoutGeneration(null);
      signedIn();
      const barrier = storedIds();
      const outcome = settled(signIn());
      await tick();
      http.expectOne(LOGIN).flush(null, failed(401));
      expect(await outcome).not.toBe('applied');
      expect(owners.read()?.sessionId).toBe(SID);
      expect(storedIds()).toBe(barrier);
    });

    it('a sign-in completing while a logout starts is ended with it, and confirmed separately', async () => {
      signedIn();
      const write = Storage.prototype.setItem;
      let ran = false;
      // Another tab's adoption runs after this logout chose its target, before its barrier.
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (!ran && key === GENERATION_KEY) {
          ran = true;
          expect(owners.adopt(OTHER_SID, other, owners.beginIntent()!)).toBe('adopted');
        }
        write.call(this, key, value);
      });
      const done = firstValueFrom(auth.logout());
      const [a, b] = http.match(LOGOUT);
      expect([a, b].map((r) => r.request.headers.get('X-Session-Id'))).toEqual([SID, OTHER_SID]);
      expect(owners.read()).toBeNull();
      a.flush(null, noContent);
      b.flush(null, failed(500));
      expect(await done).toBe('unconfirmed'); // one confirmation does not speak for both
      expect(pending(OTHER_SID)).toBe(true);
    });

    it('competing logouts keep separate intentions, each confirmed on its own', async () => {
      signedIn('t1');
      const tabB = otherTab();
      tabB.session.start('b', 900, user, Date.now(), OTHER_SID);
      const first = firstValueFrom(auth.logout());
      const second = firstValueFrom(tabB.auth.logout());
      const [a, b] = http.match(LOGOUT);
      expect([a, b].map((r) => r.request.headers.get('X-Session-Id'))).toEqual([SID, OTHER_SID]);
      a.flush(null, noContent);
      b.flush(null, failed(500));
      expect(await first).toBe('confirmed');
      expect(await second).toBe('unconfirmed');
      expect(pending(SID)).toBe(false);
      expect(pending(OTHER_SID)).toBe(true);
    });

    it('a logout from an older tab leaves a newer accepted owner restorable after reload', async () => {
      signedIn();
      owned(OTHER_SID); // this tab has not heard of it
      auth.logout().subscribe();
      logoutOf(SID).flush(null, noContent);
      await tick();
      reload();
      const restoring = auth.restore();
      await tick();
      const request = http.expectOne(REFRESH);
      expect(request.request.headers.get('X-Session-Id')).toBe(OTHER_SID);
      request.flush(body('again', user, OTHER_SID));
      await restoring;
      expect(session.sessionId()).toBe(OTHER_SID);
    });

    it('a generation change from another tab ends the authentication held in memory', () => {
      signedIn();
      owners.advanceLogoutGeneration(null);
      delivered(GENERATION_KEY);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a refresh is dropped when the generation moves, even for an owner that stays', async () => {
      signedIn();
      const outcome = settled(firstValueFrom(auth.refresh()));
      await tick();
      const request = http.expectOne(REFRESH);
      owners.advanceLogoutGeneration(SID); // the record itself is still accepted
      expect(owners.read()?.sessionId).toBe(SID);
      request.flush(body('rotated'));
      expect(await outcome).toBe('AuthAttemptSupersededError');
      expect(session.accessToken()).not.toBe('rotated');
    });

    it('logs out at once while both locks are held, and releases the owner afterwards', async () => {
      signedIn();
      const network = locks.hold();
      const ownership = locks.hold(OWNER_LOCK);
      const done = firstValueFrom(auth.logout());

      expect(session.isAuthenticated()).toBe(false);
      expect(storedIds()).not.toBeNull();
      expect(pending()).toBe(true);
      expect(owners.read()).toBeNull();
      logoutOf(SID).flush(null, noContent);
      expect(storedOwner()).not.toBeNull(); // the physical removal is what waits
      ownership.release();
      expect(await done).toBe('confirmed');
      expect(storedOwner()).toBeNull();
      expect(pending()).toBe(false);
      network.release();
    });

    it('cleanup waiting for the lock removes only its own session, and supersedes nothing', async () => {
      signedIn();
      const ownership = locks.hold(OWNER_LOCK);
      void TestBed.inject(LogoutReconciliation).end(SID);
      logoutOf(SID).flush(null, failed(500));
      // Another tab, holding the lock, adopts a newer session before the cleanup runs.
      const intent = owners.beginIntent()!;
      expect(owners.adopt(OTHER_SID, user, intent)).toBe('adopted');
      ownership.release();
      await tick();
      expect(owners.read()?.sessionId).toBe(OTHER_SID);
      expect(owners.intentState(intent)).toBe('current');
    });

    it('registration cancelled by a logout does not sign in afterwards', async () => {
      const outcome = settled(
        firstValueFrom(
          auth.register({ fullName: 'N', phone: '+8801712345678', password: 'p'.repeat(12) }),
        ),
      );
      await tick();
      const request = http.expectOne(REGISTER);
      otherTab().auth.logout().subscribe();
      await tick();
      const afterLogout = localStorage.getItem(EPOCH_KEY);
      request.flush({}, { status: 201, statusText: 'Created' });
      expect(await outcome).toBe('AuthAttemptSupersededError');
      http.expectNone(LOGIN);
      // It records no intention either, so it cannot supersede a newer sign-in elsewhere.
      expect(localStorage.getItem(EPOCH_KEY)).toBe(afterLogout);
    });

    describe('when the generation cannot be used', () => {
      it('unreadable before a sign-in: the credentials are not sent', async () => {
        failReads(GENERATION_KEY);
        await expect(signIn()).rejects.toBeInstanceOf(UnsupportedBrowserError);
        http.expectNone(LOGIN);
      });

      it('unreadable when the response arrives: nothing is adopted and the session is ended', async () => {
        const outcome = settled(signIn());
        await tick();
        const request = http.expectOne(LOGIN);
        failReads(GENERATION_KEY);
        request.flush(body('t'));
        expect(await outcome).toBe('UnsupportedBrowserError');
        expect(session.isAuthenticated()).toBe(false);
        await tick();
        expect(await answerAll(204)).toEqual([SID]);
      });

      it('unwritable at logout: the outcome claims no durable sign-out', async () => {
        signedIn();
        const write = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
          this: Storage,
          key: string,
          value: string,
        ) {
          if (key === GENERATION_KEY) {
            throw new DOMException('full', 'QuotaExceededError');
          }
          write.call(this, key, value);
        });
        const done = firstValueFrom(auth.logout());
        logoutOf(SID).flush(null, failed(500));
        expect(await done).toBe('unprotected');
        expect(session.isAuthenticated()).toBe(false);
        expect(pending()).toBe(true);
      });
    });
  });

  describe('a confirmation whose clean-up is incomplete (V24)', () => {
    const reconcile = () => TestBed.inject(LogoutReconciliation).reconcile();
    const failRemovals = (prefix: string) => {
      const remove = Storage.prototype.removeItem;
      return vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        return key.startsWith(prefix) ? blocked() : remove.call(this, key);
      });
    };
    /** Signs out; the 204 arrives while `fault` is in force. */
    async function confirmedDespite(fault: (record: string) => { mockRestore(): void }) {
      signedIn();
      const record = localStorage.getItem(OWNER_KEY)!;
      const done = firstValueFrom(auth.logout());
      const request = logoutOf(SID);
      await tick();
      const injected = fault(record);
      request.flush(null, noContent);
      expect(await done).toBe('confirmed');
      expect(pending()).toBe(true);
      expect(owners.isLogoutConfirmed(SID)).toBe(true);
      expect(owners.unconfirmedLogouts()).toEqual([]);
      return injected;
    }
    /** Once storage works again: cleaned up, with nothing sent. */
    async function cleanedUpWithoutResending() {
      await reconcile();
      http.expectNone(LOGOUT);
      expect(pending()).toBe(false);
      expect(owners.read()?.sessionId).not.toBe(SID);
    }

    for (const [name, fault] of [
      ['the owner record cannot be read', () => failReads(OWNER_KEY)],
      ['the owner record cannot be removed', () => failRemovals(OWNER_KEY)],
      ['the pending record cannot be removed', () => failRemovals(LOGOUT_KEY_PREFIX)],
    ] as const) {
      it(`is kept when ${name}, and cleaned up later without resending`, async () => {
        const injected = await confirmedDespite((record) => {
          // Release happened before the request left: put the owner record back in the way.
          if (name !== 'the pending record cannot be removed') {
            localStorage.setItem(OWNER_KEY, record);
          }
          return fault();
        });
        injected.mockRestore();
        expect(owners.read()).toBeNull();
        await cleanedUpWithoutResending();
      });
    }

    it('never restores the session it is kept for, even after a reload', async () => {
      const injected = await confirmedDespite((record) => {
        localStorage.setItem(OWNER_KEY, record);
        return failRemovals(OWNER_KEY);
      });
      injected.mockRestore();
      expect(storedOwner()?.sessionId).toBe(SID);
      reload();
      expect(owners.read()).toBeNull();
      expect(owners.isLogoutConfirmed(SID)).toBe(true);
      await auth.restore();
      http.expectNone(REFRESH);
      await tick();
      http.expectNone(LOGOUT);
      expect(pending()).toBe(false);
    });

    it('is held in memory when it cannot be written', async () => {
      const set = Storage.prototype.setItem;
      const injected = await confirmedDespite(() => {
        const removal = failRemovals(LOGOUT_KEY_PREFIX);
        const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
          this: Storage,
          key: string,
          value: string,
        ) {
          return key.startsWith(LOGOUT_KEY_PREFIX) ? blocked() : set.call(this, key, value);
        });
        return {
          mockRestore: () => {
            removal.mockRestore();
            writes.mockRestore();
          },
        };
      });
      expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toContain('confirmed');
      injected.mockRestore();
      await cleanedUpWithoutResending();
    });

    it('is believed only when the record names its own session', async () => {
      localStorage.setItem(
        LOGOUT_KEY_PREFIX + SID,
        JSON.stringify({ sessionId: OTHER_SID, confirmed: true }),
      );
      expect(owners.isLogoutConfirmed(SID)).toBe(false);
      void reconcile();
      logoutOf(SID).flush(null, noContent);
      await tick();
      expect(pending()).toBe(false);
    });

    it("keeps the sign-in sweep's confirmation the same way", async () => {
      owners.recordLogoutIntent(OTHER_SID);
      const done = signIn();
      // The sign-in also retries the older intention; that attempt is not what confirms it.
      await answerAll(500);
      const removal = failRemovals(LOGOUT_KEY_PREFIX);
      http.expectOne(LOGIN).flush({ ...body('t2'), revokedSessionIds: [OTHER_SID] });
      await done;
      expect(pending(OTHER_SID)).toBe(true);
      expect(owners.isLogoutConfirmed(OTHER_SID)).toBe(true);
      removal.mockRestore();
      await reconcile();
      http.expectNone(LOGOUT);
      expect(pending(OTHER_SID)).toBe(false);
      expect(owners.read()?.sessionId).toBe(SID);
    });

    it("keeps the sweep's confirmation when the ownership lock is not to be had", async () => {
      owners.recordLogoutIntent(OTHER_SID);
      owners.recordLogoutIntent(THIRD_SID);
      const done = signIn().catch((error: unknown) => error);
      await answerAll(500);
      const request = http.expectOne(LOGIN);
      const holder = locks.hold(OWNER_LOCK);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      request.flush({ ...body('t2'), revokedSessionIds: [OTHER_SID] });
      await vi.advanceTimersByTimeAsync(OWNER_LOCK_ACQUIRE_TIMEOUT);
      vi.useRealTimers();
      expect(await done).toBeInstanceOf(AuthLockTimeoutError);
      expect(session.isAuthenticated()).toBe(false);
      expect(pending(OTHER_SID)).toBe(true);
      expect(owners.isLogoutConfirmed(OTHER_SID)).toBe(true);
      // Not in the sweep's list: unknown, not ended.
      expect(owners.isLogoutConfirmed(THIRD_SID)).toBe(false);
      logoutOf(SID).flush(null, noContent); // the session that could not be adopted
      holder.release();
      await tick();
    });
  });
});
