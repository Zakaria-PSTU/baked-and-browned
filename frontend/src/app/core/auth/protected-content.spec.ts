import { HttpClient, HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { App } from '../../app';
import { CatalogApi } from '../../features/catalog/catalog-api';
import { AdminAccess } from './admin-access';
import { requireAdmin, requireSignedIn, requireSignedOut } from './auth.guards';
import { AuthService } from './auth.service';
import { AuthSession, SessionUser } from './auth-session';
import { ProtectedContent } from './protected-content';
import {
  OTHER_SID,
  SID,
  installLocks,
  provideHttpClientRefreshTransport,
} from './refresh-transport.testing';
import { GENERATION_KEY, SessionOwnerStore } from './session-owner';

/*
 * R2a: protected-content privacy. Lifecycle events are simulated in jsdom: these tests show what
 * is in the DOM after each event, not what a browser paints (that is an R3 gate).
 */

const REFRESH = '/api/v1/auth/refresh';

const customer: SessionUser = {
  id: 'u1',
  fullName: 'Synthetic Customer One',
  phone: '+8801700000001',
  role: 'CUSTOMER',
};
const otherCustomer: SessionUser = { ...customer, id: 'u2', fullName: 'Synthetic Customer Two' };
const admin: SessionUser = { ...customer, id: 'a1', fullName: 'Synthetic Admin', role: 'ADMIN' };

/** Shows a marker naming whoever it was created for, like a page that keeps what it loaded. */
@Component({ template: '<p data-testid="secret">SYNTHETIC-ORDER of {{ owner }}</p>' })
class SecretPage {
  static created = 0;
  constructor() {
    SecretPage.created++;
  }
  protected readonly owner = inject(AuthSession).user()?.id;
}

@Component({ template: '<p data-testid="secret">SYNTHETIC-ADMIN-DATA</p>' })
class AdminPage {}

@Component({ template: '<p data-testid="late">{{ data() }}</p>' })
class LoadingPage {
  protected readonly data = signal('loading');
  constructor() {
    // Deliberately not unsubscribed on destroy, like several feature pages.
    inject(HttpClient)
      .get<string>('/api/v1/orders/synthetic')
      .subscribe((value) => this.data.set(value));
  }
}

@Component({ template: '<p data-testid="public">Public menu</p>' })
class PublicPage {}

describe('protected-content privacy (R2a)', () => {
  let locks: ReturnType<typeof installLocks>;
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    locks = installLocks();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        { provide: CatalogApi, useValue: { categories: () => of([]) } },
        provideRouter([
          { path: '', component: PublicPage },
          { path: 'menu', component: PublicPage },
          { path: 'login', canMatch: [requireSignedOut], component: PublicPage },
          { path: 'account', canMatch: [requireSignedIn], component: SecretPage },
          { path: 'orders', canMatch: [requireSignedIn], component: LoadingPage },
          { path: 'admin', canMatch: [requireAdmin], component: AdminPage },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHttpClientRefreshTransport(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => 'csrf-1' } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    locks.uninstall();
    localStorage.clear();
    sessionStorage.clear();
  });

  const tick = () => new Promise((resolve) => setTimeout(resolve));

  function signIn(user: SessionUser, sessionId = SID): void {
    const owners = TestBed.inject(SessionOwnerStore);
    expect(owners.adopt(sessionId, user, owners.beginIntent()!)).toBe('adopted');
    TestBed.inject(AuthSession).start('token', 900, user, Date.now(), sessionId);
  }

  async function open(url: string) {
    const fixture = TestBed.createComponent(App);
    await TestBed.inject(Router).navigateByUrl(url);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        await tick();
        await fixture.whenStable();
      }
    };
    await settle();
    const secret = () => root.querySelector('[data-testid="secret"]')?.textContent ?? null;
    const barrier = () => root.querySelector('[data-testid="privacy-barrier"]');
    return { fixture, root, settle, secret, barrier };
  }

  const pageEvent = (type: 'pagehide' | 'pageshow', persisted = true): void => {
    window.dispatchEvent(Object.assign(new Event(type), { persisted }));
  };
  const otherTab = (key: string): void => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'x' }));
  };
  const answer = (user: SessionUser, sessionId = SID) => ({
    accessToken: 'token-2',
    expiresIn: 900,
    user,
    sessionId,
  });
  const url = () => TestBed.inject(Router).url;

  it('renders protected content only with a session, also when the route was already open', async () => {
    signIn(customer);
    const page = await open('/account');
    expect(page.secret()).toContain('u1');

    TestBed.inject(AuthSession).clear();
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(url()).toBe('/login?returnUrl=%2Faccount');
  });

  it('F-R3-01: a same-session profile update or token rotation keeps the page it was shown on', async () => {
    signIn(customer);
    const page = await open('/account');
    const created = SecretPage.created;
    const key = TestBed.inject(ProtectedContent).contentKey();
    const session = TestBed.inject(AuthSession);

    session.updateUser({ ...customer, fullName: 'Renamed Customer' });
    await page.settle();
    session.rotate(
      'token-3',
      900,
      { ...customer, fullName: 'Renamed Again' },
      session.generation()!,
    );
    await page.settle();

    expect(TestBed.inject(ProtectedContent).contentKey()).toBe(key);
    expect(SecretPage.created).toBe(created);
    expect(page.secret()).toContain('u1');
  });

  it('F-R3-01: a new sign-in of the same customer still builds the page anew', async () => {
    signIn(customer);
    const page = await open('/account');
    const created = SecretPage.created;

    TestBed.inject(AuthSession).start('token-9', 900, customer, Date.now(), OTHER_SID);
    await page.settle();

    expect(SecretPage.created).toBe(created + 1);
  });

  it('permits a customer their own pages and an administrator the admin pages', async () => {
    signIn(customer);
    const page = await open('/admin');
    expect(page.root.textContent).not.toContain('SYNTHETIC-ADMIN-DATA');
    await TestBed.inject(Router).navigateByUrl('/account');
    await page.settle();
    expect(page.secret()).toContain('u1');

    TestBed.inject(AuthSession).clear();
    await page.settle();
    signIn(admin, OTHER_SID);
    await TestBed.inject(Router).navigateByUrl('/admin');
    await page.settle();
    expect(page.secret()).toBe('SYNTHETIC-ADMIN-DATA');
  });

  it('pagehide removes protected content and identity before the handler returns', async () => {
    signIn(admin);
    const page = await open('/admin');
    expect(page.root.textContent).toContain('Synthetic Admin');

    pageEvent('pagehide');

    // No await: this is what the page holds as it enters the cache.
    expect(page.secret()).toBeNull();
    expect(page.root.textContent).not.toContain('Synthetic Admin');
    expect(page.root.querySelector('nav a[href="/admin"]')).toBeNull();
  });

  it('a persisted pageshow reveals nothing until revalidation succeeds', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');

    pageEvent('pageshow');
    expect(page.secret()).toBeNull();
    await page.settle();
    expect(page.secret()).toBeNull();
    expect(page.barrier()?.textContent).toContain('Checking');

    http.expectOne(REFRESH).flush(answer(customer));
    await page.settle();
    expect(page.secret()).toContain('u1');
    expect(page.barrier()).toBeNull();
    expect(url()).toBe('/account');
  });

  it('a failed revalidation stays concealed, and a retry can release it', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    // A definite refusal: nothing was rotated, so asking again is safe.
    http.expectOne(REFRESH).flush(null, { status: 429, statusText: 'Too Many Requests' });
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(page.root.textContent).not.toContain('Synthetic Customer One');
    expect(page.barrier()?.textContent).toContain('could not confirm');

    page.barrier()!.querySelector('button')!.click();
    await page.settle();
    expect(page.secret()).toBeNull();
    http.expectOne(REFRESH).flush(answer(customer));
    await page.settle();
    expect(page.secret()).toContain('u1');
  });

  it('a retry after a gateway error sends nothing and asks for a new sign-in', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(null, { status: 502, statusText: 'Bad Gateway' });
    await page.settle();
    expect(page.secret()).toBeNull();

    page.barrier()!.querySelector('button')!.click();
    await page.settle();

    http.expectNone(REFRESH);
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
    expect(page.secret()).toBeNull();
    expect(url()).toContain('/login');
  });

  it('a revalidation the server refuses ends the session and leaves nothing protected', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(null, { status: 401, statusText: 'Unauthorized' });
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
    expect(url()).toBe('/login?returnUrl=%2Faccount');
  });

  it('a logout in another tab removes the protected presentation', async () => {
    signIn(customer);
    const page = await open('/account');

    TestBed.inject(SessionOwnerStore).advanceLogoutGeneration(null);
    otherTab(GENERATION_KEY);
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(page.root.textContent).not.toContain('Synthetic Customer One');
    http.expectNone(REFRESH);
  });

  it('a pending logout intention prevents restored content, without any request', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    // No storage event: a cached page may never be told.
    TestBed.inject(SessionOwnerStore).recordLogoutIntent(SID);

    pageEvent('pageshow');
    await page.settle();

    expect(page.secret()).toBeNull();
    http.expectNone(REFRESH);
  });

  it.each([
    ['owner record', 'bb.auth.owner'],
    ['logout generation', GENERATION_KEY],
  ])('an unreadable %s fails closed on restore', async (_name, key) => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    localStorage.setItem(key, 'not json');

    pageEvent('pageshow');
    await page.settle();

    expect(page.secret()).toBeNull();
    http.expectNone(REFRESH);
  });

  it('a late refresh cannot reveal content once another session owns the browser', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    const pending = http.expectOne(REFRESH);

    const owners = TestBed.inject(SessionOwnerStore);
    owners.adopt(OTHER_SID, otherCustomer, owners.beginIntent()!);
    pending.flush(answer(customer));
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(page.root.textContent).not.toContain('Synthetic Customer One');
  });

  it('a refresh answered after the page was hidden again reveals nothing', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    const pending = http.expectOne(REFRESH);

    pageEvent('pagehide');
    pending.flush(answer(customer));
    await page.settle();

    expect(page.secret()).toBeNull();
  });

  it('a session replaced under a mounted page does not keep the previous owner’s data', async () => {
    signIn(customer);
    const page = await open('/account');
    expect(page.secret()).toContain('u1');

    signIn(otherCustomer, OTHER_SID);
    await page.settle();

    expect(page.secret()).toContain('u2');
    expect(page.secret()).not.toContain('u1');
  });

  it('a demotion removes the admin content and navigation and leaves for the shop', async () => {
    signIn(admin);
    const page = await open('/admin');

    TestBed.inject(AdminAccess).confirmAfterForbidden().subscribe();
    http.expectOne('/api/v1/auth/me').flush({ ...admin, role: 'CUSTOMER' });
    await page.settle();

    expect(page.root.textContent).not.toContain('SYNTHETIC-ADMIN-DATA');
    expect(page.root.querySelector('nav a[href="/admin"]')).toBeNull();
    expect(url()).toBe('/');
    expect(page.root.querySelector('[data-testid="admin-access-removed"]')).not.toBeNull();
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(true);
  });

  it('a restore that finds the administrator demoted never shows the admin page', async () => {
    signIn(admin);
    const page = await open('/admin');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(answer({ ...admin, role: 'CUSTOMER' }));
    await page.settle();

    expect(page.root.textContent).not.toContain('SYNTHETIC-ADMIN-DATA');
    expect(url()).toBe('/');
  });

  it('a restore whose refresh claims a higher role is refused and stays concealed', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(answer({ ...customer, role: 'ADMIN' }));
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(TestBed.inject(AuthSession).isAdmin()).toBe(false);
    expect(page.barrier()).not.toBeNull();
  });

  it('a response arriving after invalidation does not repopulate the view', async () => {
    signIn(customer);
    const page = await open('/orders');
    const pending = http.expectOne('/api/v1/orders/synthetic');

    TestBed.inject(SessionOwnerStore).advanceLogoutGeneration(null);
    otherTab(GENERATION_KEY);
    await page.settle();
    pending.flush('SYNTHETIC-LATE-ORDER');
    await page.settle();

    expect(page.root.textContent).not.toContain('SYNTHETIC-LATE-ORDER');
    expect(page.root.querySelector('[data-testid="late"]')).toBeNull();
  });

  it('a targeted logout of an older session does not disturb this one', async () => {
    signIn(customer);
    const page = await open('/account');

    TestBed.inject(SessionOwnerStore).recordLogoutIntent(OTHER_SID);
    otherTab('bb.auth.logout.' + OTHER_SID);
    await page.settle();

    expect(page.secret()).toContain('u1');
    expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(true);
    http.match('/api/v1/auth/logout');
  });

  it('public browsing is untouched by the lifecycle, signed out', async () => {
    const page = await open('/menu');
    pageEvent('pagehide');
    expect(page.root.querySelector('[data-testid="public"]')).not.toBeNull();
    pageEvent('pageshow');
    await page.settle();

    expect(page.root.querySelector('[data-testid="public"]')).not.toBeNull();
    expect(page.root.querySelector('header')).not.toBeNull();
    expect(page.barrier()).toBeNull();
    http.expectNone(REFRESH);
  });

  it('public content stays while a signed-in header is withheld, even if revalidation fails', async () => {
    signIn(customer);
    const page = await open('/menu');
    pageEvent('pagehide');
    expect(page.root.querySelector('header')).toBeNull();
    expect(page.root.querySelector('[data-testid="public"]')).not.toBeNull();
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(null, { status: 500, statusText: 'Server Error' });
    await page.settle();

    expect(page.root.querySelector('[data-testid="public"]')).not.toBeNull();
    expect(page.barrier()?.querySelector('a[href="/menu"]')).not.toBeNull();
  });

  it('ignores the pageshow of an ordinary load, and starts one check for repeated restores', async () => {
    signIn(customer);
    const page = await open('/account');
    pageEvent('pageshow', false);
    await page.settle();
    expect(page.secret()).toContain('u1');
    http.expectNone(REFRESH);

    pageEvent('pagehide');
    pageEvent('pageshow');
    pageEvent('pageshow');
    pageEvent('pageshow');
    await page.settle();
    expect(http.match(REFRESH)).toHaveLength(1);
  });

  it('builds a protected page once on entering it, also after a session change', async () => {
    signIn(customer);
    const page = await open('/account');
    signIn(otherCustomer, OTHER_SID);
    await page.settle();
    await TestBed.inject(Router).navigateByUrl('/menu');
    await page.settle();
    SecretPage.created = 0;

    await TestBed.inject(Router).navigateByUrl('/account');
    await page.settle();

    expect(page.secret()).toContain('u2');
    expect(SecretPage.created).toBe(1);
  });

  it('shows no protected page entered while revalidation has failed', async () => {
    signIn(customer);
    const page = await open('/menu');
    pageEvent('pagehide');
    pageEvent('pageshow');
    await page.settle();
    http.expectOne(REFRESH).flush(null, { status: 500, statusText: 'Server Error' });
    await page.settle();

    await TestBed.inject(Router).navigateByUrl('/account');
    await page.settle();

    expect(page.secret()).toBeNull();
    expect(page.barrier()?.textContent).toContain('could not confirm');
  });

  describe('a refresh already under way when the page was hidden (V30)', () => {
    /** A protected page with an ordinary refresh sent and unanswered, then hidden and restored. */
    async function restoredOverPendingRefresh(user = customer, path = '/account') {
      signIn(user);
      const page = await open(path);
      TestBed.inject(AuthService)
        .refresh()
        .subscribe({ error: () => undefined });
      await page.settle();
      const earlier = http.expectOne(REFRESH);
      pageEvent('pagehide');
      pageEvent('pageshow');
      await page.settle();
      return { page, earlier };
    }

    const concealed = (page: Awaited<ReturnType<typeof open>>): void => {
      expect(page.secret()).toBeNull();
      expect(page.root.querySelector('header')).toBeNull();
    };

    it('its success alone releases nothing; a validation sent afterwards does', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      http.expectNone(REFRESH); // no parallel rotation while it is out

      earlier.flush(answer(customer));
      await page.settle();
      concealed(page);
      expect(page.barrier()?.textContent).toContain('Checking');

      http.expectOne(REFRESH).flush(answer(customer));
      await page.settle();
      expect(page.secret()).toContain('u1');
      expect(page.barrier()).toBeNull();
    });

    it.each([401, 403])('a later validation refused with %i leaves nothing', async (status) => {
      const { page, earlier } = await restoredOverPendingRefresh();
      earlier.flush(answer(customer));
      await page.settle();

      http.expectOne(REFRESH).flush(null, { status, statusText: 'Refused' });
      await page.settle();

      expect(page.secret()).toBeNull();
      expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
      expect(url()).toBe('/login?returnUrl=%2Faccount');
    });

    it('a later validation that reports a demotion never shows the admin page', async () => {
      const { page, earlier } = await restoredOverPendingRefresh(admin, '/admin');
      earlier.flush(answer(admin));
      await page.settle();
      expect(page.root.textContent).not.toContain('SYNTHETIC-ADMIN-DATA');

      http.expectOne(REFRESH).flush(answer({ ...admin, role: 'CUSTOMER' }));
      await page.settle();

      expect(page.root.textContent).not.toContain('SYNTHETIC-ADMIN-DATA');
      expect(page.root.querySelector('nav a[href="/admin"]')).toBeNull();
      expect(url()).toBe('/');
    });

    it('a later validation that fails leaves the barrier and is not retried by itself', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      earlier.flush(answer(customer));
      await page.settle();

      http.expectOne(REFRESH).flush(null, { status: 500, statusText: 'Server Error' });
      await page.settle();

      concealed(page);
      expect(page.barrier()?.textContent).toContain('could not confirm');
      http.expectNone(REFRESH);
    });

    it.each([0, 500])('an ambiguous earlier answer (%i) is not retried', async (status) => {
      const { page, earlier } = await restoredOverPendingRefresh();

      earlier.flush(null, { status, statusText: 'Unknown' });
      await page.settle();

      concealed(page);
      expect(page.barrier()?.textContent).toContain('could not confirm');
      http.expectNone(REFRESH);
    });

    it.each([401, 403])(
      'an earlier refusal (%i) ends it with no further request',
      async (status) => {
        const { page, earlier } = await restoredOverPendingRefresh();

        earlier.flush(null, { status, statusText: 'Refused' });
        await page.settle();

        expect(page.secret()).toBeNull();
        expect(TestBed.inject(AuthSession).isAuthenticated()).toBe(false);
        http.expectNone(REFRESH);
      },
    );

    it('a logout while the earlier refresh is out sends nothing more', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();

      TestBed.inject(SessionOwnerStore).advanceLogoutGeneration(null);
      earlier.flush(answer(customer));
      await page.settle();

      expect(page.secret()).toBeNull();
      http.expectNone(REFRESH);
    });

    it('a logout during the later validation keeps the content out', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      earlier.flush(answer(customer));
      await page.settle();
      const fresh = http.expectOne(REFRESH);

      TestBed.inject(SessionOwnerStore).advanceLogoutGeneration(null);
      fresh.flush(answer(customer));
      await page.settle();

      expect(page.secret()).toBeNull();
      expect(page.root.textContent).not.toContain('Synthetic Customer One');
    });

    it('a session replaced during the later validation does not show the old content', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      earlier.flush(answer(customer));
      await page.settle();
      const fresh = http.expectOne(REFRESH);

      signIn(otherCustomer, OTHER_SID);
      fresh.flush(answer(customer));
      await page.settle();

      expect(page.root.textContent).not.toContain('SYNTHETIC-ORDER of u1');
      expect(page.root.textContent).not.toContain('Synthetic Customer One');
    });

    it('a second pagehide ends the first check: only the second asks again', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      pageEvent('pagehide');
      pageEvent('pageshow');
      await page.settle();

      earlier.flush(answer(customer));
      await page.settle();
      concealed(page);

      const sent = http.match(REFRESH);
      expect(sent).toHaveLength(1);
      sent[0].flush(answer(customer));
      await page.settle();
      expect(page.secret()).toContain('u1');
    });

    it('the first check’s own validation is too old for a later restore', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      earlier.flush(answer(customer));
      await page.settle();
      const first = http.expectOne(REFRESH);
      pageEvent('pagehide');
      pageEvent('pageshow');
      await page.settle();

      first.flush(answer(customer));
      await page.settle();
      concealed(page);

      http.expectOne(REFRESH).flush(answer(customer));
      await page.settle();
      expect(page.secret()).toContain('u1');
    });

    it('repeated pageshow events add no requests', async () => {
      const { page, earlier } = await restoredOverPendingRefresh();
      pageEvent('pageshow');
      pageEvent('pageshow');
      earlier.flush(answer(customer));
      await page.settle();
      pageEvent('pageshow');
      await page.settle();

      expect(http.match(REFRESH)).toHaveLength(1);
    });
  });

  it('ordinary callers still share one refresh, also with a restore validation', async () => {
    signIn(customer);
    const page = await open('/account');
    const auth = TestBed.inject(AuthService);
    const tokens: string[] = [];
    const ask = () => auth.refresh().subscribe((token) => tokens.push(token));

    ask();
    ask();
    await page.settle();
    http.expectOne(REFRESH).flush(answer(customer));
    await page.settle();
    expect(tokens).toEqual(['token-2', 'token-2']);

    pageEvent('pagehide');
    pageEvent('pageshow');
    ask();
    await page.settle();
    http.expectOne(REFRESH).flush(answer(customer));
    await page.settle();
    expect(tokens).toHaveLength(3);
    expect(page.secret()).toContain('u1');
  });

  it('registers its lifecycle listeners once and removes them with the application', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    await open('/menu');
    const lifecycle = (calls: unknown[][]) =>
      calls.filter(([type]) => type === 'pagehide' || type === 'pageshow');
    expect(lifecycle(added.mock.calls)).toHaveLength(2);

    TestBed.resetTestingModule();

    expect(lifecycle(removed.mock.calls).map(([type, fn]) => [type, fn])).toEqual(
      lifecycle(added.mock.calls).map(([type, fn]) => [type, fn]),
    );
  });
});
