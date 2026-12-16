import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import {
  AuthAttemptSupersededError,
  RefreshRecoveryUnresolvedError,
  CsrfUnavailableError,
  UnsupportedBrowserError,
} from './auth-attempt';
import { AuthSession } from './auth-session';
import { withCrossTabLock } from './cross-tab-lock';
import { inFlightKey } from './refresh-recovery';
import {
  OTHER_SID,
  SID,
  installLocks,
  provideHttpClientRefreshTransport,
} from './refresh-transport.testing';
import {
  EPOCH_KEY,
  GENERATION_KEY,
  LOGOUT_KEY_PREFIX,
  OWNER_KEY,
  SessionOwnerStore,
} from './session-owner';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const authResponse = (token: string) => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
  sessionId: SID,
  revokedSessionIds: [] as string[],
  sweepComplete: true,
});

/** Let the promise-based lock wrapper settle so the refresh request is issued. */
const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('AuthService', () => {
  let auth: AuthService;
  let session: AuthSession;
  let http: HttpTestingController;
  let csrfCookie: string | null;
  let locks: ReturnType<typeof installLocks>;

  /** The session's rotation evidence cookie (ADR-0023), as the API's refresh response would store it. */
  const setRot = (value: string | null) => {
    document.cookie =
      value === null ? `bb_rot_${SID}=; Max-Age=0; path=/` : `bb_rot_${SID}=${value}; path=/`;
  };

  const owners = () => TestBed.inject(SessionOwnerStore);
  const storedOwner = () => JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null');
  const owned = (sessionId = SID) =>
    expect(owners().adopt(sessionId, user, owners().beginIntent()!)).toBe('adopted');
  const signedIn = (token: string, sessionId = SID) => {
    owned(sessionId);
    session.start(token, 900, user, Date.now(), sessionId);
  };

  beforeEach(() => {
    csrfCookie = 'csrf-1';
    setRot('csrf-1');
    localStorage.clear();
    locks = installLocks();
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    locks.uninstall();
    http.verify();
  });

  it('logs in and keeps the session in memory', async () => {
    csrfCookie = null; // a fresh browser
    const done = firstValueFrom(auth.login('+8801712345678', 'correct horse battery'));
    const req = http.expectOne('/api/v1/auth/login');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      identifier: '+8801712345678',
      password: 'correct horse battery',
    });
    req.flush(authResponse('t1'));
    await done;

    expect(session.accessToken()).toBe('t1');
    expect(session.user()?.fullName).toBe('Nusrat');
  });

  describe('login with expected ownership', () => {
    const attempt = () => ({
      owner: owners().read()?.sessionId ?? null,
      intent: owners().intent() ?? null,
      generation: owners().logoutGeneration() ?? null,
    });
    const login = (expected?: ReturnType<typeof attempt>) =>
      firstValueFrom(auth.login('+8801712345678', 'a long password', expected));

    it('signs in while the browser is held as expected', async () => {
      const done = login(attempt());
      await tick();
      http.expectOne('/api/v1/auth/login').flush(authResponse('t1'));
      await done;
      expect(session.accessToken()).toBe('t1');
    });

    it('sends nothing and records no intention once another sign-in has started', async () => {
      const expected = attempt();
      const theirs = owners().beginIntent();
      await expect(login(expected)).rejects.toBeInstanceOf(AuthAttemptSupersededError);
      http.expectNone('/api/v1/auth/login');
      expect(owners().intent()).toBe(theirs);
    });

    it('leaves an explicit sign-in free to replace whoever is there', async () => {
      owned(OTHER_SID);
      const done = login();
      await tick();
      http.expectOne('/api/v1/auth/login').flush(authResponse('t1'));
      await done;
      expect(storedOwner().sessionId).toBe(SID);
    });
  });

  it('registers, then logs in with the same credentials', async () => {
    csrfCookie = null; // a fresh browser
    const done = firstValueFrom(
      auth.register({ fullName: 'Nusrat', phone: '+8801712345678', password: 'p'.repeat(12) }),
    );
    http.expectOne('/api/v1/auth/register').flush(user, { status: 201, statusText: 'Created' });
    const login = http.expectOne('/api/v1/auth/login');
    expect(login.request.body).toEqual({ identifier: '+8801712345678', password: 'p'.repeat(12) });
    login.flush(authResponse('t1'));
    await done;
    expect(session.isAuthenticated()).toBe(true);
  });

  it('shares one refresh request between concurrent callers and sends the CSRF header', async () => {
    owned();
    const first = firstValueFrom(auth.refresh());
    const second = firstValueFrom(auth.refresh());
    await tick();

    const req = http.expectOne('/api/v1/auth/refresh');
    expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-1');
    expect(req.request.headers.get('X-Session-Id')).toBe(SID);
    req.flush(authResponse('t2'));

    expect(await first).toBe('t2');
    expect(await second).toBe('t2');
    expect(session.accessToken()).toBe('t2');

    // Once settled, the next refresh is a new request.
    const third = firstValueFrom(auth.refresh());
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('t3'));
    expect(await third).toBe('t3');
  });

  it('clears the session when the refresh is rejected', async () => {
    signedIn('stale');
    const result = firstValueFrom(auth.refresh());
    await tick();
    http
      .expectOne('/api/v1/auth/refresh')
      .flush(
        { title: 'Unauthorized', status: 401, code: 'INVALID_REFRESH_TOKEN' },
        { status: 401, statusText: 'Unauthorized' },
      );

    await expect(result).rejects.toBeTruthy();
    expect(session.isAuthenticated()).toBe(false);
    expect(storedOwner()).toBeNull();
  });

  it('restores a session only when this browser records an owner, whatever cookies exist', async () => {
    await auth.restore();
    http.expectNone('/api/v1/auth/refresh');

    owned();
    const restored = auth.restore();
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('t1'));
    await restored;
    expect(session.accessToken()).toBe('t1');
  });

  it('restore never fails: an expired cookie means anonymous', async () => {
    owned();
    const restored = auth.restore();
    await tick();
    http
      .expectOne('/api/v1/auth/refresh')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await expect(restored).resolves.toBeUndefined();
    expect(session.isAuthenticated()).toBe(false);
  });

  it('marks the refresh as in flight while it is sent and clears the marker after', async () => {
    owned();
    const result = firstValueFrom(auth.refresh());
    await tick();
    const req = http.expectOne('/api/v1/auth/refresh');
    expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
    req.flush(authResponse('t2'));
    await result;
    expect(localStorage.getItem(inFlightKey(SID))).toBeNull();
  });

  it('clears the marker when the refresh fails', async () => {
    owned();
    const result = firstValueFrom(auth.refresh());
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(null, { status: 401, statusText: 'Unauthorized' });
    await expect(result).rejects.toBeTruthy();
    expect(localStorage.getItem(inFlightKey(SID))).toBeNull();
  });

  it('keeps the marker when no response reached the page (aborted by an unload)', async () => {
    owned();
    const result = firstValueFrom(auth.refresh());
    await tick();
    http.expectOne('/api/v1/auth/refresh').error(new ProgressEvent('error'));
    await expect(result).rejects.toBeTruthy();
    expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
  });

  // A 5xx, from the API or from a gateway in front of it, does not say whether the rotation
  // committed. Sending the same cookie again could be read by the server as theft.
  it.each([500, 502, 503, 504])(
    'never sends a refresh again after a %i, and claims no server sign-out',
    async (status) => {
      signedIn('t1');
      const first = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush(null, { status, statusText: 'x' });
      await expect(first).rejects.toMatchObject({ status });
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
      expect(session.isAuthenticated()).toBe(true);

      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      http.expectNone('/api/v1/auth/refresh');
      http.expectNone('/api/v1/auth/logout');
      expect(session.isAuthenticated()).toBe(false);
      expect(storedOwner()).toBeNull();
      expect(owners().pendingLogouts()).toEqual([]);
      expect(auth.logoutStatus()).toBeNull();
    },
  );

  // The request was turned away without rotating, so the cookie is still good.
  it.each([403, 429])('clears the marker after a %i, a definite refusal', async (status) => {
    signedIn('t1');
    const result = firstValueFrom(auth.refresh());
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(null, { status, statusText: 'x' });
    await expect(result).rejects.toMatchObject({ status });
    expect(localStorage.getItem(inFlightKey(SID))).toBeNull();
  });

  // V36 (ADR-0023 amendment): the HttpOnly refresh cookie cannot be inspected, so a rotation
  // confirmation (new bb_rot value) never proves the browser holds the new refresh credential.
  describe('V36: an interrupted refresh fails closed, whatever the confirmation cookie says', () => {
    afterEach(() => {
      http.match(() => true); // an unanswered request must not leak into other tests
    });

    const interrupted = (age = 0) =>
      localStorage.setItem(inFlightKey(SID), JSON.stringify({ ts: Date.now() - age }));

    // new confirmation / missing confirmation / unchanged confirmation: the credential is unknowable.
    it.each([
      ['a new rotation confirmation arrived (new credential, or the spent one kept)', 'rot-new'],
      ['the confirmation is missing', null],
      ['the confirmation is unchanged', 'rot-old'],
    ])('%s: nothing is sent', async (_name, rot) => {
      signedIn('t1');
      setRot('rot-old');
      interrupted();
      setRot(rot);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      http.expectNone('/api/v1/auth/refresh');
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
    });

    it('sends nothing, ends the local session and keeps the marker', async () => {
      signedIn('t1');
      interrupted(6000);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      http.expectNone('/api/v1/auth/refresh');
      expect(session.isAuthenticated()).toBe(false);
      expect(storedOwner()).toBeNull();
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
    });

    it('does not claim server revocation: no logout request, no logout intention', async () => {
      signedIn('t1');
      interrupted();
      await expect(firstValueFrom(auth.refresh())).rejects.toBeTruthy();
      http.expectNone('/api/v1/auth/logout');
      expect(owners().hasLogoutIntent(SID)).toBe(false);
    });

    it('a restore with the interrupted marker stays anonymous and sends nothing', async () => {
      owned();
      interrupted();
      await auth.restore();
      http.expectNone('/api/v1/auth/refresh');
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a durable logout intention wins: the refresh is abandoned and the intention survives', async () => {
      signedIn('t1');
      owners().recordLogoutIntent(SID);
      interrupted();
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone('/api/v1/auth/refresh');
      expect(owners().hasLogoutIntent(SID)).toBe(true);
    });

    it('when the owner record is gone (another tab signed out or in) the obsolete refresh is abandoned, not failed closed', async () => {
      signedIn('t1');
      interrupted();
      owners().release(SID);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        AuthAttemptSupersededError,
      );
      http.expectNone('/api/v1/auth/refresh');
    });

    // V34 at service level: age never clears the marker; safety does not depend on the release.
    it.each([5100, 15_001, 60_000])('fails closed for a %i ms old marker', async (age) => {
      signedIn('t1');
      interrupted(age);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      http.expectNone('/api/v1/auth/refresh');
    });

    it('still fails closed on a reload when the owner release failed', async () => {
      signedIn('t1');
      vi.spyOn(owners(), 'release').mockImplementation(() => {
        throw new Error('storage');
      });
      interrupted(6000);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      expect(storedOwner()).not.toBeNull(); // the owner record is still there
      session.start('t1', 900, user, Date.now(), SID); // the reloaded page resumes it
      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      http.expectNone('/api/v1/auth/refresh');
    });

    it('a cookie that changes after the failure cannot resume the failed operation', async () => {
      signedIn('t1');
      interrupted(6000);
      await expect(firstValueFrom(auth.refresh())).rejects.toBeTruthy();
      csrfCookie = 'csrf-2';
      setRot('rot-2');
      await tick();
      http.expectNone('/api/v1/auth/refresh');
    });

    it('an unrelated CSRF bootstrap never sends the possibly spent cookie', async () => {
      signedIn('t1');
      interrupted();
      const outcome = expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
        RefreshRecoveryUnresolvedError,
      );
      csrfCookie = null;
      csrfCookie = 'csrf-bootstrap';
      await outcome;
      http.expectNone('/api/v1/auth/refresh');
      expect(localStorage.getItem(inFlightKey(SID))).not.toBeNull();
    });

    it("another session's marker does not block this session's refresh, and survives it", async () => {
      signedIn('t1');
      localStorage.setItem(inFlightKey(OTHER_SID), JSON.stringify({ ts: Date.now() }));
      const result = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush(authResponse('t2'));
      expect(await result).toBe('t2');
      expect(localStorage.getItem(inFlightKey(OTHER_SID))).not.toBeNull();
    });

    // V35: real newer ownership while the obsolete recovery is pending.
    describe('a newer owner appears while recovery is pending', () => {
      const NEWER = JSON.stringify({ ts: Date.now() + 1 });
      const newerState = [
        [
          'a different customer signs in',
          () => owners().adopt(OTHER_SID, { ...user, id: 'u2' }, owners().beginIntent()!),
        ],
        [
          'the same customer opens a new session family',
          () => owners().adopt(OTHER_SID, user, owners().beginIntent()!),
        ],
        ['a newer sign-in claim is pending', () => owners().beginIntent()],
        ['the logout generation changes', () => owners().advanceLogoutGeneration(null)],
      ] as const;
      it.each(newerState)('%s', async (_name, establish) => {
        signedIn('t1');
        owners().recordLogoutIntent('sid-gone'); // an earlier durable logout intention
        localStorage.setItem(inFlightKey(SID), NEWER);
        const result = firstValueFrom(auth.refresh());
        establish();
        const ownerBefore = localStorage.getItem(OWNER_KEY);
        const generationBefore = localStorage.getItem(GENERATION_KEY);
        // The check is synchronous now, so a late newer owner may be seen as superseded or as unresolved;
        // either way nothing is sent and the newer owner is untouched.
        const error: unknown = await result.catch((e: unknown) => e);
        expect(
          error instanceof AuthAttemptSupersededError ||
            error instanceof RefreshRecoveryUnresolvedError,
        ).toBe(true);
        http.expectNone('/api/v1/auth/refresh');
        http.expectNone('/api/v1/auth/logout');
        expect(localStorage.getItem(inFlightKey(SID))).toBe(NEWER);
        if (!_name.includes('logout generation')) {
          // A newer owner's record is never cleared or released. (After a logout-generation change the
          // unresolved path may release this obsolete session's own record: no newer owner exists.)
          expect(localStorage.getItem(OWNER_KEY)).toBe(ownerBefore);
          expect(localStorage.getItem(GENERATION_KEY)).toBe(generationBefore);
        }
        expect(owners().hasLogoutIntent('sid-gone')).toBe(true);
      });
    });

    it('an ordinary refresh without a marker is unchanged', async () => {
      signedIn('t1');
      const result = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush(authResponse('t2'));
      expect(await result).toBe('t2');
    });
  });

  it('clears the local session on logout even if the server call fails', async () => {
    signedIn('t1');
    const done = firstValueFrom(auth.logout(), { defaultValue: undefined });
    const req = http.expectOne('/api/v1/auth/logout');
    expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-1');
    req.flush('', { status: 500, statusText: 'Server Error' });
    await done;
    expect(session.isAuthenticated()).toBe(false);
  });

  /** A new page over the same storage. */
  const load = async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => csrfCookie } },
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
    await auth.restore();
    await tick();
  };
  const unanswered = () =>
    http
      .match('/api/v1/auth/logout')
      .forEach((request) => request.flush(null, { status: 503, statusText: 'x' }));

  it('a dismissed notice of an unconfirmed sign-out stays away while the sign-out stays pending', async () => {
    owners().recordLogoutIntent(SID);
    await load();
    expect(auth.logoutStatus()).toBe('earlier');
    unanswered();
    await tick();
    auth.acknowledgeLogoutNotice();

    await load();
    expect(auth.logoutStatus()).toBeNull();
    // Nothing is claimed or given up: the session stays blocked and is still sent.
    expect(owners().hasLogoutIntent(SID)).toBe(true);
    expect(owners().isLogoutConfirmed(SID)).toBe(false);
    const retried = http.match('/api/v1/auth/logout');
    expect(retried).toHaveLength(1);
    retried[0].flush(null, { status: 503, statusText: 'x' });
    await tick();

    // Another unconfirmed sign-out is still announced.
    owners().recordLogoutIntent(OTHER_SID);
    await load();
    expect(auth.logoutStatus()).toBe('earlier');
    http
      .match('/api/v1/auth/logout')
      .forEach((request) => request.flush(null, { status: 204, statusText: 'No Content' }));
    await tick();
    expect(owners().pendingLogouts()).toEqual([]);
    expect(Object.keys(localStorage).filter((key) => key.includes('logout-seen'))).toEqual([]);
  });

  it('a warning dismissed right after the failed sign-out is not shown again on the next load', async () => {
    signedIn('t1');
    const done = firstValueFrom(auth.logout());
    await tick();
    unanswered();
    await expect(done).resolves.toBe('unconfirmed');
    auth.acknowledgeLogoutNotice();

    await load();
    expect(auth.logoutStatus()).toBeNull();
    expect(owners().hasLogoutIntent(SID)).toBe(true);
    expect(owners().isLogoutConfirmed(SID)).toBe(false);
    expect(http.match('/api/v1/auth/logout')).toHaveLength(1);
  });

  // Dismissing "waiting for the server" says nothing about the failure that may follow.
  it('a notice dismissed while the sign-out is still pending is announced on the next load', async () => {
    signedIn('t1');
    const done = firstValueFrom(auth.logout());
    await tick();
    expect(auth.logoutStatus()).toBe('pending');
    auth.acknowledgeLogoutNotice();
    unanswered();
    await done;

    await load();
    expect(auth.logoutStatus()).toBe('earlier');
    unanswered();
  });

  describe('ADR-0038 session ownership (CP3-R1b.3a)', () => {
    const admin = { ...user, id: 'a1', role: 'ADMIN' as const };
    const challenge = { mfaRequired: true, challengeToken: 'challenge-secret', expiresIn: 300 };
    const noContent = { status: 204, statusText: 'No Content' };
    const LOGIN = '/api/v1/auth/login';
    const VERIFY = '/api/v1/auth/mfa/verify';
    const REFRESH = '/api/v1/auth/refresh';
    const LOGOUT = '/api/v1/auth/logout';
    const CSRF = '/api/v1/auth/csrf';

    async function signIn(body: object = authResponse('t1')): Promise<void> {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).flush(body);
      await done;
      await tick();
    }

    it('records the returned sessionId, and nothing secret, after a customer sign-in', async () => {
      await signIn();
      expect(storedOwner()).toEqual({
        sessionId: SID,
        userId: 'u1',
        role: 'CUSTOMER',
        epoch: expect.stringMatching(/^[0-9a-f-]{36}$/),
        generation: null,
      });
      expect(session.sessionId()).toBe(SID);
      const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      for (const secret of ['t1', 'a long password', 'csrf-1', '+8801712345678']) {
        expect(stored).not.toContain(`"${secret}"`);
      }
    });

    it('records nothing for a 202 challenge, then only the sessionId verification returns', async () => {
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      http.expectOne(LOGIN).flush(challenge, { status: 202, statusText: 'Accepted' });
      await done;
      await tick();
      expect(storedOwner()).toBeNull();
      expect(session.sessionId()).toBeNull();

      const verified = firstValueFrom(auth.verifyMfa('123456'));
      http.expectOne(VERIFY).flush({ ...authResponse('a'), user: admin, sessionId: OTHER_SID });
      await verified;
      expect(storedOwner()).toMatchObject({ sessionId: OTHER_SID, role: 'ADMIN' });
      expect(JSON.stringify({ ...localStorage })).not.toContain('challenge-secret');
    });

    it('a logout leaves at once under a held lock and names the session signed in when asked', async () => {
      signedIn('t1');
      const holder = locks.hold();
      const done = firstValueFrom(auth.logout());
      const req = http.expectOne(LOGOUT);
      owned(OTHER_SID); // another tab signs in while this logout is out

      expect(req.request.headers.get('X-Session-Id')).toBe(SID);
      req.flush(null, noContent);
      expect(await done).toBe('confirmed');
      expect(storedOwner().sessionId).toBe(OTHER_SID); // no cross-family effect
      holder.release();
    });

    it('a resume does not send, or adopt, once another session has become the owner', async () => {
      owned();
      const holder = locks.hold();
      const waiting = firstValueFrom(auth.refresh());
      const refused = expect(waiting).rejects.toBeTruthy();
      owned(OTHER_SID);
      holder.release();
      await refused;
      http.expectNone(REFRESH);

      const late = firstValueFrom(auth.refresh());
      await tick();
      const req = http.expectOne(REFRESH);
      expect(req.request.headers.get('X-Session-Id')).toBe(OTHER_SID);
      owned(SID); // ownership moves while the request is out
      req.flush({ ...authResponse('late'), sessionId: OTHER_SID });
      await expect(late).rejects.toBeTruthy();
      expect(session.isAuthenticated()).toBe(false);
    });

    it('drops a refresh answered for a different sessionId', async () => {
      signedIn('t1');
      const done = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(REFRESH).flush({ ...authResponse('t2'), sessionId: OTHER_SID });
      await expect(done).rejects.toBeTruthy();
      expect(session.accessToken()).toBe('t1');
      expect(session.sessionId()).toBe(SID);
    });

    it('bootstraps a missing CSRF cookie from the server and sends the new value', async () => {
      owned();
      csrfCookie = null;
      const done = firstValueFrom(auth.refresh());
      await tick();
      http.expectNone(REFRESH);
      const bootstrap = http.expectOne(CSRF);
      expect(bootstrap.request.method).toBe('POST');
      expect(session.isAuthenticated()).toBe(false); // the bootstrap signs nobody in
      csrfCookie = 'csrf-from-server';
      bootstrap.flush(null, noContent);
      await tick();
      const req = http.expectOne(REFRESH);
      expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-from-server');
      req.flush(authResponse('t2'));
      expect(await done).toBe('t2');
    });

    it.each([
      ['refused', 403],
      ['unanswered', 0],
      ['answered without setting a cookie', 204],
    ])('a bootstrap %s sends no refresh and keeps the ownership', async (_label, status) => {
      signedIn('t1');
      csrfCookie = null;
      const done = firstValueFrom(auth.refresh());
      await tick();
      const bootstrap = http.expectOne(CSRF);
      if (status === 0) {
        bootstrap.error(new ProgressEvent('error'));
      } else {
        bootstrap.flush(null, { status, statusText: 'x' });
      }
      await expect(done).rejects.toBeInstanceOf(CsrfUnavailableError);
      http.expectNone(REFRESH);
      expect(session.accessToken()).toBe('t1'); // its 403 is not a verdict on the session
      expect(storedOwner().sessionId).toBe(SID);
    });

    it('respects Retry-After: a throttled bootstrap is not asked again before it', async () => {
      owned();
      csrfCookie = null;
      const first = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(CSRF).flush(null, {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'Retry-After': '30' },
      });
      await expect(first).rejects.toBeInstanceOf(CsrfUnavailableError);
      await tick();

      await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(CsrfUnavailableError);
      http.expectNone(CSRF);

      const later = Date.now() + 31_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      const third = firstValueFrom(auth.refresh());
      await tick();
      http.expectOne(CSRF).flush(null, { status: 403, statusText: 'x' });
      await expect(third).rejects.toBeInstanceOf(CsrfUnavailableError);
    });

    it('a failed bootstrap does not confirm a logout', async () => {
      signedIn('t1');
      csrfCookie = null;
      const done = firstValueFrom(auth.logout(), { defaultValue: undefined });
      http.expectOne(CSRF).flush(null, { status: 403, statusText: 'x' });
      await done;
      http.expectNone(LOGOUT);
      expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toBeNull();
      expect(storedOwner()).toBeNull();
    });

    it.each(['not json', '{}', '{"sessionId":"x","userId":"u1","role":"CUSTOMER","epoch":1}'])(
      'does not restore from the invalid owner record %s',
      async (raw) => {
        localStorage.setItem(EPOCH_KEY, '1');
        localStorage.setItem(OWNER_KEY, raw);
        await auth.restore();
        http.expectNone(REFRESH);
        http.expectNone(CSRF);
      },
    );

    it('does not restore a session with a pending logout, even with its owner record present', async () => {
      owned();
      localStorage.setItem(LOGOUT_KEY_PREFIX + SID, '{}');
      await auth.restore();
      http.expectNone(REFRESH);
      http.expectOne(LOGOUT).flush(null, { status: 503, statusText: 'x' }); // startup retry
      await tick();
      expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toBeNull();
      expect(session.isAuthenticated()).toBe(false);
    });

    it('a sweep resolves only the intentions it confirms, complete or not', async () => {
      const unknown = '44444444-4444-4444-8444-444444444444';
      localStorage.setItem(LOGOUT_KEY_PREFIX + OTHER_SID, '{}');
      localStorage.setItem(LOGOUT_KEY_PREFIX + unknown, '{}');
      const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
      const retries = http.match(LOGOUT); // both are tried again, neither is waited for
      expect(retries).toHaveLength(2);
      http.expectOne(LOGIN).flush({
        ...authResponse('t1'),
        revokedSessionIds: [OTHER_SID],
        sweepComplete: false,
      });
      await done;
      retries.forEach((request) => request.flush(null, { status: 503, statusText: 'x' }));
      await tick();
      expect(localStorage.getItem(LOGOUT_KEY_PREFIX + OTHER_SID)).toBeNull();
      expect(localStorage.getItem(LOGOUT_KEY_PREFIX + unknown)).not.toBeNull();
      expect(session.sessionId()).toBe(SID);
    });

    describe('browser capability (ADR-0038 section 11)', () => {
      async function refusesEverything(): Promise<void> {
        await expect(firstValueFrom(auth.login('a@b.c', 'x'))).rejects.toBeInstanceOf(
          UnsupportedBrowserError,
        );
        await expect(
          firstValueFrom(
            auth.register({ fullName: 'N', phone: '+8801712345678', password: 'p'.repeat(12) }),
          ),
        ).rejects.toBeInstanceOf(UnsupportedBrowserError);
        await expect(firstValueFrom(auth.verifyMfa('123456'))).rejects.toBeInstanceOf(
          UnsupportedBrowserError,
        );
        await expect(firstValueFrom(auth.refresh())).rejects.toBeInstanceOf(
          UnsupportedBrowserError,
        );
        await expect(auth.restore()).resolves.toBeUndefined(); // public pages still start
        http.expectNone(() => true);
        expect(session.isAuthenticated()).toBe(false);
      }

      it('refuses authentication and restoration without Web Locks, sending nothing', async () => {
        owned();
        locks.uninstall();
        await refusesEverything();
      });

      it('refuses them when storage cannot be written', async () => {
        owned();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
        await refusesEverything();
      });

      it('does not use a session whose ownership could not be recorded, and ends it', async () => {
        const done = firstValueFrom(auth.login('+8801712345678', 'a long password'));
        const req = http.expectOne(LOGIN);
        const write = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
          this: Storage,
          key: string,
          value: string,
        ) {
          if (key === OWNER_KEY) {
            throw new DOMException('full', 'QuotaExceededError');
          }
          write.call(this, key, value);
        });
        req.flush(authResponse('t1'));
        await expect(done).rejects.toBeInstanceOf(UnsupportedBrowserError);
        expect(session.isAuthenticated()).toBe(false);
        await tick();
        const cleanup = http.expectOne(LOGOUT);
        expect(cleanup.request.headers.get('X-Session-Id')).toBe(SID);
        cleanup.flush(null, noContent);
      });
    });
  });
});

describe('withCrossTabLock', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks');
  });

  it('runs the work under the named Web Lock when available', async () => {
    const order: string[] = [];
    let tail: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        // Minimal exclusive lock: each request waits for the previous one to finish.
        request: (name: string, _options: LockOptions, callback: () => Promise<unknown>) => {
          order.push(`acquire ${name}`);
          const run = tail.then(callback);
          tail = run.catch(() => undefined);
          return run;
        },
      },
    });

    const slow = withCrossTabLock('bb-auth-refresh', async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('first done');
      return 1;
    });
    const fast = withCrossTabLock('bb-auth-refresh', async () => {
      order.push('second ran');
      return 2;
    });

    expect(await Promise.all([slow, fast])).toEqual([1, 2]);
    expect(order).toEqual([
      'acquire bb-auth-refresh',
      'acquire bb-auth-refresh',
      'first done',
      'second ran',
    ]);
  });

  it('runs nothing without Web Locks: there is no per-tab fallback', async () => {
    const work = vi.fn(async () => 'ok');
    await expect(withCrossTabLock('x', work)).rejects.toThrow('Web Locks');
    expect(work).not.toHaveBeenCalled();
  });
});
