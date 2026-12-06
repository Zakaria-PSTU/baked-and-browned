import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { requireAdmin } from '../../core/auth/auth.guards';
import { AdminCategoriesPage } from './admin-categories-page';
import { category, settle, stale } from './admin-catalogue.testing';

const URL = '/api/v1/admin/categories';

describe('AdminCategoriesPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminCategoriesPage>;
  let root: HTMLElement;

  const q = <T extends Element>(sel: string) => root.querySelector<T>(sel);
  const button = (label: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!;
  const type = async (sel: string, value: string) => {
    const el = q<HTMLInputElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const open = async (
    list = [
      category(),
      category({ id: 'c2', name: 'Cakes', slug: 'cakes', sortOrder: 0, version: 1 }),
    ],
  ) => {
    await settle();
    http.expectOne(URL).flush(list);
    await fixture.whenStable();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminCategoriesPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('is behind the admin guard', () => {
    for (const path of ['admin/categories', 'admin/products', 'admin/products/:productId']) {
      expect(routes.find((r) => r.path === path)?.canMatch).toEqual([requireAdmin]);
    }
  });

  it('lists categories in sort order and shows an empty state', async () => {
    await open();
    expect(
      [...root.querySelectorAll('[data-testid="category"] p.font-medium')].map(
        (p) => p.textContent,
      ),
    ).toEqual(['Cakes', 'Brownies']);
  });

  it('says so when there are no categories, and when loading fails', async () => {
    await open([]);
    expect(q('[data-testid="no-categories"]')).not.toBeNull();
  });

  it('shows an error with a retry when the list cannot be loaded', async () => {
    await settle();
    http.expectOne(URL).flush(null, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(q('[role="alert"]')?.textContent).toContain('could not load');
  });

  it('validates before sending anything', async () => {
    await open();
    q<HTMLButtonElement>('[data-testid="new-category"]')!.click();
    await fixture.whenStable();
    await type('#cat-slug', 'Bad Slug');
    button('Save category').click();
    await fixture.whenStable();
    expect(root.textContent).toContain('Enter a name of 2 to 100 characters');
    expect(root.textContent).toContain('lowercase letters');
    http.expectNone(URL);
  });

  it('creates a category, suggesting the slug from the name, without a version', async () => {
    await open();
    q<HTMLButtonElement>('[data-testid="new-category"]')!.click();
    await fixture.whenStable();
    await type('#cat-name', 'Tea Cakes');
    expect(q<HTMLInputElement>('#cat-slug')!.value).toBe('tea-cakes');
    await type('#cat-sort', '5');
    button('Save category').click();
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      name: 'Tea Cakes',
      slug: 'tea-cakes',
      sortOrder: 5,
      active: true,
    });
    req.flush(category({ id: 'c3', name: 'Tea Cakes' }), { status: 201, statusText: 'Created' });
    await settle();
    http.expectOne(URL).flush([]);
    await fixture.whenStable();
    expect(q('[role="status"]')?.textContent).toContain('Tea Cakes was created');
  });

  it('edits with the whole record and the loaded version', async () => {
    await open();
    button('Edit Brownies').click();
    await fixture.whenStable();
    await type('#cat-sort', '9');
    button('Save category').click();
    const req = http.expectOne(`${URL}/c1`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({
      name: 'Brownies',
      slug: 'brownies',
      sortOrder: 9,
      active: true,
      version: 3,
    });
    req.flush(category({ sortOrder: 9, version: 4 }));
    await settle();
    http.expectOne(URL).flush([]);
    await fixture.whenStable();
  });

  it('hides a category with the whole record and its version', async () => {
    await open();
    button('Hide Brownies').click();
    const req = http.expectOne(`${URL}/c1`);
    expect(req.request.body).toEqual({
      name: 'Brownies',
      slug: 'brownies',
      sortOrder: 1,
      active: false,
      version: 3,
    });
    req.flush(category({ active: false, version: 4 }));
    await settle();
    http.expectOne(URL).flush([]);
    await fixture.whenStable();
    expect(q('[role="status"]')?.textContent).toContain('hidden');
  });

  it('keeps the edits on a stale version and replaces them only when asked', async () => {
    await open();
    button('Edit Brownies').click();
    await fixture.whenStable();
    await type('#cat-name', 'My new name');
    button('Save category').click();
    const req = http.expectOne(`${URL}/c1`);
    const s = stale();
    req.flush(s.body, s.init);
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.getAttribute('data-kind')).toBe('stale');
    expect(q<HTMLInputElement>('#cat-name')!.value).toBe('My new name');

    q<HTMLButtonElement>('[data-testid="load-latest"]')!.click();
    await settle();
    http.expectOne(URL).flush([category({ name: 'Server name', version: 4 })]);
    await settle();
    http.expectOne(URL).flush([category({ name: 'Server name', version: 4 })]);
    await fixture.whenStable();
    expect(q<HTMLInputElement>('#cat-name')!.value).toBe('Server name');
  });

  it('shows another failure (such as a taken slug) as the server wrote it', async () => {
    await open();
    button('Edit Brownies').click();
    await fixture.whenStable();
    button('Save category').click();
    http.expectOne(`${URL}/c1`).flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'SLUG_TAKEN',
        detail: 'Another category uses this slug.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.getAttribute('data-kind')).toBe('other');
    expect(q('[data-testid="save-failure"]')?.textContent).toContain(
      'Another category uses this slug.',
    );
    expect(q('[data-testid="load-latest"]')).toBeNull();
  });
});
