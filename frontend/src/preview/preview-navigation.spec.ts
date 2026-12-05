import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { CartStore } from '../app/features/cart/cart-store';
import { CatalogPage } from '../app/features/catalog/catalog-page';
import { ProductPage } from '../app/features/catalog/product-page';
import { HomePage } from '../app/features/home/home-page';
import { fakeBrowser } from '../app/layout/fake-browser.testing';
import { MobileDrawer } from '../app/layout/mobile-drawer';
import { SiteFooter } from '../app/layout/site-footer';
import { SiteHeader } from '../app/layout/site-header';
import {
  PREVIEW_CATEGORY_NOTE,
  PREVIEW_PRODUCT_NOTE,
  previewProviders,
} from './preview-providers.local';

const settle = () => new Promise((resolve) => setTimeout(resolve));

const REAL_CATEGORY = { id: 'c1', slug: 'brownies', name: 'Brownies' };
const REAL_SLUG = 'classic-fudge-brownie';
const REAL_PRODUCT = {
  id: 'p1',
  slug: REAL_SLUG,
  name: 'Genuine Brownie',
  imageUrl: 'https://img.test/real.webp',
  basePrice: 100,
  categoryId: 'c1',
  currency: 'BDT',
  customizationGroups: [],
  disallowedCombinations: [],
  minLeadHours: 24,
};

