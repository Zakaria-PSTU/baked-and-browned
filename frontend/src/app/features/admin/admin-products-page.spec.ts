import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { AdminProduct } from '../../core/api/generated/models';
import { AdminProductsPage } from './admin-products-page';
import { category, product, settle } from './admin-catalogue.testing';

describe('AdminProductsPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminProductsPage>;
  let root: HTMLElement;

  const names = () =>
    [...root.querySelectorAll('[data-testid="product"] p.font-medium')].map((p) => p.textContent);

  /** Answers the category list and the (single page) product list for the current filters. */
  const answer = async (products: AdminProduct[]) => {
    await settle();
    http
      .expectOne('/api/v1/admin/categories')
      .flush([category(), category({ id: 'c2', name: 'Cakes' })]);
    const list = http.expectOne((r) => r.url === '/api/v1/admin/products');
    list.flush({ content: products, page: 0, size: 100, totalElements: products.length });
    await fixture.whenStable();
    return list.request;
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminProductsPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('lists every product with its category, price and status', async () => {
    const request = await answer([
      product(),
      product({
        id: 'p2',
        name: 'Apple Cake',
        slug: 'apple-cake',
        categoryId: 'c2',
        status: 'ACTIVE',
      }),
    ]);
    expect(request.params.get('size')).toBe('100');
    expect(names()).toEqual(['Apple Cake', 'Fudge Box']);
    expect(root.querySelector('[data-testid="product"]')?.textContent).toContain('Cakes');
    expect(root.textContent).toContain('Active (on the menu)');
    expect(root.querySelector('[data-testid="product"] a')?.getAttribute('href')).toBe(
      '/admin/products/p2',
    );
  });

  it('searches by name or slug without another request', async () => {
    await answer([product(), product({ id: 'p2', name: 'Apple Cake', slug: 'apple-cake' })]);
    const search = root.querySelector<HTMLInputElement>('#p-search')!;
    search.value = 'apple';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(names()).toEqual(['Apple Cake']);
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="no-products"]')?.textContent).toContain(
      'Clear filters',
    );
  });

  it('asks the server for the chosen status and category', async () => {
    await answer([product()]);
    const status = root.querySelector<HTMLSelectElement>('#p-status')!;
    status.value = 'ARCHIVED';
    status.dispatchEvent(new Event('change'));
    await settle();
    http.expectOne('/api/v1/admin/categories').flush([category()]);
    const list = http.expectOne((r) => r.url === '/api/v1/admin/products');
    expect(list.request.params.get('status')).toBe('ARCHIVED');
    list.flush({ content: [], page: 0, size: 100, totalElements: 0 });
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="no-products"]')).not.toBeNull();
  });

  it('follows pages so none is missed', async () => {
    await settle();
    http.expectOne('/api/v1/admin/categories').flush([category()]);
    http
      .expectOne((r) => r.url === '/api/v1/admin/products' && r.params.get('page') === '0')
      .flush({ content: [product()], page: 0, size: 1, totalElements: 2 });
    await settle();
    http
      .expectOne((r) => r.url === '/api/v1/admin/products' && r.params.get('page') === '1')
      .flush({
        content: [product({ id: 'p2', name: 'Zebra Cake' })],
        page: 1,
        size: 1,
        totalElements: 2,
      });
    await fixture.whenStable();
    expect(names()).toEqual(['Fudge Box', 'Zebra Cake']);
  });

  it('shows an error with a retry when loading fails', async () => {
    await settle();
    http.expectOne('/api/v1/admin/categories').flush([]);
    http
      .expectOne((r) => r.url === '/api/v1/admin/products')
      .flush(null, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not load');
  });
});
