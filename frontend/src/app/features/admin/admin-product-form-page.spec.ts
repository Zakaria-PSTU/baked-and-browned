import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AdminProductFormPage } from './admin-product-form-page';
import { category, product, settle, stale } from './admin-catalogue.testing';

const P = '/api/v1/admin/products/p1';

describe('AdminProductFormPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminProductFormPage>;
  let root: HTMLElement;
  let navigate: ReturnType<typeof vi.spyOn>;

  const q = <T extends Element>(sel: string) => root.querySelector<T>(sel);
  const type = async (sel: string, value: string) => {
    const el = q<HTMLInputElement | HTMLSelectElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input'));
    await fixture.whenStable();
  };
  const submit = async () => {
    q<HTMLButtonElement>('[data-testid="save"]')!.click();
    await fixture.whenStable();
  };
  const open = async (id: string, loaded: ReturnType<typeof product> | null) => {
    fixture.componentRef.setInput('productId', id);
    await settle();
    http
      .expectOne('/api/v1/admin/categories')
      .flush([category(), category({ id: 'c2', name: 'Cakes' })]);
    if (loaded) {
      http.expectOne(P).flush(loaded);
    }
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(AdminProductFormPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('creates a draft with no version and goes to its edit page', async () => {
    await open('new', null);
    expect(q<HTMLSelectElement>('#p-status')!.value).toBe('DRAFT');
    await type('#p-name', 'Chocolate Tart');
    expect(q<HTMLInputElement>('#p-slug')!.value).toBe('chocolate-tart');
    await type('#p-price', '980.50');
    await type('#p-image', 'https://img.example/tart.jpg');
    await submit();
    const req = http.expectOne('/api/v1/admin/products');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      categoryId: 'c1',
      name: 'Chocolate Tart',
      slug: 'chocolate-tart',
      basePrice: 980.5,
      minLeadHours: 24,
      productionUnits: 1,
      cancellationCutoffHours: 24,
      imageUrl: 'https://img.example/tart.jpg',
      status: 'DRAFT',
    });
    req.flush(product({ id: 'p9', name: 'Chocolate Tart' }), {
      status: 201,
      statusText: 'Created',
    });
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith(['/admin/products', 'p9'], { replaceUrl: true });
    expect(q('[role="status"]')?.textContent).toContain('created as draft');
  });

  it('refuses invalid fields locally, including a non-HTTPS image', async () => {
    await open('new', null);
    await type('#p-price', '12.345');
    await type('#p-image', 'http://img.example/a.jpg');
    await type('#p-units', '0');
    await submit();
    expect(root.textContent).toContain('Enter the price in taka');
    expect(root.textContent).toContain('must start with https://');
    expect(root.textContent).toContain('1 or more');
    expect(root.textContent).toContain('Enter a name');
    http.expectNone('/api/v1/admin/products');
  });

  it('sends the whole record and the loaded version when editing the price', async () => {
    await open('p1', product());
    expect(q<HTMLInputElement>('#p-price')!.value).toBe('1250');
    await type('#p-price', '1300');
    await submit();
    const req = http.expectOne(P);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({
      categoryId: 'c1',
      name: 'Fudge Box',
      slug: 'fudge-box',
      description: 'Rich',
      basePrice: 1300,
      minLeadHours: 24,
      productionUnits: 2,
      cancellationCutoffHours: 12,
      imageUrl: 'https://img.example/fudge.jpg',
      status: 'DRAFT',
      version: 7,
    });
    req.flush(product({ basePrice: 1300, version: 8 }));
    await fixture.whenStable();
    expect(q('[role="status"]')?.textContent).toContain('was saved');
    // The next save builds on the version just returned.
    await type('#p-price', '1310');
    await submit();
    const next = http.expectOne(P);
    expect(next.request.body.version).toBe(8);
    next.flush(product({ version: 9 }));
  });

  it('lists what is incomplete before publishing, and publishes only after a second click', async () => {
    await open('p1', product({ imageUrl: null }));
    await type('#p-status', 'ACTIVE');
    await submit();
    http.expectOne('/api/v1/admin/products/p1/ingredients').flush([]);
    await fixture.whenStable();
    const warnings = q('[data-testid="publish-warnings"]')!.textContent!;
    expect(warnings).toContain('No recipe is set');
    expect(warnings).toContain('no customization groups');
    expect(warnings).toContain('no image');
    http.expectNone(P);

    // A double click sends one request.
    q<HTMLButtonElement>('[data-testid="publish-anyway"]')!.click();
    q<HTMLButtonElement>('[data-testid="publish-anyway"]')?.click();
    const req = http.expectOne(P);
    expect(req.request.body.status).toBe('ACTIVE');
    req.flush(product({ status: 'ACTIVE', version: 8 }));
    await fixture.whenStable();
  });

  it('does not publish when the admin keeps it as a draft', async () => {
    await open('p1', product());
    await type('#p-status', 'ACTIVE');
    await submit();
    http.expectOne('/api/v1/admin/products/p1/ingredients').flush([]);
    await fixture.whenStable();
    q<HTMLButtonElement>('[data-testid="keep-draft"]')!.click();
    await fixture.whenStable();
    expect(q('[data-testid="publish-warnings"]')).toBeNull();
    expect(q<HTMLSelectElement>('#p-status')!.value).toBe('DRAFT');
    http.expectNone(P);
  });

  it('publishes without a warning step when recipe, groups and image are all present', async () => {
    const complete = product({
      customizationGroups: [{ id: 'g1', name: 'Size' } as never],
    });
    await open('p1', complete);
    await type('#p-status', 'ACTIVE');
    await submit();
    http
      .expectOne('/api/v1/admin/products/p1/ingredients')
      .flush([{ ingredientId: 'i1', quantityPerUnit: 1 }]);
    await fixture.whenStable();
    http.expectOne(P).flush(product({ status: 'ACTIVE', version: 8 }));
  });

  it('archives without the publication check', async () => {
    await open('p1', product({ status: 'ACTIVE' }));
    await type('#p-status', 'ARCHIVED');
    await submit();
    const archive = http.expectOne(P);
    expect(archive.request.body.status).toBe('ARCHIVED');
    archive.flush(product({ status: 'ARCHIVED', version: 8 }));
  });

  it('keeps unsaved edits on 409, and loads the latest only when asked', async () => {
    await open('p1', product());
    await type('#p-price', '1999');
    await submit();
    const s = stale();
    http.expectOne(P).flush(s.body, s.init);
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.getAttribute('data-kind')).toBe('stale');
    expect(q<HTMLInputElement>('#p-price')!.value).toBe('1999');

    q<HTMLButtonElement>('[data-testid="load-latest"]')!.click();
    http.expectOne(P).flush(product({ basePrice: 1500, version: 9 }));
    await fixture.whenStable();
    expect(q<HTMLInputElement>('#p-price')!.value).toBe('1500');
    expect(q('[data-testid="save-failure"]')).toBeNull();
  });

  it('shows a taken slug as the server wrote it, keeping the edits', async () => {
    await open('p1', product());
    await type('#p-slug', 'taken');
    await submit();
    http.expectOne(P).flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'SLUG_TAKEN',
        detail: 'Another product already uses this slug.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.textContent).toContain('already uses this slug');
    expect(q('[data-testid="load-latest"]')).toBeNull();
    expect(q<HTMLInputElement>('#p-slug')!.value).toBe('taken');
  });

  it('shows a network failure without losing the form', async () => {
    await open('p1', product());
    await submit();
    http.expectOne(P).error(new ProgressEvent('error'), { status: 0 });
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.textContent).toContain('Cannot reach');
    expect(q<HTMLInputElement>('#p-name')!.value).toBe('Fudge Box');
  });

  it('says so when the product does not exist or cannot be loaded', async () => {
    fixture.componentRef.setInput('productId', 'p1');
    await settle();
    http.expectOne('/api/v1/admin/categories').flush([]);
    http.expectOne(P).flush(null, { status: 404, statusText: 'Not Found' });
    await fixture.whenStable();
    expect(q('[data-testid="not-found"]')).not.toBeNull();
  });

  it('asks for a category first when none exists', async () => {
    fixture.componentRef.setInput('productId', 'new');
    await settle();
    http.expectOne('/api/v1/admin/categories').flush([]);
    await fixture.whenStable();
    expect(q('[data-testid="no-categories"]')).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-testid="save"]')!.disabled).toBe(true);
  });
});
