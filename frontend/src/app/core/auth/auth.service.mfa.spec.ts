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
  PriorSessionNotEndedError,
  UnexpectedAuthResponseError,
} from './auth-attempt';
import { AuthService, REFRESH_LOCK } from './auth.service';
import { AuthSession } from './auth-session';
import { RECOVERY_BUDGET_MS } from './refresh-recovery';
import { provideHttpClientRefreshTransport } from './refresh-transport.testing';
import { UNCERTAIN_SESSION_KEY } from './uncertain-session-marker';

/**
 * 8C.1 authentication race matrix (R1). The review evidence's `authentication-race-matrix.md`
 * maps each row to a test here.
 *
 * A stale or refused response has two parts, and these tests keep them apart:
 *  - its BODY: must not reach the session or the pending challenge (asserted on `AuthSession`);
 *  - its Set-Cookie: the browser applies it regardless, so what the app can do is end the session
 *    it created (asserted as a `POST /auth/logout` carrying the CSRF header) and, if that fails,
 *    leave a non-secret marker so no later page adopts it.
 *
 * Web Locks do not exist in the test environment, so the default tests exercise the in-tab
 * fallback; the `Web Locks` block installs a FIFO stand-in for `navigator.locks`.
 */

const admin = { id: 'a1', fullName: 'Admin', phone: '+8801712345678', role: 'ADMIN' as const };
const customer = {
  id: 'u1',
  fullName: 'Nusrat',
  phone: '+8801812345678',
  role: 'CUSTOMER' as const,
};
const otherCustomer = { ...customer, id: 'u2', fullName: 'Rahim' };
const sessionBody = (token: string, who: typeof admin | typeof customer = customer) => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user: who,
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
const ME = '/api/v1/auth/me';

