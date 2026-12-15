import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';
import { AdminAccess } from './core/auth/admin-access';
import { AuthService } from './core/auth/auth.service';
import { requireAdmin } from './core/auth/auth.guards';
import { AuthSession } from './core/auth/auth-session';
import { LogoutReconciliation } from './core/auth/logout-reconciliation';
import { OTHER_SID, SID } from './core/auth/refresh-transport.testing';
import { LOGOUT_KEY_PREFIX, SessionOwnerStore } from './core/auth/session-owner';
import { CatalogApi } from './features/catalog/catalog-api';
import { ExternalNavigation } from './shared/external-navigation';
import { of } from 'rxjs';

/** The header loads categories. An empty, immediate answer keeps these shell tests settled. */
const categoriesStub = { provide: CatalogApi, useValue: { categories: () => of([]) } };

/** The storefront keeps account actions behind one control; admin screens show them directly. */
async function openAccountMenu(fixture: {
  nativeElement: unknown;
  whenStable(): Promise<unknown>;
}) {
  (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')
    ?.click();
  await fixture.whenStable();
}

describe('App', () => {
  beforeEach(async () => {
    // The shell renders the hero on the root address; jsdom has no media playback.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        categoriesStub,
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
  });

  it('creates the shell', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('renders the brand name as escaped text in the header', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const header = (fixture.nativeElement as HTMLElement).querySelector('header');
    expect(header?.textContent).toContain('Baked & Browned');
  });

  it('hosts a router outlet for feature routes', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('main router-outlet'),
    ).not.toBeNull();
  });

  it('offers log in and registration when signed out', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await openAccountMenu(fixture);
    const nav = (fixture.nativeElement as HTMLElement).querySelector('nav');
    expect(nav?.textContent).toContain('Log in');
    expect(nav?.textContent).toContain('Register');
  });

  it('shows the user name as text and a log out button when signed in', async () => {
    TestBed.inject(AuthSession).start('token', 900, {
      id: 'u1',
      fullName: '<img src=x onerror=alert(1)>',
      phone: '+8801712345678',
      role: 'CUSTOMER',
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await openAccountMenu(fixture);
    const nav = (fixture.nativeElement as HTMLElement).querySelector('nav');
    expect(nav?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(nav?.querySelector('img')).toBeNull();
    expect(nav?.textContent).toContain('Log out');
  });
});

@Component({
  template: `
    <p role="alert" data-testid="stale-error">
      We could not load the dashboard. Please try again in a moment.
    </p>
    <button type="button">Approve</button>
  `,
})
class AdminStubPage {}

@Component({ template: '<p>Shop</p>' })
class ShopStubPage {}

describe('App, after admin access is removed (F-2)', () => {
  const admin = { id: 'u1', fullName: 'Rafiq', phone: '+8801712345678', role: 'ADMIN' as const };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        categoriesStub,
        provideRouter([
          { path: 'admin', canMatch: [requireAdmin], component: AdminStubPage },
          { path: '', component: ShopStubPage },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    TestBed.inject(AuthSession).start('token', 900, admin);
  });

  async function demotedOn(url: string) {
    const fixture = TestBed.createComponent(App);
    await TestBed.inject(Router).navigateByUrl(url);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    await openAccountMenu(fixture);
    expect(root.querySelector('nav a[href="/admin"]')).not.toBeNull();

    TestBed.inject(AdminAccess).confirmAfterForbidden().subscribe();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/auth/me')
      .flush({ ...admin, role: 'CUSTOMER' });
    await fixture.whenStable();
    return root;
  }

  it('closes the admin page, under a message on the shop, and stays signed in', async () => {
    const root = await demotedOn('/admin');

    const alert = root.querySelector('[data-testid="admin-access-removed"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Admin access removed');
    expect(alert?.textContent).toContain('You are still signed in.');
    expect(TestBed.inject(Router).url).toBe('/');
    // The page is gone, not merely disabled: no data, stale error or action is left.
    expect(root.textContent).not.toContain('Approve');
    expect(root.querySelector('[data-testid="stale-error"]')).toBeNull();
    // Admin navigation is gone; the customer session is not.
    expect(root.querySelector('nav a[href="/admin"]')).toBeNull();
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(true);
  });

  it('shows nothing extra outside admin pages', async () => {
    const root = await demotedOn('/');

    expect(root.querySelector('[data-testid="admin-access-removed"]')).toBeNull();
    expect(root.querySelector('[data-testid="page"]')?.textContent).toContain('Shop');
    expect(root.querySelector('nav a[href="/admin"]')).toBeNull();
  });
});

describe('App, sign-out notice (CP3-R1b.3b-R1)', () => {
  const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
  const CONFIRMED = 'Signed out successfully. Your server session has been ended.';
  const PENDING =
    'You have been signed out of this session. Server sign-out has not yet been confirmed.';
  const UNCONFIRMED =
    'You have been signed out of this session. Server sign-out could not yet be confirmed.';
  const UNPROTECTED =
    'You are signed out in this tab, but your browser could not save the sign-out request. ' +
    'Server sign-out may still be incomplete.';
  const noContent = { status: 204, statusText: 'No Content' };
  const failed = { status: 500, statusText: 'Server Error' };
  const tick = () => new Promise((resolve) => setTimeout(resolve));
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        categoriesStub,
        provideRouter([
          { path: '', component: ShopStubPage },
          { path: 'account', component: ShopStubPage },
          { path: 'cart', component: ShopStubPage },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => 'csrf-1' } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const notices = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[data-testid="logout-notice"]')].map((notice) => ({
      text: notice.querySelector('p')?.textContent?.trim(),
      role: notice.closest('[role]')?.getAttribute('role'),
    }));

  async function signedInOnAccount() {
    TestBed.inject(AuthSession).start('token', 900, user, Date.now(), SID);
    const fixture = TestBed.createComponent(App);
    await TestBed.inject(Router).navigateByUrl('/account');
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  /** Presses the header's Log out and returns the request it sends. */
  async function logOut(fixture: { nativeElement: unknown; whenStable(): Promise<unknown> }) {
    await openAccountMenu(fixture);
    const root = fixture.nativeElement as HTMLElement;
    [...root.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Log out')!
      .click();
    return http.expectOne('/api/v1/auth/logout');
  }

  async function settle(fixture: { whenStable(): Promise<unknown> }) {
    await tick();
    await fixture.whenStable();
  }

  it('says nothing while signed in, and claims no confirmation before the server answers', async () => {
    const { fixture, root } = await signedInOnAccount();
    expect(notices(root)).toEqual([]);
    const request = await logOut(fixture);
    await fixture.whenStable();
    expect(notices(root)).toEqual([{ text: PENDING, role: 'status' }]);
    expect(root.textContent).not.toContain('Signed out successfully');
    request.flush(null, noContent);
    await settle(fixture);
  });

  it('leaves for the public page while the logout is still unanswered (R1c)', async () => {
    const { fixture, root } = await signedInOnAccount();
    const request = await logOut(fixture);
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/');
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
    expect(notices(root)).toEqual([{ text: PENDING, role: 'status' }]);
    expect(request.cancelled).toBe(false);
    request.flush(null, noContent);
    await settle(fixture);
    expect(notices(root)).toEqual([{ text: CONFIRMED, role: 'status' }]);
  });

  it('warns at once when the browser cannot save the sign-out (R1c)', async () => {
    const { fixture, root } = await signedInOnAccount();
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const request = await logOut(fixture);
    await fixture.whenStable();
    expect(notices(root)).toEqual([{ text: UNPROTECTED, role: 'alert' }]);
    request.flush(null, failed);
    await settle(fixture);
  });

  it('announces a confirmed revocation as a status, on the public page it returns to', async () => {
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, noContent);
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/');
    expect(notices(root)).toEqual([{ text: CONFIRMED, role: 'status' }]);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('an unconfirmed logout is a warning that never claims confirmation and survives navigation', async () => {
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);
    expect(notices(root)).toEqual([{ text: UNCONFIRMED, role: 'alert' }]);
    expect(root.textContent).not.toContain('Signed out successfully');
    await TestBed.inject(Router).navigateByUrl('/cart');
    await fixture.whenStable();
    expect(notices(root)).toEqual([{ text: UNCONFIRMED, role: 'alert' }]);
    expect(root.textContent).not.toContain(SID);
  });

  it('an unprotected logout shows its own warning', async () => {
    const { fixture, root } = await signedInOnAccount();
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);
    expect(notices(root)).toEqual([{ text: UNPROTECTED, role: 'alert' }]);
  });

  it('can be dismissed, and a later logout is reported again', async () => {
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);
    root.querySelector<HTMLButtonElement>('[data-testid="logout-notice"] button')!.click();
    await fixture.whenStable();
    expect(notices(root)).toEqual([]);

    TestBed.inject(AuthSession).start('token-2', 900, user, Date.now(), OTHER_SID);
    await fixture.whenStable();
    const second = await logOut(fixture);
    second.flush(null, failed);
    await settle(fixture);
    expect(notices(root)).toEqual([{ text: UNCONFIRMED, role: 'alert' }]);
  });

  it('is not shown over a newer sign-in, and a late confirmation adds nothing', async () => {
    const { fixture, root } = await signedInOnAccount();
    const request = await logOut(fixture);
    TestBed.inject(AuthService)
      .login('+8801712345678', 'a long password')
      .subscribe({
        error: () => undefined,
      });
    TestBed.inject(AuthSession).start('newer', 900, user, Date.now(), OTHER_SID);
    request.flush(null, noContent);
    await settle(fixture);
    expect(notices(root)).toEqual([]);
  });

  it('updates the warning once the same session is confirmed on a later trigger (R1c)', async () => {
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);

    window.dispatchEvent(new Event('online'));
    // Automatic retries are spaced, so ask the reconciliation directly.
    void TestBed.inject(LogoutReconciliation).reconcile();
    http.expectOne('/api/v1/auth/logout').flush(null, noContent);
    await settle(fixture);
    expect(notices(root)).toEqual([{ text: CONFIRMED, role: 'status' }]);
  });

  it("an older logout's confirmation neither upgrades the current warning nor announces itself", async () => {
    // An earlier logout that is still unconfirmed, retried in the background.
    TestBed.inject(SessionOwnerStore).recordLogoutIntent(OTHER_SID);
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);

    window.dispatchEvent(new Event('online'));
    const retries = http.match('/api/v1/auth/logout');
    const older = retries.find((r) => r.request.headers.get('X-Session-Id') === OTHER_SID)!;
    older.flush(null, noContent);
    await settle(fixture);
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + OTHER_SID)).toBeNull();
    expect(notices(root)).toEqual([{ text: UNCONFIRMED, role: 'alert' }]);
  });

  it('drops the sign-out notice once another tab has signed in', async () => {
    const { fixture, root } = await signedInOnAccount();
    (await logOut(fixture)).flush(null, failed);
    await settle(fixture);
    const owners = TestBed.inject(SessionOwnerStore);
    owners.adopt(OTHER_SID, user, owners.beginIntent()!);
    window.dispatchEvent(new StorageEvent('storage', { key: 'bb.auth.owner' }));
    await fixture.whenStable();
    expect(notices(root)).toEqual([]);
  });

  it('says so when a page cannot be loaded, and reloads only when asked', async () => {
    const go = vi
      .spyOn(TestBed.inject(ExternalNavigation), 'go')
      .mockImplementation(() => undefined);
    let loads = 0;
    const router = TestBed.inject(Router);
    router.resetConfig([
      {
        path: 'broken',
        loadComponent: () => {
          loads++;
          return Promise.reject(new TypeError('Failed to fetch dynamically imported module: x.js'));
        },
      },
    ]);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const notice = () => root.querySelector('[data-testid="page-load-error"]');

    await router.navigateByUrl('/broken?a=1').catch(() => undefined);
    await fixture.whenStable();

    expect(notice()?.getAttribute('role')).toBe('alert');
    expect(notice()?.textContent).toContain('That page could not be loaded.');
    expect(notice()?.textContent).not.toContain('x.js');
    expect(go).not.toHaveBeenCalled();
    expect(loads).toBe(1);

    notice()!.querySelector<HTMLButtonElement>('button')!.click();
    expect(go).toHaveBeenCalledExactlyOnceWith(new URL('/broken?a=1', document.baseURI).href);
  });
});
