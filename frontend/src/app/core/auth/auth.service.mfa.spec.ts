import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import {
  AuthAttemptSupersededError,
  AuthStateConflictError,
  LoginOutcome,
  MfaChallengeExpiredError,
  MfaChallengeObsoleteError,
  MfaVerificationInProgressError,
  NoPendingMfaChallengeError,
  UnexpectedAuthResponseError,
} from './auth-attempt';
import { AuthService, REFRESH_LOCK } from './auth.service';
import { AuthSession } from './auth-session';
import {
  OTHER_SID,
  SID,
  THIRD_SID,
  installLocks,
  provideHttpClientRefreshTransport,
} from './refresh-transport.testing';
import { LOGOUT_KEY_PREFIX, OWNER_KEY, OWNER_LOCK, SessionOwnerStore } from './session-owner';

/**
 * 8C.1 authentication race matrix (R1). The review evidence's `authentication-race-matrix.md`
 * maps each row to a test here.
 *
 * A stale or refused response has two parts, and these tests keep them apart:
 *  - its BODY: must not reach the session or the pending challenge (asserted on `AuthSession`);
 *  - its Set-Cookie: the browser applies it regardless, so what the app can do is end the session
 *    it created (asserted as a `POST /auth/logout` carrying that session's `X-Session-Id`) and, if
 *    that fails, keep a logout intention so no page restores it (ADR-0038).
 *
 * Web Locks do not exist in the test environment, so a FIFO stand-in is installed for every test.
 */

const admin = { id: 'a1', fullName: 'Admin', phone: '+8801712345678', role: 'ADMIN' as const };
const customer = {
  id: 'u1',
  fullName: 'Nusrat',
  phone: '+8801812345678',
  role: 'CUSTOMER' as const,
};
const otherCustomer = { ...customer, id: 'u2', fullName: 'Rahim' };
const sessionBody = (
  token: string,
  who: typeof admin | typeof customer = customer,
  sessionId: string = SID,
) => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user: who,
  sessionId,
  revokedSessionIds: [] as string[],
  sweepComplete: true,
});
const challengeBody = (token = 'challenge-secret') => ({
  mfaRequired: true,
  challengeToken: token,
  expiresIn: 300,
});
const accepted = { status: 202, statusText: 'Accepted' };
const noContent = { status: 204, statusText: 'No Content' };
const refusal = (status: number, code: string) => ({
  body: { title: 'Refused', status, code },
  opts: { status, statusText: 'Refused' },
});

const tick = () => new Promise((resolve) => setTimeout(resolve));

const LOGIN = '/api/v1/auth/login';
const VERIFY = '/api/v1/auth/mfa/verify';
const LOGOUT = '/api/v1/auth/logout';
const REFRESH = '/api/v1/auth/refresh';
const CSRF = '/api/v1/auth/csrf';
const ME = '/api/v1/auth/me';