describe('AuthService: MFA login (8C.1 R1)', () => {
  let auth: AuthService;
  let session: AuthSession;
  let http: HttpTestingController;
  /** The readable XSRF-TOKEN cookie. A fresh browser has none. */
  let csrfCookie: string | null;
  /** Values the next reads return before falling back to `csrfCookie` (to model a newer writer). */
  let csrfReads: string[];

  function boot(): void {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        {
          provide: HttpXsrfTokenExtractor,
          useValue: { getToken: () => (csrfReads.length > 0 ? csrfReads.shift()! : csrfCookie) },
        },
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
    csrfReads = [];
    localStorage.clear();
    boot();
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  const markerSet = () => localStorage.getItem(UNCERTAIN_SESSION_KEY) !== null;
  const markerRecord = (): Record<string, unknown> | null =>
    JSON.parse(localStorage.getItem(UNCERTAIN_SESSION_KEY) ?? 'null');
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
      expect(markerSet()).toBe(false);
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
      ['a text body', 'not json{'],
    ])('a malformed 200 (%s) is refused and its cookies ended', async (_label, body) => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-malformed-200';
      req.flush(body as object, { status: 200, statusText: 'OK' });
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      expect(session.isAuthenticated()).toBe(false);
      expect(await answerLogouts()).toHaveLength(1);
    });

    it('a 200 whose body cannot be read (HttpClient reports status 200 as an error) is a success to the server: its cookies are ended', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-unparseable-200';
      req.error(new ProgressEvent('error'), { status: 200, statusText: 'OK' });
      await expect(done).rejects.toMatchObject({ status: 200 });

      expect(session.isAuthenticated()).toBe(false);
      const [cleanup, ...others] = await answerLogouts();
      expect(others).toHaveLength(0);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-from-unparseable-200');
    });

    it('a refused 202 sets no cookie: nothing to end', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).flush({ ...challengeBody(), accessToken: 'x' }, accepted);
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      http.expectNone(LOGOUT);
    });
  });

  describe('F02: a previous session is ended before new credentials are sent', () => {
    it('with a cookie-backed session, logs it out under the lock first and only then sends the credentials', async () => {
      session.start('old-token', 900, customer);
      csrfCookie = 'csrf-old';

      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const prior = http.expectOne(LOGOUT);
      expect(prior.request.headers.get('X-CSRF-Token')).toBe('csrf-old');
      http.expectNone(LOGIN); // not before the previous session is confirmed gone

      prior.flush(null, noContent);
      await tick();
      expect(session.isAuthenticated()).toBe(false); // local state cleared with it
      csrfCookie = null; // the logout response cleared the cookies
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      expect(await done).toMatchObject({ kind: 'mfa-required' });
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
    });

    it('with only a cookie (no local session) it is ended too', async () => {
      csrfCookie = 'csrf-old';
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      http.expectOne(LOGOUT).flush(null, noContent);
      await tick();
      csrfCookie = null;
      http.expectOne(LOGIN).flush(sessionBody('t1'));
      await done;
      expect(session.accessToken()).toBe('t1');
    });

    it.each([
      ['a network failure', undefined],
      ['a 403', 403],
      ['a 500', 500],
    ])(
      'fails closed on %s ending it: no credentials are sent, a marker is left',
      async (_l, status) => {
        session.start('old-token', 900, customer);
        csrfCookie = 'csrf-old';
        const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
        const prior = http.expectOne(LOGOUT);
        if (status === undefined) {
          prior.error(new ProgressEvent('error'));
        } else {
          prior.flush(null, { status, statusText: 'Refused' });
        }
        await expect(done).rejects.toBeInstanceOf(PriorSessionNotEndedError);
        await tick();
        http.expectNone(LOGIN);
        expect(session.accessToken()).toBe('old-token'); // not signed out locally if not ended
        expect(auth.mfaChallengeExpiresAt()).toBeNull();
        expect(markerSet()).toBe(true);
      },
    );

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

    it('a 503 keeps the challenge, but the retry waits for bounded reconciliation (5xx is ambiguous)', async () => {
      await challenged();
      vi.useFakeTimers();
      try {
        const done = firstValueFrom(auth.verifyMfa('000000'));
        const { body, opts } = refusal(503, 'MFA_UNAVAILABLE');
        http.expectOne(VERIFY).flush(body, opts);
        await expect(done).rejects.toMatchObject({ status: 503 });
        expect(auth.mfaChallengeExpiresAt()).not.toBeNull();
        expect(markerRecord()).toMatchObject({ kind: 'verify', phase: 'sent' });

        const again = firstValueFrom(auth.verifyMfa('123456')); // queued behind the reconciliation
        await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
        http.expectNone(VERIFY);
        await vi.advanceTimersByTimeAsync(300);
        http.expectNone(LOGOUT);
        http.expectOne(VERIFY).flush(sessionBody('admin-token', admin));
        await again;
        expect(session.isAuthenticated()).toBe(true);
      } finally {
        vi.useRealTimers();
      }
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
      // Unanswered, so not resolved at once: bounded recovery settles it (see "R2 final" below).
      expect(markerRecord()).toMatchObject({ kind: 'verify', phase: 'sent' });
    });

    it('a cut connection after the cookies changed ends that session, still never retrying the proof', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const req = http.expectOne(VERIFY);
      csrfCookie = 'csrf-landed'; // the browser applied a Set-Cookie before the failure
      req.error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();

      const logout = http.expectOne(LOGOUT);
      expect(logout.request.headers.get('X-CSRF-Token')).toBe('csrf-landed');
      logout.flush(null, noContent);
      await tick();
      http.expectNone(VERIFY);
      expect(session.isAuthenticated()).toBe(false);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(markerSet()).toBe(false);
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
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await tick();
      http.expectNone(LOGOUT); // the cookies are gone: the queued logout has nothing left to end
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
      const cleanup = http.expectOne(LOGOUT); // the slow one's session is ended first
      csrfCookie = null;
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
    it('a refresh overtaken by a login is dropped: no session, and no token is emitted', async () => {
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
      csrfCookie = 'csrf-0';
      session.start('t1', 900, customer);
      auth.logout().subscribe(); // holds the lock while its request is open
      const logoutReq = http.expectOne(LOGOUT);
      const refreshing = firstValueFrom(auth.refresh()); // queued behind the logout
      const settled = expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);

      auth.cancelMfa(); // ownership moves on while the refresh is still waiting
      csrfCookie = null;
      logoutReq.flush(null, noContent);
      await settled;
      await tick();
      http.expectNone(REFRESH);
    });

    it('refuses to refresh while a challenge is pending, and restore() does not refresh either', async () => {
      await challenged();
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      csrfCookie = 'csrf-0';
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
      session.start('t1', 900, customer);
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.cancelMfa(); // newer state begins
      session.start('newer-token', 900, otherCustomer);
      const { body, opts } = refusal(401, 'X');
      refreshReq.flush(body, opts);

      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('newer-token');
    });

    it('an obsolete refresh for another account is not adopted, and emits no token', async () => {
      session.start('t1', 900, customer);
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.cancelMfa();
      session.start('newer-token', 900, otherCustomer);
      refreshReq.flush(sessionBody('stale-token', customer));

      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('newer-token');
      expect(session.user()?.id).toBe('u2');
    });

    it('a refresh never switches accounts even when it is not obsolete', async () => {
      session.start('t1', 900, customer);
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('other-token', otherCustomer));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t1');
      expect(session.user()?.id).toBe('u1');
    });

    it('a refresh in flight when the person logs out cannot bring the session back', async () => {
      session.start('t1', 900, customer);
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const refreshReq = http.expectOne(REFRESH);

      auth.logout().subscribe();
      expect(session.isAuthenticated()).toBe(false); // cleared at once
      refreshReq.flush(sessionBody('late-refresh-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('an undisturbed refresh still installs its session', async () => {
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('t2'));
      expect(await refreshing).toBe('t2');
      expect(session.accessToken()).toBe('t2');
    });

    it('a later refresh starts its own request instead of joining an obsolete one', async () => {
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

  describe('F04: logout shares the cookie-writer lock', () => {
    it('logout clears the local session immediately, then ends the server session', async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      expect(session.isAuthenticated()).toBe(false);
      const req = http.expectOne(LOGOUT);
      expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-0');
      req.flush(null, noContent);
      await done;
      expect(markerSet()).toBe(false);
    });

    it('without Web Locks, a logout waits for the login in flight instead of interleaving with it', async () => {
      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const loginReq = http.expectOne(LOGIN);
      csrfCookie = 'csrf-0';
      const loggingOut = firstValueFrom(auth.logout());
      await tick();
      http.expectNone(LOGOUT);

      csrfCookie = 'csrf-from-login';
      loginReq.flush(sessionBody('t1'));
      await expect(login).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);

      await tick();
      const first = http.expectOne(LOGOUT); // the abandoned login's session
      first.flush(null, noContent);
      await tick();
      const second = http.expectOne(LOGOUT); // the person's own logout, after it
      second.flush(null, noContent);
      await loggingOut;
    });

    it('the logout that runs second reads the CSRF cookie only once it holds the lock', async () => {
      await challenged();
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      const verify = http.expectOne(VERIFY);
      csrfCookie = 'csrf-0';
      const loggingOut = firstValueFrom(auth.logout());

      csrfCookie = 'csrf-from-late-200';
      verify.flush(sessionBody('late-admin-token', admin));
      await expect(verifying).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      await tick();
      csrfCookie = 'csrf-after-cleanup';
      http.expectOne(LOGOUT).flush(null, noContent); // the cleanup
      await tick();
      const own = http.expectOne(LOGOUT);
      expect(own.request.headers.get('X-CSRF-Token')).toBe('csrf-after-cleanup');
      own.flush(null, noContent);
      await loggingOut;
    });

    it('a logout with no readable CSRF cookie has nothing to end and sends no request', async () => {
      session.start('t1', 900, customer);
      await firstValueFrom(auth.logout());
      http.expectNone(LOGOUT);
      expect(session.isAuthenticated()).toBe(false);
    });
  });

  describe('F05: uncertain cookie state is never silently adopted', () => {
    it('a failed cleanup leaves a non-secret marker; after a reload restore() ends the session instead of adopting it', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-refused';
      req.flush(sessionBody('admin-token', admin)); // refused (wrong role): its cookies are live
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' }); // cleanup fails
      await tick();

      expect(markerSet()).toBe(true);
      const record = JSON.parse(localStorage.getItem(UNCERTAIN_SESSION_KEY) ?? 'null');
      // Only these five non-secret fields, and the cookie value the page can read anyway.
      expect(Object.keys(record).sort()).toEqual(['id', 'kind', 'phase', 'ts', 'xsrf']);
      expect(record).toMatchObject({
        kind: 'cleanup',
        phase: 'failed',
        xsrf: 'csrf-from-refused',
      });
      expect(typeof record.ts).toBe('number');
      expect(JSON.stringify({ ...localStorage })).not.toContain('admin-token');
      expect(JSON.stringify({ ...localStorage })).not.toContain('a long password');

      reload();
      await Promise.all([
        auth.restore(), // csrf cookie still there, as after a real reload
        tick().then(() => {
          http.expectNone(REFRESH);
          const retry = http.expectOne(LOGOUT);
          expect(retry.request.headers.get('X-CSRF-Token')).toBe('csrf-from-refused');
          csrfCookie = null;
          retry.flush(null, noContent);
        }),
      ]);
      await tick();
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
    });

    it('if ending it fails again after the reload, it stays anonymous and the marker stays', async () => {
      localStorage.setItem(UNCERTAIN_SESSION_KEY, '{"ts":1}');
      csrfCookie = 'csrf-abandoned';
      const restoring = auth.restore();
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await restoring;
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(true);
    });

    it('with no readable CSRF cookie there is nothing to adopt or end: the marker is dropped', async () => {
      localStorage.setItem(UNCERTAIN_SESSION_KEY, '{"ts":1}');
      await auth.restore();
      http.expectNone(REFRESH);
      http.expectNone(LOGOUT);
      expect(markerSet()).toBe(false);
    });

    it('an unreadable 200 whose cleanup fails leaves the marker', async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-unparseable-200';
      req.error(new ProgressEvent('error'), { status: 200, statusText: 'OK' });
      await expect(done).rejects.toMatchObject({ status: 200 });
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await tick();
      expect(markerSet()).toBe(true);
    });

    it('an ambiguous network failure after the cookies changed, with a failed cleanup, leaves the marker', async () => {
      await challenged();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      const req = http.expectOne(VERIFY);
      csrfCookie = 'csrf-landed';
      req.error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await tick();
      expect(markerSet()).toBe(true);
      http.expectNone(VERIFY); // the proof was not retried
    });

    it('an ordinary logout whose request fails leaves the marker: a reload does not sign back in', async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await done;
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(true);

      reload();
      const restoring = auth.restore();
      await tick();
      http.expectNone(REFRESH);
      http.expectOne(LOGOUT).flush(null, noContent);
      await restoring;
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
    });

    it('while the marker is set, refresh() refuses and a sign-in ends the session first', async () => {
      localStorage.setItem(UNCERTAIN_SESSION_KEY, '{"ts":1}');
      csrfCookie = 'csrf-abandoned';
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone(REFRESH);

      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      await tick();
      csrfCookie = null; // the server's logout clears the cookies
      http.expectOne(LOGOUT).flush(null, noContent);
      await tick();
      // The abandoned session is ended; the sign-in is now the one request in doubt.
      const inFlight = JSON.parse(localStorage.getItem(UNCERTAIN_SESSION_KEY) ?? 'null');
      expect(inFlight).toMatchObject({ kind: 'login', phase: 'sent', xsrf: null });
      http.expectOne(LOGIN).flush(sessionBody('t1'));
      await login;
      expect(markerSet()).toBe(false); // accepted and owned: resolved
    });

    it("cleanup never ends a newer writer's session: a changed CSRF cookie is left alone", async () => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      // After the response: the cleanup sees the response's own cookie, then a newer writer's.
      csrfReads = ['csrf-landed-by-stale', 'csrf-written-by-newer'];
      req.flush(sessionBody('admin-token', admin));
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await tick();
      http.expectNone(LOGOUT);
      expect(markerSet()).toBe(false);
    });
  });

  describe('F06: the challenge deadline is rechecked immediately before sending', () => {
    it('a verification that waited for the lock past the deadline is never sent', async () => {
      await challenged();
      const locks = installLocks();
      try {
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
      } finally {
        locks.uninstall();
      }
    });
  });

  describe('R2 F01: a request that is interrupted leaves a record the next page acts on', () => {
    afterEach(() => vi.useRealTimers());

    it('the record exists while a sign-in is in flight and holds nothing secret', async () => {
      const login = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN);
      expect(markerRecord()).toMatchObject({ kind: 'login', phase: 'sent', xsrf: null });
      expect(JSON.stringify({ ...localStorage })).not.toContain('a long password');
      expect(JSON.stringify({ ...localStorage })).not.toContain('+8801712345678');

      void login.catch(() => undefined);
    });

    it('the record exists while a verification is in flight and holds no code or challenge', async () => {
      await challenged();
      expect(markerSet()).toBe(false); // the 202 was accepted and owned: resolved
      const verifying = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY);
      expect(markerRecord()).toMatchObject({ kind: 'verify', phase: 'sent', xsrf: null });
      const stored = JSON.stringify({ ...localStorage });
      expect(stored).not.toContain('123456');
      expect(stored).not.toContain('challenge-secret');
      void verifying.catch(() => undefined);
    });

    it.each([
      ['an accepted session (200)', 200, sessionBody('t1')],
      ['a challenge (202)', 202, challengeBody()],
    ])('is resolved once %s is accepted and owned', async (_l, status, body) => {
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      http.expectOne(LOGIN).flush(body, { status, statusText: 'x' });
      await done;
      expect(markerSet()).toBe(false);
    });

    it('is resolved by a definite HTTP refusal: no cookie was set', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'wrong'));
      const { body, opts } = refusal(401, 'INVALID_CREDENTIALS');
      http.expectOne(LOGIN).flush(body, opts);
      await expect(done).rejects.toMatchObject({ status: 401 });
      expect(markerSet()).toBe(false);
    });

    it('is NOT resolved at once by a network failure that left the cookie as it was', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      expect(markerRecord()).toMatchObject({ kind: 'login', phase: 'sent', xsrf: null });
    });

    it('stays when a network failure left a new cookie whose session could not be ended', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      req.error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await tick();
      expect(markerRecord()).toMatchObject({
        kind: 'cleanup',
        phase: 'failed',
        xsrf: 'csrf-landed',
      });
    });

    it('a sign-in interrupted by a reload: the session it created is ended, never adopted', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed'; // the browser stored the response's cookies after the page left
      crashReload();

      const restoring = auth.restore();
      await tick();
      http.expectNone(REFRESH);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-landed');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await restoring;

      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
      http.expectNone(REFRESH);
    });

    it('a verification interrupted by a reload is treated the same way', async () => {
      await challenged();
      auth.verifyMfa('123456').subscribe(ignoreErrors);
      http.expectOne(VERIFY);
      expect(markerRecord()).toMatchObject({ kind: 'verify' });
      csrfCookie = 'csrf-admin-landed';
      crashReload();

      const restoring = auth.restore();
      await tick();
      http.expectNone(REFRESH);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-admin-landed');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await restoring;
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
    });

    it('if the interrupted session cannot be ended, the page stays anonymous and the record stays', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();

      const restoring = auth.restore();
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await restoring;
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
      expect(markerRecord()).toMatchObject({ kind: 'cleanup', phase: 'failed' });
    });

    it('waits for the cookie within the budget; when nothing lands it is resolved, with no cookie to refresh from', async () => {
      vi.useFakeTimers();
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      crashReload();

      let done = false;
      const restoring = auth.restore().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
      expect(done).toBe(false); // still waiting for a cookie that may yet land
      expect(markerSet()).toBe(true);
      http.expectNone(REFRESH);
      http.expectNone(LOGOUT);

      await vi.advanceTimersByTimeAsync(300);
      await restoring;
      expect(markerSet()).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
      http.expectNone(REFRESH);
      http.expectNone(LOGOUT);
    });

    it('a cookie that lands during the wait ends the session it belongs to', async () => {
      vi.useFakeTimers();
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      crashReload();

      const restoring = auth.restore();
      await vi.advanceTimersByTimeAsync(1000);
      http.expectNone(LOGOUT);
      csrfCookie = 'csrf-late';
      await vi.advanceTimersByTimeAsync(150);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-late');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      await restoring;
      http.expectNone(REFRESH);
      expect(markerSet()).toBe(false);
    });

    it('the bounded wait never authorizes restoring a session the record still accounts for', async () => {
      vi.useFakeTimers();
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT); // the page goes away before the answer
      expect(markerRecord()).toMatchObject({ kind: 'logout', phase: 'sent', xsrf: 'csrf-0' });
      crashReload();

      let done = false;
      const restoring = auth.restore().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
      expect(done).toBe(false);
      http.expectNone(REFRESH);

      // The budget runs out with the cookie unchanged: the session is still live, so it is ended
      // again. It is never adopted, and if ending fails the page stays anonymous.
      await vi.advanceTimersByTimeAsync(300);
      const retry = http.expectOne(LOGOUT);
      expect(retry.request.headers.get('X-CSRF-Token')).toBe('csrf-0');
      retry.flush(null, { status: 403, statusText: 'Forbidden' });
      await vi.advanceTimersByTimeAsync(0);
      await restoring;
      http.expectNone(REFRESH);
      expect(session.isAuthenticated()).toBe(false);
      expect(markerRecord()).toMatchObject({ phase: 'failed', xsrf: 'csrf-0' });
    });

    it('a logout whose cookies were already cleared needs nothing more', async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT);
      csrfCookie = null; // the response's Set-Cookie landed after the page left
      crashReload();

      await auth.restore();
      http.expectNone(LOGOUT);
      http.expectNone(REFRESH);
      expect(markerSet()).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
    });

    it("a newer session in the jar is never ended by an older logout's record", async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT);
      csrfCookie = 'csrf-newer'; // another tab signed in after the logout
      crashReload();

      const restoring = auth.restore();
      await tick();
      http.expectNone(LOGOUT); // never terminated
      expect(markerSet()).toBe(false);
      http.expectOne(REFRESH).flush(sessionBody('t-newer')); // it is simply resumed
      await restoring;
      expect(session.accessToken()).toBe('t-newer');
    });

    it('a sign-in after an interrupted one ends that session first, once, then sends the credentials', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();

      const login = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectNone(LOGIN); // not before the abandoned session is ended
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-landed');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await tick();
      http.expectNone(LOGOUT); // ended once: no second prior-session logout
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      expect(await login).toMatchObject({ kind: 'mfa-required' });
      expect(markerSet()).toBe(false);
    });

    it('a sign-in whose abandoned session cannot be ended fails closed and sends no credentials', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();

      const login = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await expect(login).rejects.toBeInstanceOf(PriorSessionNotEndedError);
      http.expectNone(LOGIN);
      expect(markerRecord()).toMatchObject({ phase: 'failed' });
    });

    it('a logout after an interrupted request settles it and does not send a second logout', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();

      const loggingOut = firstValueFrom(auth.logout());
      await tick();
      const cleanup = http.expectOne(LOGOUT);
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await loggingOut;
      await tick();
      http.expectNone(LOGOUT);
      expect(markerSet()).toBe(false);
    });

    it('a logout whose settling failed does not hammer the server with another request', async () => {
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN);
      csrfCookie = 'csrf-landed';
      crashReload();

      const loggingOut = firstValueFrom(auth.logout());
      await tick();
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await loggingOut;
      await tick();
      http.expectNone(LOGOUT);
      expect(markerRecord()).toMatchObject({ phase: 'failed' });
    });

    it('an ordinary first sign-in (nothing unresolved, no cookie) still sends without delay', () => {
      auth.login('+8801812345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN); // synchronous: no await, no logout
      http.expectNone(LOGOUT);
    });
  });

  describe('R2 F02: work belongs to the authentication lifecycle that began it', () => {
    it('a refresh inside its own lifecycle rotates the token and keeps the generation', async () => {
      session.start('t1', 900, customer);
      const generation = session.generation();
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('t2'));
      expect(await refreshing).toBe('t2');
      expect(session.accessToken()).toBe('t2');
      expect(session.generation()).toBe(generation);
    });

    it('a refresh is dropped when the same account signed in again meanwhile', async () => {
      session.start('t1', 900, customer);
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
      session.start('t1', 900, customer);
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      const req = http.expectOne(REFRESH);
      session.clear();
      req.flush(sessionBody('stale-refresh-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.isAuthenticated()).toBe(false);
    });

    it("an older lifecycle's refresh failure does not clear the newer session", async () => {
      session.start('t1', 900, customer);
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
      const refreshing = firstValueFrom(auth.refresh()); // nobody signed in: this is a resume
      await tick();
      const req = http.expectOne(REFRESH);
      session.start('t-direct', 900, customer);
      req.flush(sessionBody('resumed-token'));
      await expect(refreshing).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      expect(session.accessToken()).toBe('t-direct');
    });

    it('a resume that nobody overtook starts a session (a new generation)', async () => {
      const refreshing = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush(sessionBody('resumed-token'));
      expect(await refreshing).toBe('resumed-token');
      expect(session.generation()).not.toBeNull();
    });

    it('a failing refresh in its own lifecycle still ends the session', async () => {
      session.start('t1', 900, customer);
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

    it('a verification is discarded when another tab left an unresolved record', async () => {
      await challenged();
      localStorage.setItem(
        UNCERTAIN_SESSION_KEY,
        JSON.stringify({ id: 'x', ts: Date.now(), kind: 'login', xsrf: null, phase: 'sent' }),
      );
      await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
        MfaChallengeObsoleteError,
      );
      http.expectNone(VERIFY);
      http.expectNone(LOGOUT);
      expect(auth.mfaChallengeExpiresAt()).toBeNull();
      expect(markerSet()).toBe(true); // not ours to resolve
    });

    it('is rechecked under the lock: a change while the proof waited for another writer', async () => {
      await challenged();
      const locks = installLocks();
      try {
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
      } finally {
        locks.uninstall();
      }
    });

    it('a challenge issued while a cookie was in the jar is still answerable while it is unchanged', async () => {
      csrfCookie = 'csrf-existing';
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      csrfCookie = null; // the prior session is ended first (D4)
      http.expectOne(LOGOUT).flush(null, noContent);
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
      expect(markerSet()).toBe(false);
    });
  });

  describe('R2 final: an unanswered request stays unresolved until bounded recovery settles it', () => {
    afterEach(() => vi.useRealTimers());

    it('a cookie that becomes visible within the budget after a network failure is ended', async () => {
      vi.useFakeTimers();
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 }); // the caller hears at once
      expect(markerRecord()).toMatchObject({ kind: 'login', phase: 'sent' });

      await vi.advanceTimersByTimeAsync(1000);
      http.expectNone(LOGOUT);
      expect(markerSet()).toBe(true);
      csrfCookie = 'csrf-late'; // the cookie shows up late
      await vi.advanceTimersByTimeAsync(150);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-late');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      expect(markerSet()).toBe(false);
      http.expectNone(LOGIN);
    });

    it('nothing visible within the budget: only then is the record resolved (verification too)', async () => {
      await challenged();
      vi.useFakeTimers();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).error(new ProgressEvent('error'));
      await expect(done).rejects.toMatchObject({ status: 0 });

      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
      expect(markerSet()).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      expect(markerSet()).toBe(false);
      http.expectNone(LOGOUT);
      http.expectNone(VERIFY); // the proof is never retried
    });

    it('a reload during that wait leaves the record for the next page, which ends a late cookie', async () => {
      vi.useFakeTimers();
      auth.login('+8801712345678', 'a long password').subscribe(ignoreErrors);
      http.expectOne(LOGIN).error(new ProgressEvent('error'));
      await vi.advanceTimersByTimeAsync(500);
      expect(markerRecord()).toMatchObject({ kind: 'login', phase: 'sent' });
      csrfCookie = 'csrf-landed';
      crashReload();

      const restoring = auth.restore();
      await vi.advanceTimersByTimeAsync(0);
      http.expectNone(REFRESH);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-landed');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      await restoring;
      expect(markerSet()).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a definite 4xx refusal of a logout is final at once (phase failed), unlike a network or 5xx failure', async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await done;
      expect(markerRecord()).toMatchObject({ kind: 'logout', phase: 'failed', xsrf: 'csrf-0' });
    });

    it('an unanswered logout stays "sent": it may still have cookie effects', async () => {
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      const done = firstValueFrom(auth.logout());
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await done;
      expect(markerRecord()).toMatchObject({ kind: 'logout', phase: 'sent', xsrf: 'csrf-0' });
    });

    it('a sign-in after an unanswered logout waits the budget, ends the still-live session, then sends', async () => {
      vi.useFakeTimers();
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await vi.advanceTimersByTimeAsync(0);

      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
      http.expectNone(LOGOUT); // still waiting for the cookie to change
      http.expectNone(LOGIN);

      await vi.advanceTimersByTimeAsync(300); // budget over, the cookie is still the live one
      const retry = http.expectOne(LOGOUT);
      expect(retry.request.headers.get('X-CSRF-Token')).toBe('csrf-0');
      csrfCookie = null;
      retry.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      http.expectNone(LOGOUT); // ended once
      http.expectOne(LOGIN).flush(sessionBody('t2'));
      await login;
      expect(session.accessToken()).toBe('t2');
      expect(markerSet()).toBe(false);
    });

    it('if the retry is refused, the sign-in fails closed and the record is final', async () => {
      vi.useFakeTimers();
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      await vi.advanceTimersByTimeAsync(0);

      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const settled = expect(login).rejects.toBeInstanceOf(PriorSessionNotEndedError);
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS + 100);
      http.expectOne(LOGOUT).flush(null, { status: 403, statusText: 'Forbidden' });
      await vi.advanceTimersByTimeAsync(0);
      await settled;
      http.expectNone(LOGIN);
      expect(markerRecord()).toMatchObject({ phase: 'failed', xsrf: 'csrf-0' });
    });
  });

  describe('R2-F02: every HTTP 5xx is an ambiguous outcome, never a definitive refusal', () => {
    afterEach(() => vi.useRealTimers());
    const serverError = (status: number) => ({ status, statusText: 'Server Error' });

    it('login 500 with an immediately changed cookie: the caller sees the 500, the session is ended', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-500';
      req.flush({ title: 'x' }, serverError(500));
      await expect(done).rejects.toMatchObject({ status: 500 });
      await tick();
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-from-500');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await tick();
      expect(markerSet()).toBe(false);
      http.expectNone(LOGIN); // credentials are never retried
    });

    it.each([502, 503, 504])(
      'login %i with a late cookie inside the budget ends that session',
      async (status) => {
        vi.useFakeTimers();
        const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
        http.expectOne(LOGIN).flush({ title: 'x' }, serverError(status));
        await expect(done).rejects.toMatchObject({ status });
        expect(markerRecord()).toMatchObject({ kind: 'login', phase: 'sent', xsrf: null });

        await vi.advanceTimersByTimeAsync(1000);
        http.expectNone(LOGOUT);
        csrfCookie = 'csrf-late';
        await vi.advanceTimersByTimeAsync(150);
        const cleanup = http.expectOne(LOGOUT);
        expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-late');
        csrfCookie = null;
        cleanup.flush(null, noContent);
        await vi.advanceTimersByTimeAsync(0);
        expect(markerSet()).toBe(false);
        http.expectNone(LOGIN);
      },
    );

    it.each([500, 599])(
      'verification %i with no cookie effect: unresolved for the whole budget, then resolved; proof never retried',
      async (status) => {
        await challenged();
        vi.useFakeTimers();
        const done = firstValueFrom(auth.verifyMfa('123456'));
        http.expectOne(VERIFY).flush({ title: 'x' }, serverError(status));
        await expect(done).rejects.toMatchObject({ status });

        await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
        expect(markerRecord()).toMatchObject({ kind: 'verify', phase: 'sent' });
        await vi.advanceTimersByTimeAsync(300);
        expect(markerSet()).toBe(false);
        http.expectNone(LOGOUT);
        http.expectNone(VERIFY);
      },
    );

    it('verification 504 with a late cookie inside the budget ends the admin session it may have made', async () => {
      await challenged();
      vi.useFakeTimers();
      const done = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).flush({ title: 'x' }, serverError(504));
      await expect(done).rejects.toMatchObject({ status: 504 });
      csrfCookie = 'csrf-admin-late';
      await vi.advanceTimersByTimeAsync(150);
      const cleanup = http.expectOne(LOGOUT);
      expect(cleanup.request.headers.get('X-CSRF-Token')).toBe('csrf-admin-late');
      csrfCookie = null;
      cleanup.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      expect(session.isAuthenticated()).toBe(false);
      expect(markerSet()).toBe(false);
    });

    it("a newer writer's cookie after a 502 is not ended", async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfReads = ['csrf-landed', 'csrf-written-by-newer'];
      req.flush({ title: 'x' }, serverError(502));
      await expect(done).rejects.toMatchObject({ status: 502 });
      await tick();
      http.expectNone(LOGOUT);
      expect(markerSet()).toBe(false);
    });

    it.each([500, 503])(
      'logout %i keeps the record unresolved (sent), not failed',
      async (status) => {
        session.start('t1', 900, customer);
        csrfCookie = 'csrf-0';
        const done = firstValueFrom(auth.logout());
        http.expectOne(LOGOUT).flush(null, serverError(status));
        await done;
        expect(markerRecord()).toMatchObject({ kind: 'logout', phase: 'sent', xsrf: 'csrf-0' });
      },
    );

    it('a cleanup logout answered 502 keeps its record; a reload recovers it after the budget', async () => {
      vi.useFakeTimers();
      const done = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      const req = http.expectOne(LOGIN);
      csrfCookie = 'csrf-from-refused';
      req.flush(sessionBody('admin-token', admin)); // refused (wrong role): its cookies are live
      await expect(done).rejects.toBeInstanceOf(UnexpectedAuthResponseError);
      await vi.advanceTimersByTimeAsync(0);
      http.expectOne(LOGOUT).flush(null, serverError(502));
      await vi.advanceTimersByTimeAsync(0);
      expect(markerRecord()).toMatchObject({
        kind: 'cleanup',
        phase: 'sent',
        xsrf: 'csrf-from-refused',
      });
      crashReload();

      const restoring = auth.restore();
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS + 100);
      http.expectNone(REFRESH);
      const retry = http.expectOne(LOGOUT);
      expect(retry.request.headers.get('X-CSRF-Token')).toBe('csrf-from-refused');
      csrfCookie = null;
      retry.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      await restoring;
      expect(markerSet()).toBe(false);
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a sign-in after a 503 logout sends no credentials until the prior session is reconciled', async () => {
      vi.useFakeTimers();
      session.start('t1', 900, customer);
      csrfCookie = 'csrf-0';
      auth.logout().subscribe(ignoreErrors);
      http.expectOne(LOGOUT).flush(null, serverError(503));
      await vi.advanceTimersByTimeAsync(0);

      const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 200);
      http.expectNone(LOGIN);
      http.expectNone(LOGOUT);
      await vi.advanceTimersByTimeAsync(300);
      const retry = http.expectOne(LOGOUT);
      http.expectNone(LOGIN);
      csrfCookie = null;
      retry.flush(null, noContent);
      await vi.advanceTimersByTimeAsync(0);
      http.expectOne(LOGIN).flush(sessionBody('t2'));
      await login;
      expect(markerSet()).toBe(false);
    });

    it.each([
      [403, 'failed'],
      [504, 'sent'],
    ])(
      'if reconciliation is refused (%i) the sign-in fails closed and the record is %s',
      async (status, phase) => {
        vi.useFakeTimers();
        session.start('t1', 900, customer);
        csrfCookie = 'csrf-0';
        auth.logout().subscribe(ignoreErrors);
        http.expectOne(LOGOUT).flush(null, serverError(503));
        await vi.advanceTimersByTimeAsync(0);

        const login = firstValueFrom(auth.login('+8801812345678', 'a long password'));
        const settled = expect(login).rejects.toBeInstanceOf(PriorSessionNotEndedError);
        await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS + 100);
        http.expectOne(LOGOUT).flush(null, { status, statusText: 'x' });
        await vi.advanceTimersByTimeAsync(0);
        await settled;
        http.expectNone(LOGIN);
        expect(markerRecord()).toMatchObject({ phase, xsrf: 'csrf-0' });
      },
    );

    it.each([401, 403, 429])(
      'a definitive %i refusal of a login is final at once: no wait, no cleanup',
      async (status) => {
        const done = firstValueFrom(auth.login('+8801712345678', 'wrong'));
        const { body, opts } = refusal(status, 'X');
        http.expectOne(LOGIN).flush(body, opts);
        await expect(done).rejects.toMatchObject({ status });
        expect(markerSet()).toBe(false);
        http.expectNone(LOGOUT);
      },
    );

    it.each([401, 403, 429])(
      'a definitive %i refusal of a verification is final at once',
      async (status) => {
        await challenged();
        const done = firstValueFrom(auth.verifyMfa('000000'));
        const { body, opts } = refusal(status, 'X');
        http.expectOne(VERIFY).flush(body, opts);
        await expect(done).rejects.toMatchObject({ status });
        expect(markerSet()).toBe(false);
        http.expectNone(LOGOUT);
      },
    );
  });

  describe('Web Locks', () => {
    let locks: ReturnType<typeof installLocks>;
    beforeEach(() => {
      locks = installLocks();
    });
    afterEach(() => locks.uninstall());

    it('login, verification and logout all run under the refresh lock, one at a time', async () => {
      const names: string[] = [];
      const navigatorLocks = (globalThis.navigator as Navigator).locks;
      const original = navigatorLocks.request.bind(navigatorLocks);
      vi.spyOn(navigatorLocks, 'request').mockImplementation(((
        name: string,
        callback: () => Promise<unknown>,
      ) => {
        names.push(name);
        return original(name, callback);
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
      await tick();
      http.expectOne(LOGOUT).flush(null, noContent);
      await loggingOut;

      expect(names).toEqual([REFRESH_LOCK, REFRESH_LOCK, REFRESH_LOCK]);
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

    it('the cleanup logout inside a held lock does not wait for the lock again (no deadlock)', async () => {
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
      expect(locks.held()).toBe(false); // released after the cleanup finished
    });

    it('ending the prior session inside the lock completes before the credentials are sent', async () => {
      session.start('old-token', 900, customer);
      csrfCookie = 'csrf-old';
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      await tick();
      http.expectOne(LOGOUT).flush(null, noContent);
      csrfCookie = null;
      await tick();
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      expect(await done).toMatchObject({ kind: 'mfa-required' });
    });
  });
});

/** A FIFO stand-in for `navigator.locks`: one holder at a time, in request order. */
function installLocks() {
  const queue: { run: () => Promise<unknown> }[] = [];
  let holding = false;
  const pump = async (): Promise<void> => {
    if (holding) return;
    const next = queue.shift();
    if (!next) return;
    holding = true;
    try {
      await next.run();
    } catch {
      // The caller's promise carries the failure.
    }
    holding = false;
    void pump();
  };
  const request = (_name: string, callback: () => Promise<unknown>) =>
    new Promise((resolve, reject) => {
      queue.push({ run: () => callback().then(resolve, reject) });
      void pump();
    });
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: { request },
    configurable: true,
  });
  return {
    /** Another tab takes the lock until `release()`. */
    hold() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      void request('bb-auth-refresh', () => released);
      return { release };
    },
    held: () => holding,
    uninstall() {
      Reflect.deleteProperty(globalThis.navigator, 'locks');
    },
  };
}
