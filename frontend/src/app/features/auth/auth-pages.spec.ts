import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';
import { SID, installLocks } from '../../core/auth/refresh-transport.testing';
import { CartStore } from '../cart/cart-store';
import { LoginPage } from './login-page';
import { RegisterPage } from './register-page';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
// The real timer, captured before any test fakes the global one.
const realSetTimeout = globalThis.setTimeout;
/** A SignInResponse (contract 1.13.0). */
const authResponse = {
  accessToken: 't1',
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
  sessionId: SID,
  revokedSessionIds: [] as string[],
  sweepComplete: true,
};

function setValue(root: HTMLElement, id: string, value: string): void {
  const input = root.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) {
    throw new Error(`No input #${id}`);
  }
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
}

function submit(root: HTMLElement): void {
  root.querySelector('form')?.dispatchEvent(new Event('submit'));
}

describe('auth pages', () => {
  let http: HttpTestingController;
  let navigateByUrl: MockInstance<Router['navigateByUrl']>;
  /** The readable XSRF cookie; a test changes it to model another tab writing the cookie jar. */
  let csrf: string | null;
  /** jsdom has no Web Locks. A test of their absence uninstalls this stand-in. */
  let locks: ReturnType<typeof installLocks>;

  beforeEach(() => {
    csrf = null;
    locks = installLocks();
    // Storage isolation: no owner record or logout intention carries over between tests.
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
    navigateByUrl = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  });

  /** The one cleanup logout of a response nobody used: it names that response's session. */
  function confirmCleanup(): void {
    const logout = http.expectOne('/api/v1/auth/logout');
    expect(logout.request.headers.get('X-Session-Id')).toBe(SID);
    expect(logout.request.headers.get('X-CSRF-Token')).toBe(csrf);
    logout.flush(null, { status: 204, statusText: 'No Content' });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    locks.uninstall();
    http.verify();
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  describe('LoginPage', () => {
    it('does not call the API while the form is invalid', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      submit(fixture.nativeElement);
      await fixture.whenStable();

      http.expectNone('/api/v1/auth/login');
      expect((fixture.nativeElement as HTMLElement).textContent).toContain(
        'Enter your mobile number or email.',
      );
    });

    it('normalizes a local phone number and follows only a safe return URL', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      fixture.componentRef.setInput('returnUrl', '//evil.example');
      await fixture.whenStable();
      setValue(fixture.nativeElement, 'identifier', '01712345678');
      setValue(fixture.nativeElement, 'password', 'correct horse battery');
      submit(fixture.nativeElement);

      const req = http.expectOne('/api/v1/auth/login');
      expect(req.request.body.identifier).toBe('+8801712345678');
      req.flush(authResponse);
      await fixture.whenStable();
      expect(navigateByUrl).toHaveBeenCalledWith('/account');
    });

    it('shows the server message for invalid credentials', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      setValue(fixture.nativeElement, 'identifier', 'nusrat@example.com');
      setValue(fixture.nativeElement, 'password', 'wrong password');
      submit(fixture.nativeElement);

      http.expectOne('/api/v1/auth/login').flush(
        {
          title: 'Unauthorized',
          status: 401,
          code: 'INVALID_CREDENTIALS',
          detail: 'The phone, email or password is incorrect.',
        },
        { status: 401, statusText: 'Unauthorized' },
      );
      await fixture.whenStable();
      const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('The phone, email or password is incorrect.');
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('LoginPage initial login refusals', () => {
    it('maps an enrollment-required refusal to a safe message and clears the password', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'identifier', 'admin@example.com');
      setValue(root, 'password', 'correct horse battery');
      submit(root);

      http.expectOne('/api/v1/auth/login').flush(
        {
          title: 'Forbidden',
          status: 403,
          code: 'MFA_ENROLLMENT_REQUIRED',
          detail: 'internal-detail',
        },
        { status: 403, statusText: 'Forbidden' },
      );
      await fixture.whenStable();

      const alert = root.querySelector('[role="alert"]')?.textContent ?? '';
      expect(alert).toContain('no active authenticator');
      expect(root.textContent).not.toContain('internal-detail');
      expect((root.querySelector('#password') as HTMLInputElement).value).toBe('');
      expect((root.querySelector('#identifier') as HTMLInputElement).value).toBe(
        'admin@example.com',
      );
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });
  describe('LoginPage administrator verification (8C.2a)', () => {
    const VERIFY = '/api/v1/auth/mfa/verify';
    const LOGIN = '/api/v1/auth/login';
    const LOGOUT = '/api/v1/auth/logout';
    const adminSession = { ...authResponse, user: { ...user, role: 'ADMIN' as const } };
    const accepted = { status: 202, statusText: 'Accepted' };
    const challengeBody = (expiresIn = 300) => ({
      mfaRequired: true,
      challengeToken: 'challenge-secret',
      expiresIn,
    });
    const refusal = (status: number, code: string, headers?: Record<string, string>) => ({
      body: { title: 'Refused', status, code },
      opts: { status, statusText: 'Refused', headers },
    });

    /**
     * Lets the service's Web Lock (a real macrotask) and the page's callbacks run. Fake timers fake
     * only timers and the clock, so a test never waits on a frozen scheduler.
     */
    const macrotask = () => new Promise<void>((resolve) => realSetTimeout(resolve));
    const settle = async () => {
      await macrotask();
      if (vi.isFakeTimers()) {
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    const render = async (fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) => {
      if (vi.isFakeTimers()) {
        await macrotask();
        fixture.detectChanges();
      } else {
        await fixture.whenStable();
      }
    };
    const useFakeTimers = () =>
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
    const text = (root: HTMLElement) => root.textContent ?? '';
    const alertText = (root: HTMLElement) =>
      root.querySelector('[role="alert"]')?.textContent ?? '';
    const codeInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('#code');
    const verifyButton = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('button[type="submit"]');
    const cancelButton = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('button[type="button"]');

    async function toVerification(options: { returnUrl?: string; expiresIn?: number } = {}) {
      const fixture = TestBed.createComponent(LoginPage);
      if (options.returnUrl) {
        fixture.componentRef.setInput('returnUrl', options.returnUrl);
      }
      await render(fixture);
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'identifier', 'admin@example.com');
      setValue(root, 'password', 'correct horse battery');
      submit(root);
      http.expectOne(LOGIN).flush(challengeBody(options.expiresIn), accepted);
      await settle();
      await render(fixture);
      return { fixture, root };
    }

    /** Types a code and presses Verify, then lets the service send it. */
    async function enter(
      fixture: { detectChanges(): void; whenStable(): Promise<unknown> },
      root: HTMLElement,
      code: string,
    ) {
      setValue(root, 'code', code);
      submit(root);
      await settle();
      await render(fixture);
    }

    const auth = () => TestBed.inject(AuthService);
    const session = () => TestBed.inject(AuthSession);

    it('shows the verification step on a 202 without signing in, navigating or exposing the challenge', async () => {
      const spies = [
        vi.spyOn(console, 'log'),
        vi.spyOn(console, 'warn'),
        vi.spyOn(console, 'error'),
      ];
      const { root } = await toVerification();

      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(root.querySelector('h1')?.textContent).toContain('Verify');
      expect(root.querySelector('#password')).toBeNull();
      expect(codeInput(root)).not.toBeNull();
      expect(text(root)).not.toContain('challenge-secret');
      expect(root.innerHTML).not.toContain('challenge-secret');
      expect(session().isAuthenticated()).toBe(false);
      expect(auth().mfaChallengeExpiresAt()).not.toBeNull();
      for (const store of [localStorage, sessionStorage]) {
        expect(JSON.stringify({ ...store })).not.toContain('challenge-secret');
        expect(JSON.stringify({ ...store })).not.toContain('correct horse battery');
      }
      for (const spy of spies) {
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/challenge-secret|correct horse/);
      }
    });

    it('offers a numeric, one-time-code input and one explicit verify button', async () => {
      const { root } = await toVerification();
      const input = codeInput(root)!;
      expect(input.getAttribute('inputmode')).toBe('numeric');
      expect(input.getAttribute('autocomplete')).toBe('one-time-code');
      expect(input.getAttribute('pattern')).toBe('[0-9]*');
      expect(root.querySelector('label[for="code"]')).not.toBeNull();
      expect(input.getAttribute('aria-describedby')).toBe('code-hint');
      expect(root.querySelector('#code-hint')).not.toBeNull();
      expect(verifyButton(root)?.textContent).toContain('Verify');
      // Nothing is sent by merely typing six digits.
      setValue(root, 'code', '123456');
      http.expectNone(VERIFY);
    });

    it('verifies once, keeping a leading zero, and sends an administrator to /admin/orders', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '012345');

      const req = http.expectOne(VERIFY);
      expect(req.request.body).toEqual({ challengeToken: 'challenge-secret', code: '012345' });
      expect(codeInput(root)?.value).toBe('');
      req.flush(adminSession);
      await settle();

      expect(session().isAuthenticated()).toBe(true);
      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/admin/orders');
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    it('follows a safe return URL and ignores hostile ones', async () => {
      const cases: [string, string][] = [
        ['/admin/inventory', '/admin/inventory'],
        ['//evil.example', '/admin/orders'],
        ['https://evil.example/x', '/admin/orders'],
        ['/\\evil.example', '/admin/orders'],
        ['javascript:alert(1)', '/admin/orders'],
        ['admin/orders', '/admin/orders'],
      ];
      for (const [returnUrl, expected] of cases) {
        navigateByUrl.mockClear();
        const { fixture, root } = await toVerification({ returnUrl });
        await enter(fixture, root, '123456');
        http.expectOne(VERIFY).flush(adminSession);
        await settle();
        expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(expected);
        fixture.destroy();
        TestBed.inject(AuthSession).clear();
        await settle();
      }
    });

    it('sends a pasted code with whitespace as six digits, and rejects anything else without sending', async () => {
      const { fixture, root } = await toVerification();
      for (const bad of ['12345', '1234567', '12a456', '12-3456', '１２３４５６', '١٢٣٤٥٦', '']) {
        await enter(fixture, root, bad);
        http.expectNone(VERIFY);
        expect(alertText(root)).toContain('6-digit code');
        expect(codeInput(root)?.getAttribute('aria-invalid')).toBe('true');
      }
      await enter(fixture, root, ' 123 456\n');
      const req = http.expectOne(VERIFY);
      expect(req.request.body.code).toBe('123456');
      req.flush(adminSession);
      await settle();
    });

    it('sends a code once however often the form is submitted while it is pending', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      expect(verifyButton(root)?.disabled).toBe(true);
      await enter(fixture, root, '654321');
      const req = http.expectOne(VERIFY);
      expect(req.request.body.code).toBe('123456');
      req.flush(adminSession);
      await settle();
      expect(navigateByUrl).toHaveBeenCalledTimes(1);
    });

    it('keeps the challenge after a rejected code, clears the field and allows a manual retry', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '111111');
      const wrong = refusal(401, 'INVALID_MFA_PROOF');
      http.expectOne(VERIFY).flush(wrong.body, wrong.opts);
      await settle();
      await render(fixture);

      expect(alertText(root)).toContain('not accepted');
      expect(alertText(root)).not.toContain('111111');
      expect(codeInput(root)?.value).toBe('');
      expect(auth().mfaChallengeExpiresAt()).not.toBeNull();
      expect(verifyButton(root)?.disabled).toBe(false);
      http.expectNone(VERIFY); // no automatic retry

      await enter(fixture, root, '222222');
      http.expectOne(VERIFY).flush(adminSession);
      await settle();
      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/admin/orders');
    });

    it('shows a temporary-unavailable message for 503, keeps the challenge and never retries by itself', async () => {
      useFakeTimers();
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const down = refusal(503, 'MFA_UNAVAILABLE');
      http.expectOne(VERIFY).flush(down.body, down.opts);
      await settle();
      await render(fixture);

      expect(alertText(root)).toContain(
        'Verification is temporarily unavailable. Please try again.',
      );
      expect(auth().mfaChallengeExpiresAt()).not.toBeNull();
      expect(codeInput(root)?.value).toBe('');
      await vi.advanceTimersByTimeAsync(60_000);
      http.expectNone(VERIFY);

      await enter(fixture, root, '123456'); // a manual retry is allowed
      http.expectOne(VERIFY).flush(adminSession);
      await settle();
      expect(navigateByUrl).toHaveBeenCalledTimes(1);
    });

    it('waits out Retry-After on 429, never shortens it and then allows another try', async () => {
      useFakeTimers();
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const limited = refusal(429, 'RATE_LIMITED', { 'Retry-After': '7' });
      http.expectOne(VERIFY).flush(limited.body, limited.opts);
      await settle();
      await render(fixture);

      expect(alertText(root)).toContain('Too many attempts');
      expect(text(root)).toContain('try again in 7 seconds');
      expect(verifyButton(root)?.disabled).toBe(true);
      await enter(fixture, root, '123456'); // pressing during the wait sends nothing
      http.expectNone(VERIFY);

      await vi.advanceTimersByTimeAsync(6000);
      await render(fixture);
      expect(text(root)).toContain('try again in 1 second.');
      expect(verifyButton(root)?.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      await render(fixture);
      expect(verifyButton(root)?.disabled).toBe(false);
      expect(auth().mfaChallengeExpiresAt()).not.toBeNull();
    });

    it('falls back to a safe wait when Retry-After is missing or malformed', async () => {
      useFakeTimers();
      for (const header of [
        undefined,
        'soon',
        '-5',
        '1.5',
        '',
        'Wed 21 Oct 2037',
        'Wed, 21 Oct 2037 07:28:00 PST',
      ]) {
        const { fixture, root } = await toVerification();
        await enter(fixture, root, '123456');
        const limited = refusal(
          429,
          'RATE_LIMITED',
          header === undefined ? undefined : { 'Retry-After': header },
        );
        http.expectOne(VERIFY).flush(limited.body, limited.opts);
        await settle();
        await render(fixture);
        expect(text(root)).toContain('try again in 30 seconds');
        fixture.destroy();
        await settle();
      }
    });

    it('returns to sign-in when the challenge runs out during a cooldown', async () => {
      useFakeTimers();
      const { fixture, root } = await toVerification({ expiresIn: 10 });
      await enter(fixture, root, '123456');
      const limited = refusal(429, 'RATE_LIMITED', { 'Retry-After': '60' });
      http.expectOne(VERIFY).flush(limited.body, limited.opts);
      await settle();
      await render(fixture);
      expect(alertText(root)).toContain('expire before you can try again');
      expect(verifyButton(root)?.disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(10_000);
      await render(fixture);
      expect(root.querySelector('#password')).not.toBeNull();
      expect(alertText(root)).toContain('expired');
      expect(text(root)).not.toContain('try again in');
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    it('returns to sign-in with no request when the challenge expires unanswered', async () => {
      useFakeTimers();
      const { fixture, root } = await toVerification({ expiresIn: 5 });
      setValue(root, 'code', '123456');
      await vi.advanceTimersByTimeAsync(5000);
      await render(fixture);

      http.expectNone(VERIFY);
      expect(root.querySelector('#password')).not.toBeNull();
      expect(alertText(root)).toContain('expired');
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    it('explains a missing authenticator without server detail and requires a new sign-in', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      http.expectOne(VERIFY).flush(
        {
          title: 'Forbidden',
          status: 403,
          code: 'MFA_ENROLLMENT_REQUIRED',
          detail: 'internal-detail',
        },
        { status: 403, statusText: 'Forbidden' },
      );
      await settle();
      await render(fixture);

      expect(alertText(root)).toContain('no active authenticator');
      expect(text(root)).not.toContain('internal-detail');
      expect(root.querySelector('#password')).not.toBeNull();
      expect((root.querySelector('#password') as HTMLInputElement).value).toBe('');
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    it('treats any other 403 as a refusal that needs a new sign-in', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const denied = refusal(403, 'FORBIDDEN');
      http.expectOne(VERIFY).flush(denied.body, denied.opts);
      await settle();
      await render(fixture);

      expect(alertText(root)).toContain('Sign in again');
      expect(root.querySelector('#password')).not.toBeNull();
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    it('discards an obsolete challenge without sending the code', async () => {
      const { fixture, root } = await toVerification();
      csrf = 'changed-by-another-tab';
      await enter(fixture, root, '123456');

      http.expectNone(VERIFY);
      expect(alertText(root)).toContain('sign-in session changed');
      expect(root.querySelector('#password')).not.toBeNull();
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
    });

    for (const failure of ['a 500', 'a lost answer']) {
      it(`does not claim anything about ${failure} and asks for a new sign-in`, async () => {
        const { fixture, root } = await toVerification();
        await enter(fixture, root, '123456');
        const req = http.expectOne(VERIFY);
        if (failure === 'a 500') {
          req.flush('boom', { status: 500, statusText: 'Server Error' });
        } else {
          req.error(new ProgressEvent('error'));
        }
        await settle();
        http.expectNone(LOGOUT); // an unanswered or failed verification names no session
        await render(fixture);

        expect(alertText(root)).toContain('could not confirm whether verification completed');
        expect(alertText(root)).not.toMatch(/no effect|nothing happened|not (been )?processed/i);
        expect(root.querySelector('#password')).not.toBeNull();
        expect(auth().mfaChallengeExpiresAt()).toBeNull();
        expect(navigateByUrl).not.toHaveBeenCalled();
      });
    }

    /** Verification accepted, then the router answers `outcome` to the automatic navigation. */
    async function signedInButNotMoved(outcome: 'false' | 'rejected') {
      if (outcome === 'false') {
        navigateByUrl.mockResolvedValueOnce(false);
      } else {
        navigateByUrl.mockRejectedValueOnce(new Error('navigation failed'));
      }
      const cancel = vi.spyOn(auth(), 'cancelMfa');
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      http.expectOne(VERIFY).flush(adminSession);
      await settle();
      await render(fixture);
      return { fixture, root, cancel };
    }

    for (const outcome of ['false', 'rejected'] as const) {
      it(`keeps the session and offers a manual continuation when navigation ${outcome === 'false' ? 'resolves false' : 'rejects'}`, async () => {
        const { fixture, root, cancel } = await signedInButNotMoved(outcome);

        expect(session().isAuthenticated()).toBe(true);
        expect(root.querySelector('h1')?.textContent).toContain('signed in');
        expect(codeInput(root)).toBeNull();
        expect(root.querySelector('#password')).toBeNull();
        expect(cancelButton(root)?.textContent).toContain('Continue'); // the only control
        expect(root.querySelectorAll('button').length).toBe(1);
        expect(cancel).not.toHaveBeenCalled();
        expect(navigateByUrl).toHaveBeenCalledTimes(1);

        cancelButton(root)?.click(); // the manual action: home, through the guards
        await settle();
        expect(navigateByUrl).toHaveBeenLastCalledWith('/admin/orders');
        expect(navigateByUrl).toHaveBeenCalledTimes(2);
        expect(session().isAuthenticated()).toBe(true);
        expect(cancel).not.toHaveBeenCalled();
        http.expectNone(VERIFY);
        http.expectNone(LOGIN);

        fixture.destroy(); // leaving the page still keeps the accepted session
        expect(session().isAuthenticated()).toBe(true);
        expect(cancel).not.toHaveBeenCalled();
      });
    }

    it('survives a failed manual continuation without changing the session', async () => {
      const { root } = await signedInButNotMoved('false');
      navigateByUrl.mockRejectedValueOnce(new Error('still refused'));
      cancelButton(root)?.click();
      await settle();
      expect(session().isAuthenticated()).toBe(true);
      expect(root.querySelector('h1')?.textContent).toContain('signed in');
    });

    it('ignores a navigation answer that arrives after the page was destroyed', async () => {
      let answer!: (moved: boolean) => void;
      navigateByUrl.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      http.expectOne(VERIFY).flush(adminSession);
      await settle();

      fixture.destroy();
      answer(false);
      await settle();

      expect(root.querySelector('h1')?.textContent).not.toContain('signed in');
      expect(navigateByUrl).toHaveBeenCalledTimes(1);
      expect(session().isAuthenticated()).toBe(true);
    });

    it('also offers the continuation to a customer whose navigation resolves false', async () => {
      navigateByUrl.mockResolvedValueOnce(false);
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'identifier', 'nusrat@example.com');
      setValue(root, 'password', 'correct horse battery');
      submit(root);
      http.expectOne(LOGIN).flush(authResponse);
      await settle();
      await fixture.whenStable();

      expect(root.querySelector('h1')?.textContent).toContain('signed in');
      cancelButton(root)?.click();
      await settle();
      expect(navigateByUrl).toHaveBeenLastCalledWith('/account');
    });

    it('accepts a Retry-After HTTP-date', async () => {
      useFakeTimers();
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const limited = refusal(429, 'RATE_LIMITED', {
        'Retry-After': new Date(Date.now() + 45_000).toUTCString(),
      });
      http.expectOne(VERIFY).flush(limited.body, limited.opts);
      await settle();
      await render(fixture);

      expect(text(root)).toContain('try again in 45 seconds');
      expect(verifyButton(root)?.disabled).toBe(true);
    });

    for (const header of ['99999999999', '9'.repeat(400)]) {
      it(`never shortens a very large Retry-After (${header.length} digits) and returns to sign-in at expiry`, async () => {
        useFakeTimers();
        const { fixture, root } = await toVerification({ expiresIn: 20 });
        await enter(fixture, root, '123456');
        const limited = refusal(429, 'RATE_LIMITED', { 'Retry-After': header });
        http.expectOne(VERIFY).flush(limited.body, limited.opts);
        await settle();
        await render(fixture);

        expect(alertText(root)).toContain('expire before you can try again');
        expect(text(root)).not.toContain('try again in');
        expect(verifyButton(root)?.disabled).toBe(true);
        await enter(fixture, root, '123456'); // nothing is sent while waiting
        http.expectNone(VERIFY);

        await vi.advanceTimersByTimeAsync(19_000);
        await render(fixture);
        expect(verifyButton(root)?.disabled).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        await render(fixture);
        expect(root.querySelector('#password')).not.toBeNull();
        expect(alertText(root)).toContain('expired');
        expect(auth().mfaChallengeExpiresAt()).toBeNull();
      });
    }
    it('cancel returns to sign-in, drops the challenge and leaves no password or code behind', async () => {
      const { fixture, root } = await toVerification();
      setValue(root, 'code', '123456');
      cancelButton(root)?.click();
      await render(fixture);

      expect(root.querySelector('#password')).not.toBeNull();
      expect((root.querySelector('#password') as HTMLInputElement).value).toBe('');
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
      expect(session().isAuthenticated()).toBe(false);
      http.expectNone(VERIFY);
      // A later sign-in starts fresh, with no leftover code.
      setValue(root, 'password', 'correct horse battery');
      submit(root);
      http.expectOne(LOGIN).flush(challengeBody(), accepted);
      await settle();
      await render(fixture);
      expect(codeInput(root)?.value).toBe('');
    });

    it('destroying the page on the verification step drops the challenge', async () => {
      const { fixture } = await toVerification();
      fixture.destroy();
      expect(auth().mfaChallengeExpiresAt()).toBeNull();
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('leaving while a verification is in flight installs nothing and navigates nowhere', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const req = http.expectOne(VERIFY);
      fixture.destroy();
      csrf = 'csrf-from-response'; // a 200 sets the cookie
      req.flush(adminSession);
      await settle();
      confirmCleanup();
      await settle();

      expect(session().isAuthenticated()).toBe(false);
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('keeps the accepted session when the page is destroyed after a successful verification', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      http.expectOne(VERIFY).flush(adminSession);
      await settle();
      expect(navigateByUrl).toHaveBeenCalledTimes(1);

      fixture.destroy(); // the navigation replaces the login page
      await settle();

      expect(session().isAuthenticated()).toBe(true);
      expect(session().accessToken()).toBe('t1');
      expect(session().isAdmin()).toBe(true);
    });

    it('a late answer to a cancelled verification cannot navigate or alter a newer sign-in', async () => {
      const { fixture, root } = await toVerification();
      await enter(fixture, root, '123456');
      const stale = http.expectOne(VERIFY);

      cancelButton(root)?.click(); // supersedes the verification in flight
      await render(fixture);
      setValue(root, 'identifier', 'admin@example.com');
      setValue(root, 'password', 'correct horse battery');
      submit(root);
      stale.flush(adminSession); // the old answer arrives while the new sign-in waits
      await settle();
      // This browser has no CSRF cookie, so the cleanup asks the server for one first. The new
      // sign-in does not wait for that cleanup.
      const bootstrap = http.expectOne('/api/v1/auth/csrf');
      const login = http.expectOne(LOGIN);
      http.expectNone(LOGOUT);
      csrf = 'csrf-from-server';
      bootstrap.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      confirmCleanup();
      await settle();
      login.flush(challengeBody(), accepted);
      await settle();
      await render(fixture);

      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(session().isAuthenticated()).toBe(false);
      expect(codeInput(root)).not.toBeNull();
      expect(auth().mfaChallengeExpiresAt()).not.toBeNull();
    });
  });

  describe('LoginPage lifecycle (8C.1 R1, F06)', () => {
    it('leaving the page while a login is in flight cancels it: the late 200 is not installed and nothing navigates', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      setValue(fixture.nativeElement, 'identifier', 'nusrat@example.com');
      setValue(fixture.nativeElement, 'password', 'correct horse battery');
      submit(fixture.nativeElement);
      const req = http.expectOne('/api/v1/auth/login');

      fixture.destroy();
      csrf = 'csrf-from-response'; // a 200 sets the cookie
      req.flush(authResponse);
      await new Promise((resolve) => setTimeout(resolve));
      confirmCleanup();

      expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  const link = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll('a')]
      .find((a) => a.textContent?.trim() === label)
      ?.getAttribute('href');

  const UNSAFE = [
    'https://evil.example/checkout',
    '//evil.example/checkout',
    '/\\evil.example',
    'javascript:alert(1)',
    'checkout',
    '/admin',
    '/orders/o1',
    '/checkout/../admin',
  ];

  describe('checkout continuity', () => {
    it('keeps the checkout return address on the way to registration, and no other', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      const root = fixture.nativeElement as HTMLElement;
      fixture.componentRef.setInput('returnUrl', '/checkout');
      await fixture.whenStable();
      expect(link(root, 'Create an account')).toBe('/register?returnUrl=%2Fcheckout');

      for (const returnUrl of [undefined, ...UNSAFE]) {
        fixture.componentRef.setInput('returnUrl', returnUrl);
        await fixture.whenStable();
        expect(link(root, 'Create an account')).toBe('/register');
      }
    });

    it('keeps it from registration back to log in', async () => {
      const fixture = TestBed.createComponent(RegisterPage);
      const root = fixture.nativeElement as HTMLElement;
      fixture.componentRef.setInput('returnUrl', '/checkout');
      await fixture.whenStable();
      expect(link(root, 'Log in')).toBe('/login?returnUrl=%2Fcheckout');

      fixture.componentRef.setInput('returnUrl', '//evil.example');
      await fixture.whenStable();
      expect(link(root, 'Log in')).toBe('/login');
    });

    it('logs in back to checkout', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      fixture.componentRef.setInput('returnUrl', '/checkout');
      await fixture.whenStable();
      setValue(fixture.nativeElement, 'identifier', '01712345678');
      setValue(fixture.nativeElement, 'password', 'correct horse battery');
      submit(fixture.nativeElement);

      http.expectOne('/api/v1/auth/login').flush(authResponse);
      await fixture.whenStable();
      expect(navigateByUrl).toHaveBeenCalledWith('/checkout');
    });
  });

  describe('RegisterPage', () => {
    async function filled() {
      const fixture = TestBed.createComponent(RegisterPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'fullName', 'Nusrat Jahan');
      setValue(root, 'phone', '017 1234 5678');
      setValue(root, 'password', 'correct horse battery');
      setValue(root, 'confirmPassword', 'correct horse battery');
      return fixture;
    }

    async function registerAndLogIn(returnUrl: string) {
      const fixture = await filled();
      fixture.componentRef.setInput('returnUrl', returnUrl);
      await fixture.whenStable();
      submit(fixture.nativeElement);
      http.expectOne('/api/v1/auth/register').flush(user, { status: 201, statusText: 'Created' });
      // Nothing moves until the new account is also signed in.
      expect(navigateByUrl).not.toHaveBeenCalled();
      http.expectOne('/api/v1/auth/login').flush(authResponse);
      await fixture.whenStable();
    }

    it('returns to checkout once registered and signed in, keeping the cart but not guest text', async () => {
      localStorage.clear();
      const cart = TestBed.inject(CartStore);
      cart.add({
        slug: 'celebration-cake',
        productName: 'Celebration Cake',
        choices: ['Size: 2 kg', 'Message on the cake: Happy day'],
        line: {
          productId: 'cake',
          quantity: 2,
          selectedOptionIds: ['two'],
          customTexts: { message: 'Happy day' },
        },
      });
      const before = structuredClone(cart.items());

      // http.verify() also shows that registering sends no order.
      await registerAndLogIn('/checkout');

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/checkout');
      // V28: the guest's message does not move to the new account; everything else does.
      expect(cart.items()).toEqual([
        {
          id: before[0].id,
          slug: before[0].slug,
          productName: before[0].productName,
          choices: ['Size: 2 kg'],
          line: { ...before[0].line, customTexts: {} },
          needsText: true,
        },
      ]);
      localStorage.clear();
    });

    for (const returnUrl of UNSAFE) {
      it(`goes to the account page for the return address ${returnUrl}`, async () => {
        await registerAndLogIn(returnUrl);
        expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/account');
      });
    }

    it('stays put when registration or the sign-in after it fails', async () => {
      const fixture = await filled();
      fixture.componentRef.setInput('returnUrl', '/checkout');
      await fixture.whenStable();
      const failure = { status: 500, statusText: 'Server Error' };

      submit(fixture.nativeElement);
      http.expectOne('/api/v1/auth/register').flush('down', failure);
      await fixture.whenStable();

      submit(fixture.nativeElement);
      http.expectOne('/api/v1/auth/register').flush(user, { status: 201, statusText: 'Created' });
      http.expectOne('/api/v1/auth/login').flush('down', failure);
      await fixture.whenStable();

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('blocks short passwords and mismatched confirmation client-side', async () => {
      const fixture = await filled();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'password', 'too short');
      setValue(root, 'confirmPassword', 'something else');
      submit(root);
      await fixture.whenStable();

      http.expectNone('/api/v1/auth/register');
      expect(root.textContent).toContain('The passwords do not match.');
    });

    it('registers with a normalized phone, then logs in', async () => {
      const fixture = await filled();
      submit(fixture.nativeElement);

      const req = http.expectOne('/api/v1/auth/register');
      expect(req.request.body).toEqual({
        fullName: 'Nusrat Jahan',
        phone: '+8801712345678',
        email: undefined,
        password: 'correct horse battery',
      });
      req.flush(user, { status: 201, statusText: 'Created' });
      http.expectOne('/api/v1/auth/login').flush(authResponse);
      await fixture.whenStable();
      expect(navigateByUrl).toHaveBeenCalledWith('/account');
    });

    it('shows a duplicate-account conflict from the server', async () => {
      const fixture = await filled();
      submit(fixture.nativeElement);

      http.expectOne('/api/v1/auth/register').flush(
        {
          title: 'Conflict',
          status: 409,
          code: 'ACCOUNT_EXISTS',
          detail: 'An account with this phone number or email already exists.',
        },
        { status: 409, statusText: 'Conflict' },
      );
      await fixture.whenStable();
      expect((fixture.nativeElement as HTMLElement).textContent).toContain(
        'An account with this phone number or email already exists.',
      );
    });
  });

  describe('unsupported browser (ADR-0038 section 11)', () => {
    const EXPLANATION = 'Secure sign-in requires browser features that are currently unavailable.';
    const LOGIN = '/api/v1/auth/login';
    const alert = (root: HTMLElement) => root.querySelector('[role="alert"]')?.textContent ?? '';

    const missing = {
      'Web Locks': () => locks.uninstall(),
      'working storage': () =>
        void vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('blocked', 'SecurityError');
        }),
    };
    const capabilities = Object.keys(missing) as (keyof typeof missing)[];

    function fillLogin(root: HTMLElement): void {
      setValue(root, 'identifier', 'nusrat@example.com');
      setValue(root, 'password', 'correct horse battery');
    }

    async function filledRegistration() {
      const fixture = TestBed.createComponent(RegisterPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'fullName', 'Nusrat Jahan');
      setValue(root, 'phone', '01712345678');
      setValue(root, 'password', 'correct horse battery');
      setValue(root, 'confirmPassword', 'correct horse battery');
      return { fixture, root };
    }

    it.each(capabilities)('log in without %s explains it and sends nothing', async (capability) => {
      missing[capability]();
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      fillLogin(root);
      submit(root);
      await fixture.whenStable();

      expect(alert(root)).toContain(EXPLANATION);
      expect(alert(root)).toContain('You can still browse our menu without signing in.');
      expect(alert(root)).not.toContain('Could not log in');
      expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
      http.expectNone(LOGIN);
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it.each(capabilities)(
      'losing %s on the code step explains it, not a rejected code, and sends no code',
      async (capability) => {
        const fixture = TestBed.createComponent(LoginPage);
        await fixture.whenStable();
        const root = fixture.nativeElement as HTMLElement;
        fillLogin(root);
        submit(root);
        http
          .expectOne(LOGIN)
          .flush(
            { mfaRequired: true, challengeToken: 'challenge-secret', expiresIn: 300 },
            { status: 202, statusText: 'Accepted' },
          );
        await fixture.whenStable();

        missing[capability]();
        setValue(root, 'code', '123456');
        submit(root);
        await fixture.whenStable();

        expect(alert(root)).toContain(EXPLANATION);
        expect(alert(root)).not.toContain('not accepted');
        expect(root.querySelector('#password')).not.toBeNull();
        expect(TestBed.inject(AuthService).mfaChallengeExpiresAt()).toBeNull();
        http.expectNone('/api/v1/auth/mfa/verify');
      },
    );

    it.each(capabilities)(
      'registering without %s explains it and creates no account',
      async (capability) => {
        const { fixture, root } = await filledRegistration();
        missing[capability]();
        submit(root);
        await fixture.whenStable();

        expect(alert(root)).toContain(EXPLANATION);
        expect(alert(root)).not.toContain('account was created');
        http.expectNone('/api/v1/auth/register');
        http.expectNone(LOGIN);
      },
    );

    it.each(capabilities)(
      'losing %s after the account is created says so, and sends no credentials',
      async (capability) => {
        const { fixture, root } = await filledRegistration();
        submit(root);
        const req = http.expectOne('/api/v1/auth/register');
        missing[capability]();
        req.flush(user, { status: 201, statusText: 'Created' });
        await fixture.whenStable();

        expect(alert(root)).toContain('Your account was created, but you are not signed in.');
        expect(alert(root)).toContain(EXPLANATION);
        expect(alert(root)).not.toContain('Could not create your account');
        http.expectNone(LOGIN);
        expect(navigateByUrl).not.toHaveBeenCalled();
      },
    );
  });

  describe('deadline feedback (CP3-R1c)', () => {
    const useFakeTimers = () =>
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'Date',
          'performance',
        ],
      });

    async function submitted() {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'identifier', '01712345678');
      setValue(root, 'password', 'correct horse battery');
      useFakeTimers();
      submit(root);
      return { fixture, root };
    }

    const alertAfter = async (
      fixture: { detectChanges(): void },
      root: HTMLElement,
      milliseconds: number,
    ) => {
      await vi.advanceTimersByTimeAsync(milliseconds);
      fixture.detectChanges();
      return root.querySelector('[role="alert"]')?.textContent ?? '';
    };

    it('says the password was not sent when another tab kept sign-in busy', async () => {
      const holder = locks.hold();
      const { fixture, root } = await submitted();
      expect(await alertAfter(fixture, root, 10_000)).toContain('your password was not sent');
      holder.release();
      await vi.advanceTimersByTimeAsync(0);
      http.expectNone('/api/v1/auth/login');
    });

    it('does not claim to know the outcome of an unanswered sign-in', async () => {
      csrf = 'csrf-1';
      const { fixture, root } = await submitted();
      const request = http.expectOne('/api/v1/auth/login');
      expect(await alertAfter(fixture, root, 15_000)).toContain(
        'It is not known whether you were signed in',
      );
      expect(request.cancelled).toBe(true);
    });

    it('says a new account exists when only the sign-in ran out of time', async () => {
      const fixture = TestBed.createComponent(RegisterPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      setValue(root, 'fullName', 'Nusrat Jahan');
      setValue(root, 'phone', '017 1234 5678');
      setValue(root, 'password', 'correct horse battery');
      setValue(root, 'confirmPassword', 'correct horse battery');
      useFakeTimers();
      submit(root);
      http.expectOne('/api/v1/auth/register').flush(user, { status: 201, statusText: 'Created' });
      await vi.advanceTimersByTimeAsync(0);
      http.expectOne('/api/v1/auth/login');
      expect(await alertAfter(fixture, root, 15_000)).toContain('Your account was created');
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });
});
