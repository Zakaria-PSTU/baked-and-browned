import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { App } from '../app';
import { CatalogApi } from '../features/catalog/catalog-api';
import { BackToTop, KeepClear } from './back-to-top';
import { FakeIntersectionObserver, fakeBrowser, type FakeMedia } from './fake-browser.testing';
import { REDUCED_MOTION } from './media-query';
import { StorefrontView, isHeroUrl } from './storefront-view';

const settle = () => new Promise((resolve) => setTimeout(resolve));

@Component({ template: '<h2 id="collections" tabindex="-1">Collections</h2>' })
class HomeStub {}

@Component({ template: '<p>Stub page</p>' })
class StubPage {}

@Component({ imports: [KeepClear], template: '<button bbKeepClear type="submit">Buy</button>' })
class Purchase {}

const providers = [
  provideRouter([
    { path: '', component: HomeStub },
    { path: 'menu', component: StubPage },
    { path: 'cart', component: StubPage },
    { path: 'admin', component: StubPage },
    { path: 'products/:slug', component: StubPage },
  ]),
  provideHttpClient(),
  provideHttpClientTesting(),
  { provide: CatalogApi, useValue: { categories: () => of([]) } },
];

describe('storefront views', () => {
  let media: FakeMedia;
  let fixture: ComponentFixture<App>;
  let root: HTMLElement;
  let scrolledIntoView: ReturnType<typeof vi.fn<Element['scrollIntoView']>>;
  let scrollTo: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    media = fakeBrowser();
    scrolledIntoView = vi.fn<Element['scrollIntoView']>();
    scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    Element.prototype.scrollIntoView = scrolledIntoView;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    TestBed.configureTestingModule({ imports: [App], providers });
  });

  afterEach(() => {
    // Destroy components while playback is still faked.
    TestBed.resetTestingModule();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function refresh(): Promise<void> {
    await settle();
    await fixture.whenStable();
    fixture.detectChanges();
    await settle();
  }

  async function open(url: string): Promise<void> {
    fixture = TestBed.createComponent(App);
    root = fixture.nativeElement as HTMLElement;
    document.body.append(root);
    await go(url);
  }

  async function go(url: string): Promise<void> {
    await TestBed.inject(Router).navigateByUrl(url);
    await refresh();
  }

  const hero = () => root.querySelector('bb-home-hero');
  const headerMode = () =>
    root.querySelector('[data-testid="site-header"]')?.getAttribute('data-header-mode');
  const link = (scope: string, text: string) =>
    [...root.querySelectorAll<HTMLAnchorElement>(`${scope} a`)].find(
      (a) => a.textContent?.trim() === text,
    )!;

  async function click(element: HTMLElement): Promise<void> {
    element.click();
    await refresh();
  }

  it('counts only the home page as the hero view', () => {
    const router = TestBed.inject(Router);
    for (const url of ['/', '/?page=0', '/#collections']) {
      expect(isHeroUrl(router, url), url).toBe(true);
    }
    for (const url of [
      '/?category=brownies',
      '/?q=fudge',
      '/?page=1',
      '/#catalogue',
      '/menu',
      '/cart',
      '/products/fudge-box',
      '/admin',
    ]) {
      expect(isHeroUrl(router, url), url).toBe(false);
    }
  });

  for (const [address, hero] of [
    ['/', true],
    ['/cart', false],
    ['/?q=fudge', false],
  ] as const) {
    it(`reads the view from the address before the first navigation: ${address}`, () => {
      TestBed.inject(Location).go(address);
      fixture = TestBed.createComponent(App);
      fixture.detectChanges();
      expect(TestBed.inject(StorefrontView).isHeroView()).toBe(hero);
      expect((fixture.nativeElement as HTMLElement).querySelector('video') !== null).toBe(hero);
    });
  }

  it('shows the hero on the home page only', async () => {
    await open('/');
    expect(hero()).not.toBeNull();
    for (const url of ['/menu', '/menu?category=brownies', '/menu?q=fudge', '/cart', '/admin']) {
      await go(url);
      expect(hero(), url).toBeNull();
      expect(root.querySelector('video'), url).toBeNull();
    }
  });

  describe('header', () => {
    it('is transparent over the hero and solid once scrolled', async () => {
      await open('/');
      expect(headerMode()).toBe('transparent');
      const marker = FakeIntersectionObserver.watching('bb-site-header div');
      marker.emit(false);
      await refresh();
      expect(headerMode()).toBe('solid');
      marker.emit(true);
      await refresh();
      expect(headerMode()).toBe('transparent');
    });

    it('is solid while a menu or search is open', async () => {
      await open('/');
      for (const selector of ['button[aria-label="Search"]', 'button[aria-label="Account menu"]']) {
        const button = root.querySelector<HTMLButtonElement>(selector)!;
        await click(button);
        expect(headerMode(), selector).toBe('solid');
        await click(button);
        expect(headerMode(), selector).toBe('transparent');
      }
    });

    it('is solid below the tablet width', async () => {
      media.set('(min-width: 48rem)', false);
      await open('/');
      expect(headerMode()).toBe('solid');
    });

    it('is solid away from the hero view and has no admin counterpart', async () => {
      await open('/cart');
      expect(headerMode()).toBe('solid');
      await go('/menu?category=brownies');
      expect(headerMode()).toBe('solid');
      await go('/admin');
      expect(root.querySelector('bb-site-header')).toBeNull();
      expect(root.querySelector('bb-back-to-top')).toBeNull();
    });

    it('stops watching the page when removed', async () => {
      await open('/');
      const marker = FakeIntersectionObserver.watching('bb-site-header div');
      await go('/admin');
      expect(marker.disconnected).toBe(true);
    });
  });

  describe('menu and collection links', () => {
    for (const [scope, text] of [
      ['section[aria-label="Announcement"]', 'Explore the menu'],
      ['[data-testid="category-nav"]', 'Menu'],
    ] as const) {
      it(`${text} opens the menu from the home page and other pages`, async () => {
        await open('/');
        for (const from of ['/', '/cart', '/menu?category=brownies']) {
          await go(from);
          await click(link(scope, text));
          expect(TestBed.inject(Router).url, from).toBe('/menu');
        }
      });
    }

    it('scrolls to the collections from DISCOVER without leaving the home page', async () => {
      await open('/');
      await click(link('bb-home-hero', 'Discover'));
      expect(scrolledIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(document.activeElement?.id).toBe('collections');
      expect(TestBed.inject(Router).url).toBe('/');
    });

    it('jumps without animation under reduced motion', async () => {
      media.set(REDUCED_MOTION, true);
      await open('/');
      await click(link('bb-home-hero', 'Discover'));
      expect(scrolledIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
    });

    it('leaves a modified click to the browser', async () => {
      await open('/cart');
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
      link('section[aria-label="Announcement"]', 'Explore the menu').dispatchEvent(event);
      await refresh();
      expect(event.defaultPrevented).toBe(false);
      expect(TestBed.inject(Router).url).toBe('/cart');
    });

    it('starts the next page at the top when leaving the home page', async () => {
      await open('/');
      document.documentElement.scrollTop = 500;
      await go('/menu?category=brownies');
      expect(document.documentElement.scrollTop).toBe(0);
    });

    it('leaves scrolling alone between other pages', async () => {
      await open('/cart');
      document.documentElement.scrollTop = 500;
      await go('/products/fudge-box');
      expect(document.documentElement.scrollTop).toBe(500);
      document.documentElement.scrollTop = 0;
    });

    it('starts a page at the top when it is reached from the foot of another', async () => {
      await open('/cart');
      document.documentElement.scrollTop = 500;
      const plain = new MouseEvent('click', { cancelable: true });
      TestBed.inject(StorefrontView).followToTop(plain, '/menu');
      await go('/menu');
      expect(document.documentElement.scrollTop).toBe(0);

      // A modified click opens elsewhere, so this page keeps its place.
      document.documentElement.scrollTop = 500;
      TestBed.inject(StorefrontView).followToTop(
        new MouseEvent('click', { cancelable: true, ctrlKey: true }),
        '/cart',
      );
      await go('/cart');
      expect(document.documentElement.scrollTop).toBe(500);
      document.documentElement.scrollTop = 0;
    });
  });

  describe('back to top', () => {
    const button = () => root.querySelector<HTMLButtonElement>('[data-testid="back-to-top"]');

    async function scrollPast(): Promise<void> {
      FakeIntersectionObserver.watching('bb-back-to-top div').emit(false);
      await refresh();
    }

    it('appears only once scrolled down, as one control', async () => {
      await open('/cart');
      expect(button()).toBeNull();
      await scrollPast();
      expect(root.querySelectorAll('[data-testid="back-to-top"]').length).toBe(1);
      expect(button()?.getAttribute('aria-label')).toBe('Back to top');
      FakeIntersectionObserver.watching('bb-back-to-top div').emit(true);
      await refresh();
      expect(button()).toBeNull();
    });

    it('scrolls up smoothly, or at once under reduced motion', async () => {
      await open('/cart');
      await scrollPast();
      await click(button()!);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
      expect(document.activeElement?.hasAttribute('data-wordmark')).toBe(true);

      media.set(REDUCED_MOTION, true);
      await click(button()!);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' });
    });

    it('steps aside while a marked control is where it would sit', async () => {
      await open('/cart');
      await scrollPast();
      const purchase = TestBed.createComponent(Purchase);
      await refresh();
      const watching = () =>
        [...FakeIntersectionObserver.instances]
          .reverse()
          .find((o) => o.target?.matches('[type="submit"]'))!;
      const under = async (covered: boolean) => {
        watching().emit(covered);
        await refresh();
      };

      await under(true);
      expect(button()).toBeNull();
      await under(false);
      expect(button()).not.toBeNull();

      // Only the button's own square of the viewport is watched, and again after a resize.
      const page = document.documentElement;
      vi.spyOn(page, 'clientWidth', 'get').mockReturnValue(1024);
      vi.spyOn(page, 'clientHeight', 'get').mockReturnValue(768);
      const first = watching();
      window.dispatchEvent(new Event('resize'));
      expect(first.disconnected).toBe(true);
      expect(watching().options?.rootMargin).toBe('-708px -16px -16px -964px');

      await under(true);
      purchase.destroy();
      await refresh();
      expect(button()).not.toBeNull();
      expect(watching().disconnected).toBe(true);
    });

    it('stays while it has keyboard focus, then steps aside', async () => {
      await open('/cart');
      await scrollPast();
      const purchase = TestBed.createComponent(Purchase);
      await refresh();
      // Creating a second component takes the first one's element out of the document.
      document.body.append(root);
      button()!.focus();
      FakeIntersectionObserver.watching('[type="submit"]').emit(true);
      await refresh();
      expect(button()).not.toBeNull();

      button()!.blur();
      await refresh();
      expect(button()).toBeNull();
      purchase.destroy();
    });

    it('stops watching the page when destroyed', async () => {
      const standalone = TestBed.createComponent(BackToTop);
      await standalone.whenStable();
      const observer = FakeIntersectionObserver.watching('div');
      standalone.destroy();
      expect(observer.disconnected).toBe(true);
    });
  });

  afterEach(() => root?.remove());
});
