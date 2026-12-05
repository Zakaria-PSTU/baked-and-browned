import { HttpErrorResponse } from '@angular/common/http';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import type { Category, Product } from '../../core/api/generated/models';
import { CATEGORY_IMAGES, HOME_TILES } from '../../layout/category-media';
import { fakeBrowser, type FakeMedia } from '../../layout/fake-browser.testing';
import { REDUCED_MOTION } from '../../layout/media-query';
import { CartStore } from '../cart/cart-store';
import { CatalogApi } from '../catalog/catalog-api';
import { DEFAULT_HOME_CONTENT, HOME_CONTENT, type HomeContent } from './home-content';
import { HomePage } from './home-page';
import { SIGNATURE_CONCURRENCY, readSignature, signatureSlugs } from './signature-products';

const settle = () => new Promise((resolve) => setTimeout(resolve));

const category = (slug: string): Category => ({ id: slug, slug, name: slug });
const ALL = [...HOME_TILES.map((t) => t.slug), 'artisan-breads', 'pound-cake'].map(category);

const product = (slug: string, extra: Partial<Product> = {}): Product => ({
  id: `id-${slug}`,
  slug,
  name: `Test ${slug}`,
  description: `Description of ${slug}`,
  categoryId: 'c1',
  basePrice: 1234,
  currency: 'BDT',
  minLeadHours: 24,
  customizationGroups: [],
  disallowedCombinations: [],
  ...extra,
});

const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));

