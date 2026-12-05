import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { App } from '../app';
import { routes } from '../app.routes';
import { CatalogApi } from '../features/catalog/catalog-api';
import { fakeBrowser, type FakeMedia } from './fake-browser.testing';
import { SiteFooter } from './site-footer';

const settle = () => new Promise((resolve) => setTimeout(resolve));
const CATEGORIES = [{ id: 'c1', slug: 'brownies', name: 'Brownies' }];

@Component({ template: '<p>Stub page</p>' })
class StubPage {}

describe('SiteFooter', () => {
  let media: FakeMedia;
  let fixture: ComponentFixture<SiteFooter>;
  let root: HTMLElement;

  beforeEach(() => (media = fakeBrowser()));

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  async function create(categories = () => of(CATEGORIES)): Promise<void> {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: CatalogApi, useValue: { categories } }],
    });
    fixture = TestBed.createComponent(SiteFooter);
    root = fixture.nativeElement as HTMLElement;
    await settle();
    fixture.detectChanges();
  }

  const headings = () => [...root.querySelectorAll('h2')].map((h) => h.textContent?.trim());
  const links = (id: string) =>
    [...root.querySelectorAll<HTMLAnchorElement>(`#footer-${id} a`)].map((a) => [
      a.textContent?.trim(),
      a.getAttribute('href'),
    ]);

  it('shows only the groups and links that lead somewhere real', async () => {
    await create();
    expect(headings()).toEqual(['Shop', 'Account', 'Stay in touch']);
    expect(links('shop')).toEqual([
      ['All products', '/menu'],
      ['Brownies', '/menu?category=brownies'],
    ]);
    expect(links('account')).toEqual([
      ['My Account', '/account'],
      ['My Orders', '/orders'],
    ]);
    expect(links('touch')).toEqual([['Facebook', 'https://www.facebook.com/baked.browned']]);
    expect(root.textContent).not.toMatch(
      /about|help|faq|newsletter|wishlist|instagram|youtube|whatsapp|messenger/i,
    );
    expect(root.querySelector('input')).toBeNull();
  });

  it('still offers the menu when categories cannot be loaded', async () => {
    await create(() => throwError(() => new Error('down')));
    expect(links('shop')).toEqual([['All products', '/menu']]);
  });

  it('is open columns from the tablet width, with nothing to expand', async () => {
    await create();
    expect(root.querySelector('button')).toBeNull();
    expect(root.querySelector<HTMLElement>('#footer-shop')?.hidden).toBe(false);
  });

  it('is closed accordions on a phone, each opening on its own', async () => {
    media.set('(min-width: 48rem)', false);
    await create();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')];
    const list = (id: string) => root.querySelector<HTMLElement>(`#footer-${id}`)!;
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    expect(list('shop').hidden).toBe(true);
    expect(buttons[0]?.getAttribute('aria-controls')).toBe('footer-shop');

    buttons[0]!.click();
    fixture.detectChanges();
    expect(buttons[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(list('shop').hidden).toBe(false);
    expect(list('account').hidden).toBe(true);

    buttons[0]!.click();
    fixture.detectChanges();
    expect(list('shop').hidden).toBe(true);
  });
});

describe('footer placement', () => {
  beforeEach(() => {
    fakeBrowser();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        // The real paths and their footer flag, with stand-in pages and no guards.
        provideRouter(
          routes.map((route) => ({
            path: route.path,
            pathMatch: route.pathMatch,
            data: route.data,
            component: StubPage,
          })),
        ),
        { provide: CatalogApi, useValue: { categories: () => of([]) } },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is on shopping pages only, never checkout, account or admin pages', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const present = async (url: string) => {
      await router.navigateByUrl(url);
      await settle();
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('bb-site-footer') !== null;
    };
    for (const url of ['/', '/menu', '/products/fudge-box', '/no-such-page']) {
      expect(await present(url), url).toBe(true);
    }
    for (const url of [
      '/cart',
      '/checkout',
      '/orders',
      '/orders/1',
      '/orders/1/payment',
      '/login',
      '/register',
      '/account',
      '/admin',
      '/dev/fake-gateway',
    ]) {
      expect(await present(url), url).toBe(false);
    }
  });
});