describe('AuthService: MFA login (8C.1 R1)', () => {
  let auth: AuthService;
  let session: AuthSession;
  let http: HttpTestingController;
  /** The readable XSRF-TOKEN cookie. A fresh browser has none. */
  let csrfCookie: string | null;
  let locks: ReturnType<typeof installLocks>;

  function boot(): void {
    locks = installLocks(); // a fresh page: nothing left holding the lock
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => csrfCookie } },
      ],
    });
    auth = TestBed.inject(AuthService);
    session = TestBed.inject(AuthSession);
    http = TestBed.inject(HttpTestingController);
  }

  /** A page reload: new service instances and an empty tab, but the same cookies and storage. */
  function reload(): void {
    http.verify();
    TestBed.resetTestingModule();
    boot();
  }

  /**
   * The page goes away while a request is out (reload, close, crash): the old page's requests are
   * never answered or verified, and the new page sees only the cookies and the storage.
   */
  function crashReload(): void {
    TestBed.resetTestingModule();
    boot();
  }

  beforeEach(() => {
    csrfCookie = null;
    localStorage.clear();
    boot();
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    locks.uninstall();
  });

  const owners = () => TestBed.inject(SessionOwnerStore);
  const intended = (sessionId: string = SID) =>
    localStorage.getItem(LOGOUT_KEY_PREFIX + sessionId) !== null;
  /** A recorded owner with nobody signed in: what a restore resumes. */
  const owned = (sessionId: string = SID, who: typeof customer = customer) =>
    expect(owners().adopt(sessionId, who, owners().beginIntent()!)).toBe('adopted');
  /** Signed in, in memory and as the recorded owner. */
  const signedIn = (token: string, who: typeof customer = customer, sessionId: string = SID) => {
    owned(sessionId, who);
    session.start(token, 900, who, Date.now(), sessionId);
  };
  /** The one open logout, checked to name `sessionId`. */
  const logoutOf = (sessionId: string): TestRequest => {
    const request = http.expectOne(LOGOUT);
    expect(request.request.headers.get('X-Session-Id')).toBe(sessionId);
    return request;
  };
  const ignoreErrors = { error: () => undefined };

  /** Starts a login that earns a challenge, answers it with 202 and returns the outcome. */
  async function challenged(): Promise<LoginOutcome> {
    const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
    http.expectOne(LOGIN).flush(challengeBody(), accepted);
    const outcome = await done;
    await tick(); // the lock is released a moment after the result
    return outcome;
  }

  /** Answers every logout currently open and returns them. */
  async function answerLogouts(): Promise<TestRequest[]> {
    await tick();
    const logouts = http.match(LOGOUT);
    logouts.forEach((request) => request.flush(null, noContent));
    await tick(); // the confirmation is applied after the response
    return logouts;
  }

  describe('login: 200 and 202 dispatch', () => {
    it('a customer 200 starts the session exactly as before', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      http.expectOne(LOGIN).flush(sessionBody('t1'));
      expect(await done).toEqual({ kind: 'signed-in' });
      expect(session.accessToken()).toBe('t1');
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('a 202 installs nothing: no token, no user, only a private pending challenge', async () => {
      const outcome = await challenged();

      expect(outcome).toEqual({ kind: 'mfa-required', expiresInSeconds: 300 });
      expect(JSON.stringify(outcome)).not.toContain('challenge-secret');
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeGreaterThan(Date.now());
      expect(
        Object.getOwnPropertyNames(auth).filter((name) => /challenge|pending|token/i.test(name)),
      ).toEqual(['mfaChallengeExpiresAt']);
      http.expectNone(LOGOUT); // a 202 sets no cookie
    });

    it('keeps the challenge out of web storage and out of the URL', async () => {
      await challenged();
      const everything =
        JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      expect(everything).not.toContain('challenge-secret');
      expect(location.href).not.toContain('challenge-secret');
    });

    it.each([
      ['a 202 that also carries an access token', 202, { ...challengeBody(), accessToken: 'leak' }],
      ['a 200 that carries a challenge', 200, challengeBody()],
      ['a 201', 201, sessionBody('t1')],
      ['a 202 living longer than five minutes', 202, { ...challengeBody(), expiresIn: 301 }],
      ['a 202 with an oversized token', 202, challengeBody('x'.repeat(129))],
    ])('refuses %s without a session or a challenge', async (_l, status, body) => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).flush(body, { status, statusText: 'x' });
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('a failed sign-in is an ordinary error and keeps nothing', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'wrong'));
      const { body, opts } = refusal(401, 'INVALID_CREDENTIALS');
      http.expectOne(LOGIN).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status: 401 });
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectNone(LOGOUT);
    });

    it('a new login drops the earlier challenge before sending anything', async () => {
      await challenged();
      const second = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectOne(LOGIN).flush(sessionBody('t1'));
      await second;
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        NoPendingMfaChallengeError,
      );
      http.expectNone(VERIFY);
    });

    it('register still returns void for a customer and refuses a challenge', async () => {
      const ok = firstValueFrom(
        auth.register({ fullName: 'N', phone: '+8801812345678', password: 'p'.repeat(12) }),
      );
      http
        .expectOne('/api/v1/auth/register')
        .flush(customer, { status: 201, statusText: 'Created' });
      http.expectOne(LOGIN).flush(sessionBody('t1'));
      expect(await ok).toBeUndefined();
      await tick(); // the lock is released a moment after the result

      const bad = firstValueFrom(
        auth.register({ fullName: 'N', phone: '+8801812345678', password: 'p'.repeat(12) }),
      );
      http
        .expectOne('/api/v1/auth/register')
        .flush(customer, { status: 201, statusText: 'Created' });
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      await expect(bad).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });
  });

  describe('F01: operation-specific validation and cleanup of refused successes', () => {
    it('a password-login 200 for an ADMIN is refused (no pre-MFA session) and its cookies ended', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-admin-200';
      req.flush(sessionBody('admin-token', admin));
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);

      expect(session.isAuthenticated()).toBe(false);
      const [cleanup, ...others] = await answerLogouts();
      expect(others).toHaveLength(0);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-from-admin-200');
      expect(cleanup.request.headers.get('X-Session-Id')).toBe(SID);
      expect(intended()).toBe(false); // confirmed: nothing left to remember
      expect(owners().read()).toBeNull();
    });

    it('a verification 200 for a CUSTOMER is refused, the challenge dropped and its cookies ended', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const req = http.expectOne(VERIFY);
      csrfCookie = 'csrf-from-customer-200';
      req.flush(sessionBody('customer-token', customer));
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);

      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(await answerLogouts()).toHaveLength(1);
    });

    it.each([
      ['no tokenType', { ...sessionBody('t'), tokenType: undefined }],
      ['a wrong tokenType', { ...sessionBody('t'), tokenType: 'Basic' }],
      ['a zero lifetime', { ...sessionBody('t'), expiresIn: 0 }],
      ['a user without an id', sessionBody('t', { ...customer, id: '' })],
      ['an unknown role', sessionBody('t', { ...customer, role: 'STAFF' as 'CUSTOMER' })],
      ['no sweep report', { ...sessionBody('t'), sweepComplete: undefined }],
      ['a non-canonical revoked id', { ...sessionBody('t'), revokedSessionIds: ['nope'] }],
    ])('a malformed 200 (%s) is refused and its cookies ended', async (_label, body) => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-malformed-200';
      req.flush(body as object, { status: 200, statusText: 'OK' });
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      expect(session.isAuthenticated()).toBe(false);
      expect(await answerLogouts()).toHaveLength(1);
    });

    it.each([
      ['no sessionId', { ...sessionBody('t'), sessionId: undefined }],
      [
        'an upper-case sessionId',
        sessionBody('t', customer, 'AAAAAAAA-1111-4111-8111-111111111111'),
      ],
      ['a sessionId that is not a UUID', sessionBody('t', customer, 'session-1')],
      ['a text body', 'not json{'],
    ])(
      'a 200 with %s is refused: nothing is adopted, and there is no session to name in a logout',
      async (_label, body) => {
        csrfCookie = 'csrf-0';
        const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
        http.expectOne(LOGIN).flush(body as object, { status: 200, statusText: 'OK' });
        await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
        await tick();
        expect(session.isAuthenticated()).toBe(false);
        expect(localStorage.getItem(OWNER_KEY)).toBeNull();
        http.expectNone(LOGOUT);
      },
    );

    it('an unreadable 200 is never adopted: it names no session, and no restore follows', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-unparseable-200';
      req.error(new ProgressEvent('error'), { status: 200, statusText: 'OK' });
      await expect(done).rejects.toMatchObject({ status: 200 });
      await tick();
      http.expectNone(LOGOUT);

      reload();
      await auth.restore();
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a refused 202 sets no cookie: nothing to end', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).flush({ ...challengeBody(), accessToken: 'x' }, accepted);
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      http.expectNone(LOGOUT);
    });
  });

  // ADR-0038 section 7 supersedes ADR-0037 D4: nothing is logged out before credentials are sent.
  describe('F02: an earlier session is never ended by a sign-in attempt', () => {
    it('sends the credentials at once and leaves the earlier owner alone when the password is wrong', async () => {
      owned(OTHER_SID);
      csrfCookie = 'csrf-old';
      const done = firstValueFrom(auth.login('+8801812345678', 'wrong'));
      const { body, opts } = refusal(401, 'INVALID_CREDENTIALS');
      http.expectNone(LOGOUT);
      http.expectOne(LOGIN).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status: 401 });
      expect(owners().read()?.sessionId).toBe(OTHER_SID);
      expect(intended(OTHER_SID)).toBe(false);
    });

    it('a 202 and a failed code leave the earlier owner alone', async () => {
      owned(OTHER_SID);
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('000000'));
      const { body, opts } = refusal(401, 'INVALID_MFA_PROOF');
      http.expectOne(VERIFY).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status: 401 });
      await tick();
      http.expectNone(LOGOUT);
      expect(owners().read()?.sessionId).toBe(OTHER_SID);
    });

    it('clears the in-memory session before the credentials leave', async () => {
      signedIn('old-token');
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      expect(session.isAuthenticated()).toBe(false);
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      expect(await done).toMatchObject({ kind: 'mfa-required' });
    });

    it('a challenge cannot coexist with an authenticated session: it is dropped, fail closed', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      session.start('appeared', 900, otherCustomer); // something else signed in meanwhile
      req.flush(challengeBody(), accepted);
      await expect(done).rejects.toBeInstanceOf(AuthStateConflictError);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('a verification is refused, unsent, if a session appeared while the challenge waited', async () => {
      await challenged();
      session.start('appeared', 900, otherCustomer);
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        AuthStateConflictError,
      );
      http.expectNone(VERIFY);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });
  });

  describe('verifyMfa', () => {
    it('sends the held token and the code once, starts the session and spends the challenge', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const req = http.expectOne(VERIFY);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ challengeToken: 'challenge-secret', code: '123456' });
      expect(req.request.headers.has('Authorization')).toBe(false);
      req.flush(sessionBody('admin-token', admin));
      await done;

      expect(session.accessToken()).toBe('admin-token');
      expect(session.isAdmin()).toBe(true);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectNone(LOGOUT);
    });

    it('with no challenge it refuses locally and sends nothing', async () => {
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        NoPendingMfaChallengeError,
      );
      http.expectNone(VERIFY);
    });

    it('does not send a challenge that has expired locally, and drops it', async () => {
      await challenged();
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        MfaChallengeExpiredError,
      );
      http.expectNone(VERIFY);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('refuses a second submission while one is in flight: one challenge, one request', async () => {
      await challenged();
      const first = firstValueFrom(auth.verifyMfa('123456'));
      const second = firstValueFrom(auth.verifyMfa('123456'));
      await expect(second).rejects.toBeInstanceOf(MfaVerificationInProgressError);
      http.expectOne(VERIFY).flush(sessionBody('admin-token', admin));
      await first;
      expect(session.accessToken()).toBe('admin-token');
    });

    it.each([401, 422, 429])(
      'a %i keeps the challenge for a manual retry and never retries by itself',
      async (status) => {
        await challenged();
        const done = firstValueFrom(auth.verifyMfa('000000'));
        const { body, opts } = refusal(status, 'X');
        http.expectOne(VERIFY).flush(body, opts);
        await expect(done).rejects.toMatchObject({ status });
        await tick();
        http.expectNone(VERIFY);
        http.expectNone(LOGOUT);
        expect(session.isAuthenticated()).toBe(false);
        expect(auth.mfaChallengeExpiresAt()).not.toBeNull();

        const again = firstValueFrom(auth.verifyMfa('123456'));
        const retry = http.expectOne(VERIFY);
        expect(retry.request.body).toEqual({ challengeToken: 'challenge-secret', code: '123456' });
        retry.flush(sessionBody('admin-token', admin));
        await again;
        expect(session.isAuthenticated()).toBe(true);
      },
    );

    it('a 503 keeps the challenge for a manual retry: nothing was spent, nothing is retried', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('000000'));
      const { body, opts } = refusal(503, 'MFA_UNAVAILABLE');
      http.expectOne(VERIFY).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status: 503 });
      expect(auth.mfaChallengeExpiresAt()).not.toBeNull();
      await tick();
      http.expectNone(VERIFY);
      http.expectNone(LOGOUT);

      const again = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).flush(sessionBody('admin-token', admin));
      await again;
      expect(session.isAuthenticated()).toBe(true);
    });

    it.each([400, 403, 500])('a %i drops the challenge: sign in again', async (status) => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const { body, opts } = refusal(status, 'X');
      http.expectOne(VERIFY).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status });
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectNone(VERIFY);
    });

    it('a 202 answering a verification is refused whole and drops the challenge', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).flush(challengeBody('another'), accepted);
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });
  });

  describe('ambiguous network failures (no automatic retry of a proof)', () => {
    it('a cut connection on verify drops the challenge and sends nothing again; no cookie, no logout', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();

      http.expectNone(VERIFY);
      http.expectNone(LOGOUT);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(session.isAuthenticated()).toBe(false);
      expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    });

    it('a cut connection after the cookies changed adopts nothing and ends no other session', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const req = http.expectOne(VERIFY);
      csrfCookie = 'csrf-landed'; // the browser applied a Set-Cookie before the failure
      req.error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();

      http.expectNone(LOGOUT); // no sessionId is known: the next sign-in's sweep ends it
      http.expectNone(VERIFY);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      await auth.restore();
      http.expectNone(REFRESH);
    });

    it('a cut connection on login keeps no challenge and does not retry', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();
      http.expectNone(LOGIN);
      http.expectNone(LOGOUT);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });
  });

  describe('stale responses: body discarded, cookie effect resolved separately', () => {
    it('logout during a verification: the late 200 is dropped and its session ended, then the logout runs', async () => {
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      csrfCookie = 'csrf-0'; // set only once the code is out: the challenge itself set no cookie

      auth.logout().subscribe(); // the person signs out while the code is being checked
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      http.expectNone(LOGOUT); // serialized behind the verification, not interleaved

      csrfCookie = 'csrf-from-late-200';
      verify.flush(sessionBody('late-admin-token', admin));
      await expect(verifying).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false); // body discarded

      await tick();
      const cleanup = http.expectOne(LOGOUT); // cookie effect resolved
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-from-late-200');
      expect(cleanup.request.headers.get('X-Session-Id')).toBe(SID);
      cleanup.flush(null, noContent);
      await tick();
      http.expectNone(LOGOUT); // nobody was signed in: the logout itself names no session
    });

    it('cancelling a verification (unsubscribe): the late 200 is dropped and ended', async () => {
      await challenged();
      const verify$ = auth.verifyMfa('123456').subscribe({ error: () => undefined });
      const verify = http.expectOne(VERIFY);
      expect(verify$.closed).toBe(false);

      verify$.unsubscribe();
      expect(auth.mfaChallengeExpiresAt()).toBeNull();

      csrfCookie = 'csrf-late';
      verify.flush(sessionBody('late-admin-token', admin));
      await tick();
      expect(session.isAuthenticated()).toBe(false);
      expect(await answerLogouts()).toHaveLength(1);
    });

    it('cancelling a login: a late 200 is dropped and ended', async () => {
      const login$ = auth.login('+8801812345678', 'a long password').subscribe({
        error: () => undefined,
      });
      const login = http.expectOne(LOGIN);
      login$.unsubscribe();
      csrfCookie = 'csrf-late';
      login.flush(sessionBody('late-token'));
      await tick();

      expect(session.isAuthenticated()).toBe(false);
      expect(await answerLogouts()).toHaveLength(1);
    });

    it('cancelling a login: a late 202 is dropped, and no cookie means nothing to end', async () => {
      const login$ = auth.login('+8801712345678', 'a long password').subscribe({
        error: () => undefined,
      });
      const login = http.expectOne(LOGIN);
      login$.unsubscribe();
      login.flush(challengeBody(), accepted);
      await tick();

      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(session.isAuthenticated()).toBe(false);
      http.expectNone(LOGOUT);
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        NoPendingMfaChallengeError,
      );
    });

    it('a stale HTTP refusal sets no cookie: nothing is ended', async () => {
      const login$ = auth.login('+8801712345678', 'wrong').subscribe({ error: () => undefined });
      const login = http.expectOne(LOGIN);
      login$.unsubscribe();
      const { body, opts } = refusal(401, 'INVALID_CREDENTIALS');
      login.flush(body, opts);
      await tick();
      http.expectNone(LOGOUT);
    });

    it('a newer login supersedes a slower one: the slower is dropped, the newer waits its turn and wins', async () => {
      const slow = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const slowReq = http.expectOne(LOGIN);
      const fast = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectNone(LOGIN); // serialized: the newer is not sent while the older is in flight

      csrfCookie = 'csrf-from-slow';
      slowReq.flush(sessionBody('slow-token'));
      await expect(slow).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);

      await tick();
      const cleanup = logoutOf(SID); // the slow one's session is ended first
      cleanup.flush(null, noContent);
      await tick();
      http.expectOne(LOGIN).flush(challengeBody('newer'), accepted);
      await fast;
      await tick();
      expect(auth.mfaChallengeExpiresAt()).not.toBeNull();

      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      expect(verify.request.body.challengeToken).toBe('newer');
      verify.flush(sessionBody('admin-token', admin));
      await verifying;
      expect(session.accessToken()).toBe('admin-token');
    });

    it('cancelMfa drops the challenge and makes the answer in flight stale', async () => {
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      auth.cancelMfa();
      csrfCookie = 'csrf-late';
      verify.flush(sessionBody('late-admin-token', admin));
      await expect(verifying).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
      expect(await answerLogouts()).toHaveLength(1);
    });
  });

  describe('F03: refresh ownership', () => {
    beforeEach(() => (csrfCookie = 'csrf-0'));

    it('a refresh overtaken by a login is dropped: no session, and no token is emitted', async () => {
      owned();
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      const login = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectNone(LOGIN); // waits for the refresh holding the lock

      refreshReq.flush(sessionBody('stale-refresh-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);

      await tick();
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      expect(await login).toMatchObject({ kind: 'mfa-required' });
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a refresh that was waiting for the lock re-validates and never sends once overtaken', async () => {
      signedIn('t1');
      const holder = locks.hold(); // another tab is writing cookies
      const refreshing = firstValueFrom(auth.refresh()); // queued behind it
      const settled = expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);

      auth.cancelMfa(); // ownership moves on while the refresh is still waiting
      holder.release();
      await settled;
      await tick();
      http.expectNone(REFRESH);
    });

    it('refuses to refresh while a challenge is pending, and restore() does not refresh either', async () => {
      owned();
      await challenged();
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      await auth.restore();
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('refuses to refresh while a login is in flight', async () => {
      const login = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone(REFRESH);
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      await login;
    });

    it('an obsolete refresh that fails clears nothing of the newer state', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.cancelMfa(); // newer state begins
      session.start('newer-token', 900, otherCustomer, Date.now(), OTHER_SID);
      const { body, opts } = refusal(401, 'X');
      refreshReq.flush(body, opts);

      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('newer-token');
    });

    it('an obsolete refresh for another account is not adopted, and emits no token', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.cancelMfa();
      session.start('newer-token', 900, otherCustomer, Date.now(), OTHER_SID);
      refreshReq.flush(sessionBody('stale-token', customer));

      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('newer-token');
      expect(session.user()?.id).toBe('u2');
    });

    it('a refresh never switches accounts even when it is not obsolete', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('other-token', otherCustomer));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t1');
      expect(session.user()?.id).toBe('u1');
    });

    it('a refresh in flight when the person logs out cannot bring the session back', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.logout().subscribe();
      expect(session.isAuthenticated()).toBe(false); // cleared at once
      refreshReq.flush(sessionBody('late-refresh-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
      await tick();
      logoutOf(SID).flush(null, noContent); // queued behind the refresh, for the same session
    });

    it('an undisturbed refresh still installs its session', async () => {
      owned();
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('t2'));
      expect(await refreshing).toBe('t2');
      expect(session.accessToken()).toBe('t2');
    });

    it('a later refresh starts its own request instead of joining an obsolete one', async () => {
      owned();
      const obsolete = firstValueFrom(auth.refresh());
      await tick();
      const first = http.expectOne(REFRESH);
      auth.cancelMfa();

      const fresh = firstValueFrom(auth.refresh());
      first.flush(sessionBody('stale-token'));
      await expect(obsolete).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('fresh-token'));
      expect(await fresh).toBe('fresh-token');
    });
  });

  describe('F04: logout never waits for the cookie-writer lock (CP3-R1b.3b)', () => {
    it('logout clears the local session immediately, then ends the server session', async () => {
      signedIn('t1');
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      expect(session.isAuthenticated()).toBe(false);
      const req = http.expectOne(LOGOUT);
      expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-0');
      expect(req.request.headers.get('X-Session-Id')).toBe(SID);
      req.flush(null, noContent);
      await done;
      expect(intended()).toBe(false);
      expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    });

    it('a logout does not wait for the login in flight, and each logout names its own session', async () => {
      owned(OTHER_SID);
      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const loginReq = http.expectOne(LOGIN);
      csrfCookie = 'csrf-0';
      const loggingOut = firstValueFrom(auth.logout());
      logoutOf(OTHER_SID).flush(null, noContent); // at once, while the login holds the lock
      await loggingOut;

      csrfCookie = 'csrf-from-login';
      loginReq.flush(sessionBody('t1'));
      await expect(login).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
      logoutOf(SID).flush(null, noContent); // the abandoned login's session
      await tick();
    });

    it('each logout reads the CSRF cookie at the moment it is sent', async () => {
      owned(OTHER_SID);
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      csrfCookie = 'csrf-0';
      const loggingOut = firstValueFrom(auth.logout());
      const own = logoutOf(OTHER_SID);
      expect(own.request.headers.get('X-CSRF-Token')).toBe('csrf-0');
      own.flush(null, noContent);
      await loggingOut;

      csrfCookie = 'csrf-from-late-200';
      verify.flush(sessionBody('late-admin-token', admin));
      await expect(verifying).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      const cleanup = logoutOf(SID);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-from-late-200');
      cleanup.flush(null, noContent);
      await tick();
    });

    it('a logout with no readable CSRF cookie bootstraps one before naming the session', async () => {
      signedIn('t1');
      const done = firstValueFrom(auth.logout());
      const bootstrap = http.expectOne(CSRF);
      http.expectNone(LOGOUT);
      csrfCookie = 'csrf-new';
      bootstrap.flush(null, noContent);
      await tick();
      const req = logoutOf(SID);
      expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-new');
      req.flush(null, noContent);
      await done;
    });

    it('a logout with nobody signed in and no owner sends nothing', async () => {
      await firstValueFrom(auth.logout());
      http.expectNone(LOGOUT);
    });
  });

  describe('F05: a session to be logged out is never restored', () => {
    const unconfirmed: [string, number, object | null][] = [
      ['401 LOGOUT_UNCONFIRMED', 401, { code: 'LOGOUT_UNCONFIRMED' }],
      ['403', 403, null],
      ['429', 429, null],
      ['500', 500, null],
      ['503', 503, null],
      ['200 instead of 204', 200, null],
    ];

    async function reloadedAndRestored(): Promise<void> {
      reload();
      csrfCookie = 'csrf-0';
      await auth.restore();
      // Startup tries the unconfirmed logout once more; it stays unconfirmed.
      logoutOf(SID).flush(null, { status: 503, statusText: 'x' });
      await tick();
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
    }

    it.each(unconfirmed)(
      'a logout answered %s is not confirmed: the intention stays and nothing restores it',
      async (_label, status, body) => {
        signedIn('t1');
        csrfCookie = 'csrf-0';
        const done = firstValueFrom(auth.logout());
        logoutOf(SID).flush(body, { status, statusText: 'x' });
        await done;
        expect(intended()).toBe(true);
        await reloadedAndRestored();
      },
    );

    it('an unanswered logout the page left behind is not confirmed either', async () => {
      signedIn('t1');
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      logoutOf(SID); // the page goes away before the answer
      crashReload();
      csrfCookie = null; // a missing cookie is not a confirmation
      expect(intended()).toBe(true);
      await reloadedAndRestored();
      expect(intended()).toBe(true);
    });

    it('a refused 200 whose cleanup fails keeps an intention for exactly that session', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-refused';
      req.flush(sessionBody('admin-token', admin)); // refused (wrong role): its cookie is live
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      logoutOf(SID).flush(null, { status: 502, statusText: 'Bad Gateway' });
      await tick();
      expect(intended()).toBe(true);
      const stored = JSON.stringify({ ...localStorage });
      expect(stored).not.toContain('admin-token');
      expect(stored).not.toContain('a long password');
      expect(stored).not.toContain('csrf-from-refused');
    });

    it('a CSRF_REJECTED logout is sent once more with the current cookie, then left unconfirmed', async () => {
      signedIn('t1');
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      const first = logoutOf(SID);
      csrfCookie = 'csrf-1';
      const { body, opts } = refusal(403, 'CSRF_REJECTED');
      first.flush(JSON.stringify(body), opts);
      await tick();
      const second = logoutOf(SID);
      expect(second.request.headers.get('X-CSRF-Token')).toBe('csrf-1');
      second.flush(JSON.stringify(body), opts);
      await done;
      await tick();
      http.expectNone(LOGOUT); // bounded: never a third
      expect(intended()).toBe(true);
    });

    it('an unconfirmed logout does not stop a new sign-in, which leaves that intention alone', async () => {
      signedIn('t1');
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      logoutOf(SID).error(new ProgressEvent('error'));
      await done;

      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      // The old logout is tried again, and the credentials are sent without waiting for it.
      const retried = logoutOf(SID);
      http.expectOne(LOGIN).flush(sessionBody('t2', customer, THIRD_SID));
      await login;
      retried.error(new ProgressEvent('error'));
      await tick();
      expect(owners().read()?.sessionId).toBe(THIRD_SID);
      expect(intended(SID)).toBe(true); // unknown, not resolved, though sweepComplete was true
    });
  });

  describe('F06: the challenge deadline is rechecked immediately before sending', () => {
    it('a verification that waited for the lock past the deadline is never sent', async () => {
      await challenged();
      const holder = locks.hold();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      await tick();
      http.expectNone(VERIFY); // queued behind another writer

      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
      holder.release();
      await expect(verifying).rejects.toBeInstanceOf(MfaChallengeExpiredError);
      await tick();
      http.expectNone(VERIFY);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });
  });

  describe('R2 F01: a sign-in that is interrupted leaves nothing to adopt', () => {
    it('nothing secret is stored while the credentials or the code are in flight', async () => {
      await challenged();
      void firstValueFrom(auth.verifyMfa('123456')).catch(() => undefined);
      http.expectOne(VERIFY);
      const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      for (const secret of ['a long password', '+8801712345678', '123456', 'challenge-secret']) {
        expect(stored).not.toContain(secret);
      }
    });

    it.each(['login', 'verification'])(
      'a %s interrupted by a reload: whatever it created is never adopted',
      async (step) => {
        if (step === 'verification') {
          await challenged();
          auth.verifyMfa('123456').subscribe(ignoreErrors);
          http.expectOne(VERIFY);
        } else {
          auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
          http.expectOne(LOGIN);
        }
        csrfCookie = 'csrf-landed'; // the browser stored the response's cookies after the page left
        crashReload();
        await auth.restore();
        http.expectNone(REFRESH);
        http.expectNone(LOGOUT);
        expect(session.isAuthenticated()).toBe(false);
      },
    );

    it('after an interrupted sign-in only the earlier owner is resumed, by name', async () => {
      owned(OTHER_SID);
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();
      const restoring = auth.restore();
      await tick();
      const req = http.expectOne(REFRESH);
      expect(req.request.headers.get('X-Session-Id')).toBe(OTHER_SID);
      req.flush(sessionBody('resumed', customer, OTHER_SID));
      await restoring;
      expect(session.accessToken()).toBe('resumed');
    });

    it('an ordinary first sign-in still sends without delay', () => {
      auth.login('+8801812345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN); // synchronous: no await, no logout
      http.expectNone(LOGOUT);
    });
  });

  describe('R2 F02: work belongs to the authentication lifecycle that began it', () => {
    beforeEach(() => (csrfCookie = 'csrf-0'));

    it('a refresh inside its own lifecycle rotates the token and keeps the generation', async () => {
      signedIn('t1');
      const generation = session.generation();
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('t2'));
      expect(await refreshing).toBe('t2');
      expect(session.accessToken()).toBe('t2');
      expect(session.generation()).toBe(generation);
    });

    it('a refresh is dropped when the same account signed in again meanwhile', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const req = http.expectOne(REFRESH);

      session.clear();
      session.start('t-new', 900, customer); // a new lifecycle for the very same account
      req.flush(sessionBody('stale-refresh-token'));

      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t-new');
    });

    it('a refresh is dropped when the session was cleared meanwhile, and installs nothing', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const req = http.expectOne(REFRESH);
      session.clear();
      req.flush(sessionBody('stale-refresh-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
    });

    it("an older lifecycle's refresh failure does not clear the newer session", async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const req = http.expectOne(REFRESH);
      session.clear();
      session.start('t-new', 900, customer);
      const { body, opts } = refusal(401, 'X');
      req.flush(body, opts);
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t-new');
    });

    it('a refresh that resumes from the cookie does not overwrite a session that started meanwhile', async () => {
      owned();
      const refreshing = firstValueFrom(auth.refresh()); // nobody signed in: this is a resume
      await tick();
      const req = http.expectOne(REFRESH);
      session.start('t-direct', 900, customer);
      req.flush(sessionBody('resumed-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t-direct');
    });

    it('a resume that nobody overtook starts a session (a new generation)', async () => {
      owned();
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('resumed-token'));
      expect(await refreshing).toBe('resumed-token');
      expect(session.generation()).not.toBeNull();
    });

    it('a failing refresh in its own lifecycle still ends the session', async () => {
      signedIn('t1');
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const { body, opts } = refusal(401, 'X');
      http.expectOne(REFRESH).flush(body, opts);
      await expect(refreshing).rejects.toMatchObject({ status: 401 });
      expect(session.isAuthenticated()).toBe(false);
    });

    it('/auth/me updates the user of the sign-in that asked', async () => {
      session.start('t1', 900, customer);
      const reloaded = firstValueFrom(auth.reloadCurrentUser());
      http.expectOne(ME).flush({ ...customer, fullName: 'Nusrat Jahan' });
      expect((await reloaded).fullName).toBe('Nusrat Jahan');
      expect(session.user()?.fullName).toBe('Nusrat Jahan');
    });

    it('a late /auth/me for an earlier sign-in never overwrites the newer account', async () => {
      session.start('t1', 900, customer);
      const reloaded = firstValueFrom(auth.reloadCurrentUser());
      const req = http.expectOne(ME);

      session.clear();
      session.start('t-rahim', 900, otherCustomer);
      req.flush({ ...customer, fullName: 'Nusrat (late)' });

      await expect(reloaded).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.user()?.id).toBe('u2');
      expect(session.user()?.fullName).toBe('Rahim');
    });

    it('a late /auth/me for the same account in a newer sign-in is dropped as well', async () => {
      session.start('t1', 900, customer);
      const reloaded = firstValueFrom(auth.reloadCurrentUser());
      const req = http.expectOne(ME);
      session.clear();
      session.start('t-new', 900, customer);
      req.flush({ ...customer, fullName: 'Old Answer' });
      await expect(reloaded).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.user()?.fullName).toBe('Nusrat');
    });

    it('a /auth/me that lands after sign-out does not bring details back', async () => {
      session.start('t1', 900, customer);
      const reloaded = firstValueFrom(auth.reloadCurrentUser());
      const req = http.expectOne(ME);
      session.clear();
      req.flush(customer);
      await expect(reloaded).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a failing /auth/me is still an ordinary error', async () => {
      session.start('t1', 900, customer);
      const reloaded = firstValueFrom(auth.reloadCurrentUser());
      const { body, opts } = refusal(500, 'X');
      http.expectOne(ME).flush(body, opts);
      await expect(reloaded).rejects.toMatchObject({ status: 500 });
    });
  });

  describe('R2 F03: a pending challenge belongs to the cookie state it was issued under', () => {
    it('a verification is discarded, unsent, when another tab changed the cookie after the challenge', async () => {
      await challenged();
      csrfCookie = 'csrf-other-tab'; // another tab signed in
      const done = firstValueFrom(auth.verifyMfa('123456'));
      await expect(done).rejects.toBeInstanceOf(MfaChallengeObsoleteError);
      await tick();

      http.expectNone(VERIFY); // the code was never sent
      http.expectNone(LOGOUT); // and the other tab's session is untouched
      expect(auth.mfaChallengeExpiresAt()).toBeNull(); // the challenge is dropped
      expect(session.isAuthenticated()).toBe(false);
      expect(csrfCookie).toBe('csrf-other-tab');
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        NoPendingMfaChallengeError,
      );
    });

    it('a verification is discarded when another tab took ownership after the challenge', async () => {
      await challenged();
      owned(OTHER_SID);
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        MfaChallengeObsoleteError,
      );
      http.expectNone(VERIFY);
      http.expectNone(LOGOUT);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(owners().read()?.sessionId).toBe(OTHER_SID); // not ours to touch
    });

    it('is rechecked under the lock: a change while the proof waited for another writer', async () => {
      await challenged();
      const holder = locks.hold(); // another tab is writing cookies
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const settled = expect(verifying).rejects.toBeInstanceOf(MfaChallengeObsoleteError);
      await tick();
      http.expectNone(VERIFY);

      csrfCookie = 'csrf-written-by-other-tab';
      holder.release();
      await settled;
      await tick();
      http.expectNone(VERIFY);
      http.expectNone(LOGOUT);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
    });

    it('a challenge issued while a cookie was in the jar is still answerable while it is unchanged', async () => {
      csrfCookie = 'csrf-existing';
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      await done;
      await tick();

      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).flush(sessionBody('admin-token', admin));
      await verifying;
      expect(session.accessToken()).toBe('admin-token');
    });

    it('a proof that was already sent is not affected: only the recheck before sending applies', async () => {
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      csrfCookie = 'csrf-set-by-this-verify';
      verify.flush(sessionBody('admin-token', admin));
      await verifying;
      expect(session.accessToken()).toBe('admin-token');
    });
  });

  describe('R2-F02: an ambiguous outcome adopts nothing, ends nothing else, retries nothing', () => {
    it.each([0, 500, 502, 503, 504, 599])('login answered %i', async (status) => {
      owned(OTHER_SID);
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-maybe-landed';
      if (status === 0) {
        req.error(new ProgressEvent('error'));
      } else {
        req.flush({ title: 'x' }, { status, statusText: 'x' });
      }
      await expect(done).rejects.toMatchObject({ status });
      await tick();
      http.expectNone(LOGIN);
      http.expectNone(LOGOUT);
      expect(owners().read()?.sessionId).toBe(OTHER_SID);
      expect(locks.held()).toBe(false);
    });

    it.each([401, 403, 429])('a definitive %i refusal of a login or code', async (status) => {
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('000000'));
      const { body, opts } = refusal(status, 'X');
      http.expectOne(VERIFY).flush(body, opts);
      await expect(verifying).rejects.toMatchObject({ status });
      const login = firstValueFrom(auth.login('+8801712345678', 'wrong'));
      await tick();
      http.expectOne(LOGIN).flush(body, opts);
      await expect(login).rejects.toMatchObject({ status });
      http.expectNone(LOGOUT);
    });
  });

  describe('Web Locks', () => {
    it('login and verification take the refresh lock; a logout takes only its own session lock', async () => {
      const names: string[] = [];
      const navigatorLocks = (globalThis.navigator as Navigator).locks;
      const original = navigatorLocks.request.bind(navigatorLocks) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      vi.spyOn(navigatorLocks, 'request').mockImplementation(((...args: unknown[]) => {
        names.push(args[0] as string);
        return original(...args);
      }) as unknown as LockManager['request']);

      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      await done;
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      await tick();
      http.expectOne(VERIFY).flush(sessionBody('admin-token', admin));
      await verifying;
      csrfCookie = 'csrf-0';
      const loggingOut = firstValueFrom(auth.logout());
      logoutOf(SID).flush(null, noContent);
      await loggingOut;

      // The short storage-only lock is taken as well; what crosses the network is as before.
      expect(names).toContain(OWNER_LOCK);
      expect(names.filter((name) => name !== OWNER_LOCK)).toEqual([
        REFRESH_LOCK,
        REFRESH_LOCK,
        `bb-auth-logout:${SID}`,
      ]);
    });

    it('a login cancelled while it waits for the lock never sends the credentials', async () => {
      const holder = locks.hold(); // another tab's refresh holds the lock
      const login$ = auth.login('+8801712345678', 'a long password').subscribe({
        error: () => undefined,
      });
      await tick();
      http.expectNone(LOGIN);
      login$.unsubscribe();

      holder.release();
      await tick();
      http.expectNone(LOGIN);
      http.expectNone(LOGOUT);
    });

    it('a login queued behind another writer is sent only after it, so cookies never interleave', async () => {
      const holder = locks.hold();
      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      await tick();
      http.expectNone(LOGIN);
      holder.release();
      await tick();
      http.expectOne(LOGIN).flush(sessionBody('t3'));
      expect(await login).toEqual({ kind: 'signed-in' });
    });

    it('a cleanup logout does not keep the authentication lock held (no deadlock)', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      await tick();
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-late';
      req.flush(sessionBody('admin-token', admin)); // refused: ADMIN on password login
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      const cleanup = http.expectOne(LOGOUT);
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await tick();
      expect(locks.held()).toBe(false);
    });
  });
});
