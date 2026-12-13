import {
  HttpClient,
  HttpXsrfTokenExtractor,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { AuthSession } from './auth-session';
import { SessionOwnerStore } from './session-owner';
import { SID, installLocks, provideHttpClientRefreshTransport } from './refresh-transport.testing';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const authResponse = (token: string) => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
  sessionId: SID,
});
const unauthorized = { status: 401, statusText: 'Unauthorized' };
const problem401 = { title: 'Unauthorized', status: 401 };

/** Let the refresh's promise-based lock wrapper settle so its request is issued. */
const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('authInterceptor', () => {
  let client: HttpClient;
  let http: HttpTestingController;
  let session: AuthSession;
  let router: Router;
  let locks: ReturnType<typeof installLocks>;

  beforeEach(() => {
    localStorage.clear();
    locks = installLocks();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => 'csrf-1' } },
      ],
    });
    client = TestBed.inject(HttpClient);
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(AuthSession);
    router = TestBed.inject(Router);
    // A refresh is sent only for the session this browser records as its owner (ADR-0038).
    const owners = TestBed.inject(SessionOwnerStore);
    expect(owners.adopt(SID, user, owners.beginIntent()!)).toBe('adopted');
  });

  afterEach(() => {
    locks.uninstall();
    http.verify();
  });

  it('sends public catalogue requests in a browser that cannot authenticate (ADR-0038 section 11)', () => {
    locks.uninstall();
    client.get('/api/v1/products').subscribe();
    const req = http.expectOne('/api/v1/products');
    expect(req.request.headers.has('Authorization')).toBe(false);
  });

  it('never refreshes before the CSRF bootstrap, which a refresh itself asks for', () => {
    session.start('expired', 900, user, Date.now() - 900_000, SID);
    client.post('/api/v1/auth/csrf', null).subscribe();
    expect(http.expectOne('/api/v1/auth/csrf').request.headers.has('Authorization')).toBe(false);
  });

  it('adds the bearer token to API calls only', () => {
    session.start('t1', 900, user, Date.now(), SID);

    client.get('/api/v1/orders').subscribe();
    expect(http.expectOne('/api/v1/orders').request.headers.get('Authorization')).toBe('Bearer t1');

    client.get('https://cdn.example.com/x.json').subscribe();
    const external = http.expectOne('https://cdn.example.com/x.json');
    expect(external.request.headers.has('Authorization')).toBe(false);

    client.post('/api/v1/auth/login', {}).subscribe();
    expect(http.expectOne('/api/v1/auth/login').request.headers.has('Authorization')).toBe(false);
  });

  describe('F03: a request belongs to the session that sent it', () => {
    const rahim = { ...user, id: 'u2', fullName: 'Rahim' };

    it("does not replay a stale 401 with another account's token, refresh, or redirect", async () => {
      session.start('t-nusrat', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      const req = http.expectOne('/api/v1/orders');

      session.start('t-rahim', 900, rahim, Date.now(), SID); // logout + sign-in as someone else meanwhile
      req.flush(problem401, unauthorized);

      await expect(result).rejects.toMatchObject({ status: 401 });
      await tick();
      http.expectNone('/api/v1/orders');
      http.expectNone('/api/v1/auth/refresh');
      expect(navigate).not.toHaveBeenCalled();
      expect(session.accessToken()).toBe('t-rahim');
    });

    it('does not refresh or redirect when the session ended while the request was in flight', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      const req = http.expectOne('/api/v1/orders');

      session.clear();
      req.flush(problem401, unauthorized);

      await expect(result).rejects.toMatchObject({ status: 401 });
      await tick();
      http.expectNone('/api/v1/auth/refresh');
      expect(navigate).not.toHaveBeenCalled();
    });

    it('an obsolete refresh ends the retry quietly: no session clearing, no redirect', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const auth = TestBed.inject(AuthService);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
      await tick();
      const refresh = http.expectOne('/api/v1/auth/refresh');

      auth.cancelMfa(); // ownership moves on while the refresh is in flight
      refresh.flush(authResponse('stale'));

      await expect(result).rejects.toMatchObject({ status: 401 });
      http.expectNone('/api/v1/orders');
      expect(navigate).not.toHaveBeenCalled();
      expect(session.accessToken()).toBe('t1'); // untouched
    });

    it('a refresh that answers for a different account is never adopted or replayed with', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush({ ...authResponse('rahim-token'), user: rahim });

      await expect(result).rejects.toMatchObject({ status: 401 });
      http.expectNone('/api/v1/orders');
      expect(navigate).not.toHaveBeenCalled();
      expect(session.accessToken()).toBe('t1');
      expect(session.user()?.id).toBe('u1');
    });

    it('R2 F02: a stale 401 is not replayed after the SAME account signed out and in again', async () => {
      session.start('t-first', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      const req = http.expectOne('/api/v1/orders');

      session.clear();
      session.start('t-second', 900, user, Date.now(), SID); // same account id, a different sign-in
      req.flush(problem401, unauthorized);

      await expect(result).rejects.toMatchObject({ status: 401 });
      await tick();
      http.expectNone('/api/v1/orders'); // not replayed with the newer session's token
      http.expectNone('/api/v1/auth/refresh');
      expect(navigate).not.toHaveBeenCalled();
      expect(session.accessToken()).toBe('t-second');
    });

    it('R2 F02: a refresh outlived by a new sign-in of the same account ends quietly and clears nothing', async () => {
      session.start('t-first', 900, user, Date.now(), SID);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
      await tick();
      const refresh = http.expectOne('/api/v1/auth/refresh');

      session.clear();
      session.start('t-second', 900, user, Date.now(), SID); // a new lifecycle while the refresh is out
      refresh.flush(problem401, unauthorized);

      await expect(result).rejects.toMatchObject({ status: 401 });
      await tick();
      http.expectNone('/api/v1/orders');
      expect(navigate).not.toHaveBeenCalled();
      expect(session.accessToken()).toBe('t-second'); // the newer session is not cleared
    });

    it('R2 F02: a successful refresh in the same lifecycle is replayed (rotation keeps the generation)', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      const generation = session.generation();
      const result = firstValueFrom(client.get('/api/v1/orders'));
      http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush(authResponse('t2'));
      await tick();
      expect(session.generation()).toBe(generation);
      http.expectOne('/api/v1/orders').flush([]);
      expect(await result).toEqual([]);
    });

    it('still refreshes once and retries for the same account (customer behaviour preserved)', async () => {
      session.start('t1', 900, user, Date.now(), SID);
      const result = firstValueFrom(client.get('/api/v1/orders'));
      http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
      await tick();
      http.expectOne('/api/v1/auth/refresh').flush(authResponse('t2'));
      await tick();
      const retry = http.expectOne('/api/v1/orders');
      expect(retry.request.headers.get('Authorization')).toBe('Bearer t2');
      retry.flush([]);
      await result;
    });
  });

  it('never attaches a token to, nor refreshes and replays, an MFA verification (8C.1)', async () => {
    // Even with a session whose token is expired and a 401 answer: a one-time code is sent once.
    session.start('t1', 900, user, Date.now() - 2_000_000, SID);
    const result = firstValueFrom(
      client.post('/api/v1/auth/mfa/verify', { challengeToken: 'c', code: '123456' }),
    );
    const req = http.expectOne('/api/v1/auth/mfa/verify');
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({ title: 'Unauthorized', status: 401, code: 'INVALID_MFA_PROOF' }, unauthorized);

    await expect(result).rejects.toMatchObject({ status: 401 });
    await tick();
    http.expectNone('/api/v1/auth/refresh');
    http.expectNone('/api/v1/auth/mfa/verify');
    expect(session.isAuthenticated()).toBe(true);
  });

  it('sends anonymous requests unchanged and does not refresh on their 401', async () => {
    const result = firstValueFrom(client.get('/api/v1/orders'));
    const req = http.expectOne('/api/v1/orders');
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush(problem401, unauthorized);

    await expect(result).rejects.toMatchObject({ status: 401 });
    http.expectNone('/api/v1/auth/refresh');
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    session.start('old', 900, user, Date.now(), SID);
    const result = firstValueFrom(client.get('/api/v1/orders'));

    http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('new'));
    await tick();

    const retry = http.expectOne('/api/v1/orders');
    expect(retry.request.headers.get('Authorization')).toBe('Bearer new');
    retry.flush([]);
    expect(await result).toEqual([]);
  });

  it('concurrent 401s share a single refresh', async () => {
    session.start('old', 900, user, Date.now(), SID);
    const a = firstValueFrom(client.get('/api/v1/orders'));
    const b = firstValueFrom(client.get('/api/v1/auth/me'));

    http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
    http.expectOne('/api/v1/auth/me').flush(problem401, unauthorized);
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('new'));
    await tick();

    http.expectOne('/api/v1/orders').flush(['a']);
    http.expectOne('/api/v1/auth/me').flush(user);
    expect(await a).toEqual(['a']);
    expect(await b).toEqual(user);
  });

  it('a failed refresh ends the session and sends the user to log in', async () => {
    session.start('old', 900, user, Date.now(), SID);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const result = firstValueFrom(client.get('/api/v1/orders'));

    http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(problem401, unauthorized);

    await expect(result).rejects.toMatchObject({ status: 401 });
    expect(session.isAuthenticated()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/' } });
  });

  it('a retried request that fails again is not refreshed a second time', async () => {
    session.start('old', 900, user, Date.now(), SID);
    const result = firstValueFrom(client.get('/api/v1/orders'));

    http.expectOne('/api/v1/orders').flush(problem401, unauthorized);
    await tick();
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('new'));
    await tick();
    http.expectOne('/api/v1/orders').flush(problem401, unauthorized);

    await expect(result).rejects.toMatchObject({ status: 401 });
    http.expectNone('/api/v1/auth/refresh');
  });

  it('refreshes an expired token before sending', async () => {
    session.start('expired', 900, user, Date.now() - 900_000, SID);
    const result = firstValueFrom(client.get('/api/v1/orders'));
    await tick();

    http.expectNone('/api/v1/orders');
    http.expectOne('/api/v1/auth/refresh').flush(authResponse('fresh'));
    await tick();
    const req = http.expectOne('/api/v1/orders');
    expect(req.request.headers.get('Authorization')).toBe('Bearer fresh');
    req.flush([]);
    expect(await result).toEqual([]);
  });

  it('forwards non-401 errors untouched', async () => {
    session.start('t1', 900, user, Date.now(), SID);
    const result = firstValueFrom(client.get('/api/v1/orders'));
    http
      .expectOne('/api/v1/orders')
      .flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });

    await expect(result).rejects.toMatchObject({ status: 403 });
    http.expectNone('/api/v1/auth/refresh');
  });
});