describe('local preview navigation', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<unknown>;
  let root: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    fakeBrowser({ '(min-width: 64rem)': true });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  function create<T>(component: Type<T>, preview = true, inputs: Record<string, unknown> = {}) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...previewProviders(preview),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const created = TestBed.createComponent(component);
    for (const [name, value] of Object.entries(inputs)) {
      created.componentRef.setInput(name, value);
    }
    fixture = created;
    root = created.nativeElement as HTMLElement;
    created.detectChanges();
  }

  async function refresh(): Promise<void> {
    await settle();
    fixture.detectChanges();
  }

  async function answerCategories(body: object[] | 'fail' = [REAL_CATEGORY]): Promise<void> {
    for (const request of http.match('/api/v1/categories')) {
      if (body === 'fail') request.flush({}, { status: 500, statusText: 'Server error' });
      else request.flush(body);
    }
    await refresh();
  }

  /** Answers the signature lookups: the one genuine product, and `missing` for the rest. */
  async function answerProducts(missing = 404): Promise<void> {
    let pending = http.match((r) => r.url.startsWith('/api/v1/products/'));
    while (pending.length > 0) {
      for (const request of pending) {
        if (request.request.url.endsWith(REAL_SLUG)) request.flush(REAL_PRODUCT);
        else request.flush({}, { status: missing, statusText: 'No' });
      }
      await refresh();
      pending = http.match((r) => r.url.startsWith('/api/v1/products/'));
    }
  }

  const all = <T extends Element = HTMLElement>(selector: string) => [
    ...root.querySelectorAll<T>(selector),
  ];
  const categoryHrefs = (scope = '') =>
    all<HTMLAnchorElement>(`${scope} a[href^="/menu?category="]`).map((a) =>
      a.getAttribute('href'),
    );

  it('keeps ORDER for a genuine product, with its own picture', async () => {
    create(HomePage);
    await answerCategories();
    await answerProducts();

    const link = root.querySelector('a[aria-label="Order Genuine Brownie"]')!;
    expect(link.getAttribute('href')).toBe(`/products/${REAL_SLUG}`);
    const card = link.closest('li')!;
    expect(card.querySelector('img')?.getAttribute('src')).toBe(REAL_PRODUCT.imageUrl);
    expect(card.textContent).not.toContain('Preview only');
  });

  it('disables ORDER for illustrative products and says why', async () => {
    create(HomePage);
    await answerCategories();
    await answerProducts();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');

    const buttons = all<HTMLButtonElement>('button[aria-label^="Order "]');
    expect(buttons.length).toBe(5);
    expect(all('a[href^="/products/"]').length).toBe(1);
    for (const button of buttons) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.type).toBe('button');
      const note = root.querySelector(`[id="${button.getAttribute('aria-describedby')}"]`);
      expect(note?.textContent?.trim()).toBe(PREVIEW_PRODUCT_NOTE.long);
      button.click();
    }
    await refresh();

    expect(navigate).not.toHaveBeenCalled();
    expect(TestBed.inject(CartStore).items()).toEqual([]);
    http.expectNone((r) => r.method !== 'GET');
    http.expectNone((r) => /cart|checkout|orders/.test(r.url));
  });

  it('does not turn a product API failure into an illustrative product', async () => {
    create(HomePage);
    await answerCategories();
    await answerProducts(500);

    expect(all('button[aria-label^="Order "]')).toEqual([]);
    expect(all('a[href^="/products/"]').length).toBe(1);
    expect(root.textContent).toContain('Some creations could not be loaded.');
  });

  it('links only genuine categories from the home tiles', async () => {
    create(HomePage);
    await answerCategories();
    await answerProducts();

    const grid = '[data-testid="collection-grid"]';
    expect(categoryHrefs(grid)).toEqual(['/menu?category=brownies']);
    expect(all(`${grid} bb-category-tile`).length).toBe(7);
    expect(all(`${grid} bb-category-tile img`).length).toBe(7);
    expect(root.querySelector(grid)?.textContent).toContain(PREVIEW_CATEGORY_NOTE.long);
    expect(all(`${grid} a[href="/menu"]`).length).toBe(1);
  });

  it('does not turn a category API failure into illustrative categories', async () => {
    create(HomePage);
    await answerCategories('fail');
    await answerProducts();

    expect(all('bb-category-tile')).toEqual([]);
    expect(root.textContent).toContain('We could not load our collections.');
  });

  it('applies the same rule to the desktop row and the mega menu', async () => {
    create(SiteHeader);
    await answerCategories();
    all<HTMLButtonElement>('button')
      .find((b) => b.textContent?.trim() === 'Collections')!
      .click();
    await refresh();

    // The row link, the list link and the tile: all for the one genuine category.
    expect(categoryHrefs()).toEqual(Array(3).fill('/menu?category=brownies'));
    expect(root.querySelector('[data-testid="mega-menu"]')?.textContent).toContain('Preview only');
    expect(root.querySelector('[data-testid="category-nav"]')?.textContent).toContain(
      PREVIEW_CATEGORY_NOTE.long,
    );
    expect(root.querySelector('[data-testid="mega-menu"] a[href="/menu"]')).not.toBeNull();
  });

  it('marks unavailable row items visibly and describes them as disabled links', async () => {
    create(SiteHeader);
    await answerCategories();

    const row = '[data-testid="category-nav"]';
    const disabled = all(`${row} [role="link"]`);
    expect(disabled.length).toBe(3);
    for (const item of disabled) {
      expect(item.getAttribute('aria-disabled')).toBe('true');
      expect(item.getAttribute('href')).toBeNull();
      expect(item.tabIndex).toBe(0);
      const badge = item.querySelector('[aria-hidden="true"]');
      expect(badge?.textContent?.trim()).toBe(PREVIEW_CATEGORY_NOTE.badge);
      const note = root.querySelector(`[id="${item.getAttribute('aria-describedby')}"]`);
      expect(note?.textContent?.trim()).toBe(PREVIEW_CATEGORY_NOTE.long);
    }
    const genuine = root.querySelector(`${row} a[href="/menu?category=brownies"]`);
    expect(genuine?.textContent?.trim()).toBe('Brownies');
  });

  it('shows a short tile note on phones and keeps the full one for assistive technology', async () => {
    create(HomePage);
    await answerCategories();
    await answerProducts();

    const tile = root.querySelector('[data-testid="collection-grid"] bb-category-tile > div')!;
    const short = tile.querySelector('span[aria-hidden="true"][class~="md:hidden"]');
    expect(short?.textContent?.trim()).toBe(PREVIEW_CATEGORY_NOTE.short);
    expect(tile.querySelector('.sr-only')?.textContent?.trim()).toBe(PREVIEW_CATEGORY_NOTE.long);
    expect(tile.querySelector('.bb-tile-caption')).not.toBeNull();
  });

  it.each([
    [
      'drawer',
      MobileDrawer,
      { signedIn: false, isAdmin: false, activeCategory: null, allActive: false },
    ],
    ['footer', SiteFooter, {}],
  ] as const)('applies the same rule to the %s', async (_, component, inputs) => {
    create(component as Type<unknown>, true, inputs);
    await answerCategories();

    expect(categoryHrefs()).toEqual(['/menu?category=brownies']);
    expect(root.textContent).toContain('Artisan Breads');
    expect(root.textContent).toContain('Preview only');
    expect(root.querySelector('a[href="/menu"]')).not.toBeNull();
  });

  it('applies the same rule to the catalogue chips', async () => {
    create(CatalogPage);
    await answerCategories();

    expect(categoryHrefs()).toEqual(['/menu?category=brownies']);
    expect(root.textContent).toContain('Artisan Breads · Preview only');
    expect(root.querySelector('a[href="/menu"]')).not.toBeNull();
  });

  it.each([
    [true, null, '/media/preview/product-classic-fudge-brownie.png'],
    [true, 'https://img.test/real.webp', 'https://img.test/real.webp'],
    [false, null, undefined],
  ])('pictures a product page (preview %s, own picture %s)', async (preview, imageUrl, shown) => {
    create(ProductPage, preview, { slug: REAL_SLUG });
    await settle();
    http.expectOne(`/api/v1/products/${REAL_SLUG}`).flush({ ...REAL_PRODUCT, imageUrl });
    await refresh();

    expect(root.querySelector('img')?.getAttribute('src')).toBe(shown);
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Genuine Brownie');
  });

  it('shows no marker in an ordinary header', async () => {
    create(SiteHeader, false);
    await answerCategories([REAL_CATEGORY]);

    expect(all('[role="link"]')).toEqual([]);
    expect(root.textContent).not.toContain('Preview');
  });

  it('changes nothing in an ordinary build', async () => {
    create(SiteFooter, false);
    await answerCategories([REAL_CATEGORY, { id: 'preview-x', slug: 'pound-cake', name: 'Pound' }]);

    expect(categoryHrefs()).toEqual(['/menu?category=brownies', '/menu?category=pound-cake']);
    expect(root.textContent).not.toContain('Preview only');
  });
});
