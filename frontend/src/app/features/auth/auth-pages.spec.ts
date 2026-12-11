import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';
import { CartStore } from '../cart/cart-store';
import { LoginPage } from './login-page';
import { RegisterPage } from './register-page';

const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const authResponse = { accessToken: 't1', tokenType: 'Bearer', expiresIn: 900, user };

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

  beforeEach(() => {
    // Storage isolation: an earlier test's unresolved authentication marker (R2-F02: a 5xx sign-in is
    // ambiguous) must not make a later sign-in queue behind it. Cleared before every test.
    localStorage.clear();
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => null } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    navigateByUrl = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  });

  afterEach(() => {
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

  describe('LoginPage with an administrator challenge (8C.1)', () => {
    it('does not navigate or sign in on a 202, and clears the password and the challenge', async () => {
      const fixture = TestBed.createComponent(LoginPage);
      await fixture.whenStable();
      setValue(fixture.nativeElement, 'identifier', 'admin@example.com');
      setValue(fixture.nativeElement, 'password', 'correct horse battery');
      submit(fixture.nativeElement);

      http
        .expectOne('/api/v1/auth/login')
        .flush(
          { mfaRequired: true, challengeToken: 'challenge-secret', expiresIn: 300 },
          { status: 202, statusText: 'Accepted' },
        );
      await fixture.whenStable();

      const root = fixture.nativeElement as HTMLElement;
      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('verification code');
      expect(root.textContent).not.toContain('challenge-secret');
      expect((root.querySelector('#password') as HTMLInputElement).value).toBe('');
      expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
      expect(TestBed.inject(AuthService).mfaChallengeExpiresAt()).toBeNull();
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
      req.flush(authResponse);
      await new Promise((resolve) => setTimeout(resolve));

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

    it('returns to checkout once registered and signed in, with the cart untouched', async () => {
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
      expect(cart.items()).toEqual(before);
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
});
