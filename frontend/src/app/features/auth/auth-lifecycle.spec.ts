import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';
import { OTHER_SID, SID, installLocks } from '../../core/auth/refresh-transport.testing';
import { SessionOwnerStore } from '../../core/auth/session-owner';
import { LoginPage } from './login-page';
import { RegisterPage } from './register-page';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const session = {
  accessToken: 't1',
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
  sessionId: SID,
  revokedSessionIds: [] as string[],
  sweepComplete: true,
};
const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const VERIFY = '/api/v1/auth/mfa/verify';
const UNCONFIRMED = 'We could not confirm whether your account was created.';
const CREATED = 'Your account was created';
const REJECTED = 'That code was not accepted. Wait for the next code, or start again.';

describe('auth page privacy and outcomes', () => {
  let http: HttpTestingController;
  let navigate: MockInstance<Router['navigateByUrl']>;
  let locks: ReturnType<typeof installLocks>;
  let csrf: string | null;

  beforeEach(() => {
    csrf = null;
    locks = installLocks();
    localStorage.clear();
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => csrf } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    locks.uninstall();
    localStorage.clear();
    sessionStorage.clear();
    http.verify();
  });

  const fakeTimers = () =>
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    });

  const rootOf = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
  const input = (fixture: ComponentFixture<unknown>, id: string) =>
    rootOf(fixture).querySelector<HTMLInputElement>(`#${id}`);
  const values = (fixture: ComponentFixture<unknown>) =>
    [...rootOf(fixture).querySelectorAll('input')].map((i) => i.value).join('');
  const alert = (fixture: ComponentFixture<unknown>) =>
    rootOf(fixture).querySelector('[role="alert"]')?.textContent ?? '';

  function type(fixture: ComponentFixture<unknown>, id: string, value: string): void {
    const field = input(fixture, id)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }
  const submit = (fixture: ComponentFixture<unknown>) =>
    rootOf(fixture).querySelector('form')!.dispatchEvent(new Event('submit'));

  async function settle(fixture: ComponentFixture<unknown>, milliseconds = 0): Promise<void> {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(milliseconds);
    } else {
      await fixture.whenStable();
    }
    fixture.detectChanges();
  }

  async function loginPage() {
    const fixture = TestBed.createComponent(LoginPage);
    await fixture.whenStable();
    type(fixture, 'identifier', 'nusrat@example.com');
    type(fixture, 'password', 'correct horse battery');
    return fixture;
  }

  async function registerPage() {
    const fixture = TestBed.createComponent(RegisterPage);
    await fixture.whenStable();
    type(fixture, 'fullName', 'Nusrat Jahan');
    type(fixture, 'phone', '01712345678');
    type(fixture, 'email', 'nusrat@example.com');
    type(fixture, 'password', 'correct horse battery');
    type(fixture, 'confirmPassword', 'correct horse battery');
    return fixture;
  }

  async function verificationStep() {
    const fixture = await loginPage();
    submit(fixture);
    http
      .expectOne(LOGIN)
      .flush(
        { mfaRequired: true, challengeToken: 'challenge-1', expiresIn: 300 },
        { status: 202, statusText: 'Accepted' },
      );
    await settle(fixture);
    return fixture;
  }

  function otherTabSignsIn(): void {
    const owners = TestBed.inject(SessionOwnerStore);
    owners.adopt(OTHER_SID, { ...user, id: 'u2' }, owners.beginIntent()!);
    window.dispatchEvent(new StorageEvent('storage', { key: 'bb.auth.owner' }));
  }

  /** The answer arrives after all: it is not installed, and the session it opened is ended. */
  async function answerLate(request: TestRequest, fixture: ComponentFixture<unknown>) {
    request.flush(session);
    await new Promise((resolve) => setTimeout(resolve));
    http.expectOne('/api/v1/auth/logout').flush(null, { status: 204, statusText: 'No Content' });
    await settle(fixture);
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  }

  describe('V31 sensitive input', () => {
    for (const [name, page] of [
      ['login', loginPage],
      ['registration', registerPage],
    ] as const) {
      it(`empties the ${name} form as the page is hidden, before it can be cached`, async () => {
        const fixture = await page();
        window.dispatchEvent(new Event('pagehide'));
        expect(values(fixture)).toBe('');
      });

      it(`empties the ${name} form when another tab takes ownership`, async () => {
        const fixture = await page();
        otherTabSignsIn();
        expect(values(fixture)).toBe('');
      });

      it(`keeps ${name} typing across unrelated storage changes`, async () => {
        const fixture = await page();
        window.dispatchEvent(new StorageEvent('storage', { key: 'bb.cart' }));
        expect(input(fixture, 'password')!.value).toBe('correct horse battery');
      });
    }

    it('drops the code and the challenge as the verification step is hidden', async () => {
      const fixture = await verificationStep();
      type(fixture, 'code', '012345');
      window.dispatchEvent(new Event('pagehide'));
      expect(input(fixture, 'code')).toBeNull();
      expect(values(fixture)).toBe('');
      expect(rootOf(fixture).textContent).not.toContain("Verify it's you");
    });

    it('leaves the verification step when another tab takes ownership', async () => {
      const fixture = await verificationStep();
      otherTabSignsIn();
      await settle(fixture);
      expect(input(fixture, 'code')).toBeNull();
      expect(alert(fixture)).toContain('Your sign-in session changed.');
    });

    it('cancels a login in flight when hidden: nothing is installed or navigated', async () => {
      csrf = 'csrf-1';
      const fixture = await loginPage();
      submit(fixture);
      const request = http.expectOne(LOGIN);
      window.dispatchEvent(new Event('pagehide'));
      expect(values(fixture)).toBe('');
      await answerLate(request, fixture);
    });
  });

  describe('V21 registration outcome', () => {
    it('gives up after the request deadline without claiming an outcome or retrying', async () => {
      const fixture = await registerPage();
      fakeTimers();
      submit(fixture);
      submit(fixture);
      const request = http.expectOne(REGISTER);
      await settle(fixture, 15_000);
      expect(request.cancelled).toBe(true);
      expect(alert(fixture)).toContain(UNCONFIRMED);
      expect(rootOf(fixture).querySelector<HTMLButtonElement>('button')!.disabled).toBe(false);
      await settle(fixture, 60_000);
      http.expectNone(REGISTER);
      http.expectNone(LOGIN);
      expect(navigate).not.toHaveBeenCalled();
    });

    for (const status of [0, 408, 500, 503]) {
      it(`treats status ${status} as an unknown outcome`, async () => {
        const fixture = await registerPage();
        submit(fixture);
        http.expectOne(REGISTER).flush('secret detail', { status, statusText: 'x' });
        await settle(fixture);
        expect(alert(fixture)).toContain(UNCONFIRMED);
        expect(alert(fixture)).not.toContain('secret detail');
      });
    }

    it('shows a definitive rejection as the server explains it', async () => {
      const fixture = await registerPage();
      submit(fixture);
      http.expectOne(REGISTER).flush(
        {
          title: 'Conflict',
          status: 409,
          code: 'ACCOUNT_EXISTS',
          detail: 'An account already exists.',
        },
        { status: 409, statusText: 'Conflict' },
      );
      await settle(fixture);
      expect(alert(fixture)).toContain('An account already exists.');
      expect(alert(fixture)).not.toContain(UNCONFIRMED);
    });

    for (const event of ['destruction', 'pagehide'] as const) {
      it(`does not sign in on a response after ${event}`, async () => {
        const fixture = await registerPage();
        submit(fixture);
        const request = http.expectOne(REGISTER);
        if (event === 'destruction') {
          fixture.destroy();
        } else {
          window.dispatchEvent(new Event('pagehide'));
          fixture.detectChanges();
          expect(alert(fixture)).toContain(UNCONFIRMED);
          expect(values(fixture)).toBe('');
        }
        expect(request.cancelled).toBe(true);
        http.expectNone(LOGIN);
        expect(navigate).not.toHaveBeenCalled();
      });
    }

    it('cancels the following sign-in when the page is left', async () => {
      csrf = 'csrf-1';
      const fixture = await registerPage();
      submit(fixture);
      http.expectOne(REGISTER).flush(user, { status: 201, statusText: 'Created' });
      const request = http.expectOne(LOGIN);
      fixture.destroy();
      request.flush(session);
      await new Promise((resolve) => setTimeout(resolve));
      http.expectOne('/api/v1/auth/logout').flush(null, { status: 204, statusText: 'No Content' });
      expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('offers a manual continuation when the next page cannot be opened', async () => {
      navigate.mockRejectedValue(new Error('chunk'));
      const fixture = await registerPage();
      submit(fixture);
      http.expectOne(REGISTER).flush(user, { status: 201, statusText: 'Created' });
      http.expectOne(LOGIN).flush(session);
      await settle(fixture);
      await settle(fixture);
      expect(rootOf(fixture).textContent).toContain('Continue');
      expect(rootOf(fixture).querySelector('form')).toBeNull();
    });
  });

  it('does not call a completed sign-in unfinished when hidden while the next page loads', async () => {
    navigate.mockReturnValue(new Promise<boolean>(() => undefined));
    const fixture = await registerPage();
    submit(fixture);
    http.expectOne(REGISTER).flush(user, { status: 201, statusText: 'Created' });
    http.expectOne(LOGIN).flush(session);
    await settle(fixture);
    window.dispatchEvent(new Event('pagehide'));
    fixture.detectChanges();
    expect(rootOf(fixture).textContent).not.toContain('did not complete');
    expect(values(fixture)).toBe('');
  });

  describe('V33 ownership replaced while registering', () => {
    const owners = () => TestBed.inject(SessionOwnerStore);
    const created = { status: 201, statusText: 'Created' };

    /** Another tab establishes a session; a storage event is delivered only when asked. */
    function replaceOwner(userId: string, event: boolean): void {
      owners().adopt(OTHER_SID, { ...user, id: userId }, owners().beginIntent()!);
      if (event) {
        window.dispatchEvent(new StorageEvent('storage', { key: 'bb.auth.owner' }));
      }
    }

    async function pending() {
      csrf = 'csrf-1';
      const fixture = await registerPage();
      submit(fixture);
      return { fixture, request: http.expectOne(REGISTER) };
    }

    function expectUntouched(fixture: ComponentFixture<unknown>): void {
      http.expectNone(REGISTER);
      http.expectNone(LOGIN);
      expect(navigate).not.toHaveBeenCalled();
      expect(owners().read()?.sessionId).toBe(OTHER_SID);
      expect(values(fixture)).toBe('');
      expect(rootOf(fixture).textContent).not.toContain('Creating account');
    }

    for (const [who, userId] of [
      ['another customer', 'u2'],
      ['the same customer in a new session', 'u1'],
    ] as const) {
      for (const event of [true, false]) {
        const delivery = event ? 'with' : 'without';
        it(`does not sign in over ${who}, ${delivery} a storage event`, async () => {
          const { fixture, request } = await pending();
          replaceOwner(userId, event);
          if (!request.cancelled) {
            request.flush(user, created);
          }
          await settle(fixture);
          expectUntouched(fixture);
          expect(alert(fixture)).toContain(event ? UNCONFIRMED : CREATED);
        });
      }
    }

    it('does not overtake a sign-in another tab has only started', async () => {
      const { fixture, request } = await pending();
      const theirs = owners().beginIntent();
      request.flush(user, created);
      await settle(fixture);
      http.expectNone(LOGIN);
      expect(owners().intent()).toBe(theirs);
      expect(alert(fixture)).toContain(CREATED);
    });

    it('discards a late rejection without showing it', async () => {
      const { fixture, request } = await pending();
      replaceOwner('u2', false);
      request.flush(
        { title: 'Conflict', status: 409, code: 'ACCOUNT_EXISTS', detail: 'obsolete detail' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle(fixture);
      expectUntouched(fixture);
      expect(alert(fixture)).not.toContain('obsolete detail');
      expect(alert(fixture)).toContain(UNCONFIRMED);
    });

    it('still honours a logout made while the account was being created', async () => {
      const { fixture, request } = await pending();
      owners().advanceLogoutGeneration(null);
      request.flush(user, created);
      await settle(fixture);
      http.expectNone(LOGIN);
      expect(alert(fixture)).toContain(CREATED);
    });

    for (const [name, answer, status] of [
      ['session', session, { status: 200, statusText: 'OK' }],
      [
        'challenge',
        { mfaRequired: true, challengeToken: 'challenge-1', expiresIn: 300 },
        { status: 202, statusText: 'Accepted' },
      ],
    ] as const) {
      it(`drops a late ${name} when ownership changes during the sign-in`, async () => {
        const { fixture, request } = await pending();
        request.flush(user, created);
        const signIn = http.expectOne(LOGIN);
        replaceOwner('u2', true);
        await settle(fixture);
        expect(alert(fixture)).toContain(CREATED);
        signIn.flush(answer, status);
        await new Promise((resolve) => setTimeout(resolve));
        http
          .match('/api/v1/auth/logout')
          .forEach((r) => r.flush(null, { status: 204, statusText: 'No Content' }));
        await settle(fixture);
        expectUntouched(fixture);
        expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
        expect(TestBed.inject(AuthService).mfaChallengeExpiresAt()).toBeNull();
      });
    }

    describe('between the page check and the sign-in claim', () => {
      /** The sign-in's claim waits behind another tab's hold of the ownership lock. */
      async function paused() {
        const { fixture, request } = await pending();
        const lock = locks.hold('bb-auth-owner');
        request.flush(user, created);
        return { fixture, lock };
      }

      async function resume(
        fixture: ComponentFixture<unknown>,
        lock: { release(): void },
      ): Promise<void> {
        lock.release();
        await new Promise((resolve) => setTimeout(resolve));
        await settle(fixture);
      }

      function expectNotSent(fixture: ComponentFixture<unknown>): void {
        http.expectNone(LOGIN);
        http.expectNone('/api/v1/auth/logout');
        expect(navigate).not.toHaveBeenCalled();
        expect(alert(fixture)).toContain(CREATED);
        expect(values(fixture)).toBe('');
        expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
      }

      for (const [who, userId] of [
        ['another customer', 'u2'],
        ['the same customer in a new session', 'u1'],
      ] as const) {
        it(`sends nothing over ${who}`, async () => {
          const { fixture, lock } = await paused();
          replaceOwner(userId, false);
          const theirs = owners().intent();
          await resume(fixture, lock);
          expectNotSent(fixture);
          expect(owners().read()?.sessionId).toBe(OTHER_SID);
          expect(owners().intent()).toBe(theirs);
        });
      }

      it('leaves the claim of a sign-in another tab has started', async () => {
        const { fixture, lock } = await paused();
        const theirs = owners().beginIntent();
        await resume(fixture, lock);
        expectNotSent(fixture);
        expect(owners().intent()).toBe(theirs);
      });

      it('sends nothing after a logout', async () => {
        const { fixture, lock } = await paused();
        owners().advanceLogoutGeneration(null);
        await resume(fixture, lock);
        expectNotSent(fixture);
      });

      it('sends nothing over a malformed owner record', async () => {
        const { fixture, lock } = await paused();
        localStorage.setItem('bb.auth.owner', 'not json');
        await resume(fixture, lock);
        expectNotSent(fixture);
      });

      it('sends nothing when the records cannot be read', async () => {
        const { fixture, lock } = await paused();
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
          throw new DOMException('blocked', 'SecurityError');
        });
        await resume(fixture, lock);
        http.expectNone(LOGIN);
        expect(alert(fixture)).toContain(CREATED);
      });

      it('gives up, unsent, when the ownership lock is not granted', async () => {
        csrf = 'csrf-1';
        const fixture = await registerPage();
        fakeTimers();
        submit(fixture);
        const lock = locks.hold('bb-auth-owner');
        http.expectOne(REGISTER).flush(user, created);
        await settle(fixture, 3000);
        lock.release();
        await settle(fixture);
        http.expectNone(LOGIN);
        expect(alert(fixture)).toContain(CREATED);
      });

      it('signs in once when nothing changed while waiting', async () => {
        const { fixture, lock } = await paused();
        http.expectNone(LOGIN);
        lock.release();
        await new Promise((resolve) => setTimeout(resolve));
        http.expectOne(LOGIN).flush(session);
        await new Promise((resolve) => setTimeout(resolve));
        await settle(fixture);
        expect(navigate).toHaveBeenCalledExactlyOnceWith('/account');
        expect(owners().read()?.sessionId).toBe(SID);
      });
    });

    it('completes normally despite unrelated storage changes', async () => {
      const { fixture, request } = await pending();
      const unrelated = () => window.dispatchEvent(new StorageEvent('storage', { key: 'bb.cart' }));
      unrelated();
      request.flush(user, created);
      unrelated();
      http.expectOne(LOGIN).flush(session);
      unrelated();
      await settle(fixture);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/account');
      expect(owners().read()?.sessionId).toBe(SID);
    });
  });

  describe('V01 created but not signed in', () => {
    for (const status of [401, 429, 500]) {
      it(`does not report a failed registration when sign-in answers ${status}`, async () => {
        const fixture = await registerPage();
        submit(fixture);
        http.expectOne(REGISTER).flush(user, { status: 201, statusText: 'Created' });
        http
          .expectOne(LOGIN)
          .flush({ status, detail: 'secret detail' }, { status, statusText: 'x' });
        await settle(fixture);
        expect(alert(fixture)).toContain(CREATED);
        expect(alert(fixture)).not.toContain('secret detail');
        expect(rootOf(fixture).querySelector('form')).toBeNull();
        expect(rootOf(fixture).querySelector('a[href^="/login"]')).not.toBeNull();
        http.expectNone(REGISTER);
        http.expectNone(LOGIN);
      });
    }
  });

  describe('F02/F07 rejected code', () => {
    it('marks the field invalid, focuses it and uses the generic wording', async () => {
      const fixture = await verificationStep();
      document.body.appendChild(rootOf(fixture));
      type(fixture, 'code', '012345');
      submit(fixture);
      const request = http.expectOne(VERIFY);
      expect(request.request.body.code).toBe('012345');
      request.flush({ status: 401 }, { status: 401, statusText: 'Unauthorized' });
      await settle(fixture);
      expect(alert(fixture)).toContain(REJECTED);
      const code = input(fixture, 'code')!;
      expect(code.getAttribute('aria-invalid')).toBe('true');
      expect(code.getAttribute('aria-describedby')).toContain('code-error');
      expect(document.activeElement).toBe(code);
      rootOf(fixture).remove();
    });

    it('does not announce every second of a requested wait', async () => {
      const fixture = await verificationStep();
      type(fixture, 'code', '012345');
      submit(fixture);
      http
        .expectOne(VERIFY)
        .flush({ status: 429 }, { status: 429, statusText: 'x', headers: { 'Retry-After': '30' } });
      await settle(fixture);
      expect(rootOf(fixture).textContent).toContain('You can try again in');
      expect(rootOf(fixture).querySelector('[role="status"]')).toBeNull();
      window.dispatchEvent(new Event('pagehide'));
    });
  });
});