describe('HomePage', () => {
  let fixture: ComponentFixture<HomePage>;
  let root: HTMLElement;
  let media: FakeMedia;
  let categories: () => Observable<Category[]>;
  let read: (slug: string) => Observable<Product>;
  let asked: string[];
  let listed: number;

  beforeEach(() => {
    localStorage.clear();
    media = fakeBrowser({ '(min-width: 64rem)': true });
    categories = () => of(ALL);
    read = (slug) => of(product(slug));
    asked = [];
    listed = 0;
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function refresh(): Promise<void> {
    await settle();
    fixture.detectChanges();
  }

  async function create(
    content: Partial<HomeContent> = {},
    images: Record<string, { src: string; width: number; height: number }> = {},
  ): Promise<void> {
    TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideRouter([]),
        {
          provide: CatalogApi,
          useValue: {
            categories: () => categories(),
            product: (slug: string) => {
              asked.push(slug);
              return read(slug);
            },
            products: () => {
              listed++;
              return of({ items: [] });
            },
          },
        },
        { provide: HOME_CONTENT, useValue: { ...DEFAULT_HOME_CONTENT, ...content } },
        { provide: CATEGORY_IMAGES, useValue: images },
      ],
    });
    fixture = TestBed.createComponent(HomePage);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await refresh();
  }

  const all = <T extends Element = HTMLElement>(selector: string) => [
    ...root.querySelectorAll<T>(selector),
  ];
  const tiles = () => all<HTMLAnchorElement>('bb-collection-grid bb-category-tile a');
  const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find(
      (b) => b.getAttribute('aria-label') === label || text(b) === label,
    )!;

  it('ships with nothing unapproved turned on', () => {
    expect(DEFAULT_HOME_CONTENT.signatureSlugs).toEqual([]);
    expect(DEFAULT_HOME_CONTENT.banner.published).toBe(false);
    expect(DEFAULT_HOME_CONTENT.banner.image).toBeNull();
    expect(DEFAULT_HOME_CONTENT.services.filter((s) => s.published).map((s) => s.id)).toEqual([
      'payment',
      'orders',
      'help',
    ]);
    expect(TestBed.inject(CATEGORY_IMAGES)).toEqual({});
  });

  describe('collections', () => {
    it('shows the seven configured tiles in order and a Full Menu square', async () => {
      await create();
      expect(text(root.querySelector('h2#collections'))).toBe(
        'Discover the world of Baked & Browned',
      );
      expect(tiles().map(text)).toEqual([
        'Brownies',
        'Cakes',
        'Bomboloni',
        'Cookies',
        'Swiss Rolls',
        'Cheesecakes',
        'Brioche & Buns',
      ]);
      expect(tiles()[1]?.getAttribute('href')).toBe('/menu?category=signature-cakes');
      expect(root.querySelector('bb-collection-grid a[href="/menu"]')?.textContent?.trim()).toBe(
        'Full menu',
      );
      // Three large tiles, then four smaller ones.
      const widths = all('[data-testid="collection-grid"] > li')
        .slice(0, 7)
        .map((li) => li.className);
      expect(widths.slice(0, 3)).toEqual(Array(3).fill('md:col-span-4'));
      expect(widths.slice(3)).toEqual(Array(4).fill('md:col-span-3'));
    });

    it('drops tiles for categories that do not exist, and then the Full Menu square', async () => {
      categories = () => of([category('brownies'), category('swiss-roll')]);
      await create();
      expect(tiles().map(text)).toEqual(['Brownies', 'Swiss Rolls']);
      expect(root.querySelector('bb-collection-grid a[href="/menu"]')).toBeNull();
    });

    it('says so, and links to the menu, when no configured category exists', async () => {
      categories = () => of([]);
      await create();
      expect(root.textContent).toContain('Our collections are currently unavailable.');
      expect(root.querySelector('bb-collection-grid a[href="/menu"]')).not.toBeNull();
    });

    it('shows placeholders while loading', async () => {
      categories = () => new Subject<Category[]>();
      await create();
      expect(root.textContent).toContain('Loading collections…');
      expect(tiles()).toEqual([]);
    });

    it('offers to try again after a failure', async () => {
      let fail = true;
      categories = () => (fail ? failure(500) : of(ALL));
      await create();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain(
        'We could not load our collections.',
      );
      fail = false;
      button('Try again').click();
      await refresh();
      expect(tiles()).toHaveLength(7);
    });

    it('uses the configured photograph, and a neutral square without one or if it fails', async () => {
      await create({}, { brownies: { src: '/media/categories/a.webp', width: 800, height: 600 } });
      const [brownies, cakes] = tiles();
      const image = brownies!.querySelector('img')!;
      expect(image.getAttribute('src')).toBe('/media/categories/a.webp');
      expect(image.getAttribute('loading')).toBe('lazy');
      expect(image.getAttribute('alt')).toBe('');
      expect(cakes!.querySelector('img')).toBeNull();

      image.dispatchEvent(new Event('error'));
      fixture.detectChanges();
      expect(brownies!.querySelector('img')).toBeNull();
      expect(text(brownies!)).toBe('Brownies');
    });
  });

  describe('signature creations', () => {
    const section = () => root.querySelector('[data-testid="signature-section"]');
    const cards = () => all('bb-signature-slider li.card');
    const names = () => cards().map((card) => text(card.querySelector('h3')));
    const slugs = (count: number) => Array.from({ length: count }, (_, i) => `p${i + 1}`);

    it('is absent, and asks for no product, with nothing configured', async () => {
      await create();
      expect(section()).toBeNull();
      expect(asked).toEqual([]);
      expect(listed).toBe(0);
    });

    it('shows real product details in the configured order, with no price', async () => {
      await create({ signatureSlugs: ['b', 'a'] });
      expect(text(root.querySelector('#signature-title'))).toBe('Discover our signature creations');
      expect(names()).toEqual(['Test b', 'Test a']);
      expect(cards()[0]?.textContent).toContain('Description of b');
      expect(section()?.textContent).not.toMatch(/৳|BDT|1,?234/);
      expect(asked).toEqual(['b', 'a']);
      expect(listed).toBe(0);
    });

    it('sends ORDER to the product page without adding anything to the cart', async () => {
      await create({ signatureSlugs: ['a'] });
      const order = cards()[0]!.querySelector<HTMLAnchorElement>('a')!;
      expect(order.getAttribute('href')).toBe('/products/a');
      expect(order.getAttribute('aria-label')).toBe('Order Test a');
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      order.click();
      expect(navigate).toHaveBeenCalled();
      expect(TestBed.inject(CartStore).items()).toEqual([]);
    });

    it('shows a neutral square for a missing or broken picture', async () => {
      read = (slug) =>
        of(product(slug, slug === 'a' ? { imageUrl: 'https://img.example.test/a.webp' } : {}));
      await create({ signatureSlugs: ['a', 'b'] });
      expect(cards()[0]?.querySelector('img')?.getAttribute('alt')).toBe('Test a');
      expect(cards()[1]?.querySelector('img')).toBeNull();
      cards()[0]!.querySelector('img')!.dispatchEvent(new Event('error'));
      fixture.detectChanges();
      expect(cards()[0]?.querySelector('img')).toBeNull();
    });

    it('leaves out a missing product silently and never repeats one', async () => {
      read = (slug) => (slug === 'gone' ? failure(404) : of(product(slug)));
      await create({ signatureSlugs: ['a', 'gone', 'a', 'b'] });
      expect(names()).toEqual(['Test a', 'Test b']);
      expect(asked).toEqual(['a', 'gone', 'b']);
      expect(root.querySelector('bb-signature-slider [role="alert"]')).toBeNull();
    });

    it('hides the section when every configured product is missing', async () => {
      read = () => failure(404);
      await create({ signatureSlugs: ['a', 'b'] });
      expect(section()).toBeNull();
    });

    it('reports a passing failure and retries only what failed', async () => {
      let down = true;
      read = (slug) => (slug === 'b' && down ? failure(503) : of(product(slug)));
      await create({ signatureSlugs: ['a', 'b'] });
      expect(names()).toEqual(['Test a']);
      expect(root.querySelector('bb-signature-slider [role="alert"]')?.textContent).toContain(
        'Some creations could not be loaded.',
      );
      down = false;
      asked = [];
      button('Try again').click();
      await refresh();
      expect(asked).toEqual(['b']);
      expect(names()).toEqual(['Test a', 'Test b']);
      expect(root.querySelector('bb-signature-slider [role="alert"]')).toBeNull();
    });

    it('has no arrows or dots when everything fits', async () => {
      await create({ signatureSlugs: slugs(5) });
      expect(cards()).toHaveLength(5);
      expect(root.querySelector('.arrow')).toBeNull();
      expect(root.querySelector('.dot')).toBeNull();
    });

    it('pages with arrows and dots, five across on a desktop and two on a phone', async () => {
      const scrolled = vi.fn();
      Element.prototype.scrollTo = scrolled;
      try {
        await create({ signatureSlugs: slugs(12) });
        expect(cards()).toHaveLength(10);
        expect(all('.dot')).toHaveLength(2);
        const previous = button('Previous creations');
        const next = button('Next creations');
        expect(previous.getAttribute('aria-disabled')).toBe('true');
        next.click();
        fixture.detectChanges();
        expect(next.getAttribute('aria-disabled')).toBe('true');
        expect(all('.dot')[1]?.getAttribute('aria-current')).toBe('true');
        expect(scrolled).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'smooth' }));

        media.set(REDUCED_MOTION, true);
        previous.click();
        fixture.detectChanges();
        expect(scrolled).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'auto' }));

        media.set('(min-width: 64rem)', false);
        media.set('(min-width: 48rem)', false);
        fixture.detectChanges();
        expect(all('.dot')).toHaveLength(5);
      } finally {
        Reflect.deleteProperty(Element.prototype, 'scrollTo');
      }
    });
  });

  describe('banner and service strip', () => {
    const banner = () => root.querySelector('[data-testid="editorial-banner"]');
    const published = { ...DEFAULT_HOME_CONTENT.banner, published: true };

    it('keeps an unpublished banner off the page', async () => {
      await create();
      expect(banner()).toBeNull();
    });

    it('shows a published banner with a link to the menu, with or without a picture', async () => {
      await create({ banner: published });
      expect(text(banner()!.querySelector('h2'))).toBe('A story in every creation');
      expect(banner()?.querySelector('a')?.getAttribute('href')).toBe('/menu');
      expect(banner()?.querySelector('img')).toBeNull();
    });

    it('drops a banner picture that fails and keeps the words', async () => {
      await create({
        banner: { ...published, image: { src: '/media/x.webp', width: 800, height: 600 } },
      });
      banner()!.querySelector('img')!.dispatchEvent(new Event('error'));
      fixture.detectChanges();
      expect(banner()?.querySelector('img')).toBeNull();
      expect(banner()?.querySelector('h2')).not.toBeNull();
    });

    it('shows only published service notes, with real destinations', async () => {
      await create();
      const strip = root.querySelector('[data-testid="service-strip"]')!;
      expect(strip.textContent).not.toContain('Choose your slot');
      expect(strip.textContent).toContain('View available methods at checkout');
      expect([...strip.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
        '/orders',
        'https://www.facebook.com/baked.browned',
      ]);
      expect(strip.textContent).not.toMatch(/cash on delivery|track|guarantee|fresh|ingredient/i);
    });

    it('has no strip when nothing is published', async () => {
      await create({ services: [] });
      expect(root.querySelector('[data-testid="service-strip"]')).toBeNull();
    });
  });
});

describe('reading signature products', () => {
  it('trims, de-duplicates and limits the configured slugs to ten', () => {
    const many = Array.from({ length: 14 }, (_, i) => `p${i}`);
    expect(signatureSlugs([' a ', 'a', '', 'b'])).toEqual(['a', 'b']);
    expect(signatureSlugs(many)).toEqual(many.slice(0, 10));
  });

  it('has only a few requests in flight at once', () => {
    const open: Subject<Product>[] = [];
    let done = 0;
    readSignature(['a', 'b', 'c', 'd', 'e'], () => {
      const request = new Subject<Product>();
      open.push(request);
      return request;
    }).subscribe((result) => (done = result.found.size));

    expect(open).toHaveLength(SIGNATURE_CONCURRENCY);
    for (let i = 0; i < 5; i++) {
      open[i]!.next(product(`p${i}`));
      open[i]!.complete();
    }
    expect(open).toHaveLength(5);
    expect(done).toBe(5);
  });
});
