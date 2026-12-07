import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AdminRecipeEditor } from './admin-recipe-editor';
import { settle, stale } from './admin-catalogue.testing';

const url = (p: string) => `/api/v1/admin/products/${p}/ingredients`;
const INVENTORY = '/api/v1/admin/inventory';
const stock = [
  { id: 'i1', name: 'Butter', unit: 'g', onHand: 10, reserved: 0, available: 10 },
  { id: 'i2', name: 'Eggs', unit: 'pcs', onHand: 10, reserved: 0, available: 10 },
];
const butter = { ingredientId: 'i1', ingredientName: 'Butter', unit: 'g', quantityPerUnit: 250 };
const tag = (etag: string) => ({ headers: { ETag: etag } });

describe('AdminRecipeEditor', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminRecipeEditor>;
  let root: HTMLElement;

  const q = <T extends Element>(sel: string) => root.querySelector<T>(sel);
  const stable = async () => {
    await settle();
    await fixture.whenStable();
  };
  const click = async (id: string) => {
    q<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();
    await stable();
  };
  const type = async (label: string, value: string) => {
    const el = q<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!;
    el.value = value;
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input'));
    await stable();
  };
  const quantity = () => q<HTMLInputElement>('[aria-label="Quantity 1"]')!.value;
  const saveButton = () => q<HTMLButtonElement>('[data-testid="recipe-save"]')!;
  const open = async (lines: object[] = [butter], etag: string | null = '"3"', id = 'p1') => {
    fixture.componentRef.setInput('productId', id);
    await settle();
    http.expectOne(url(id)).flush(lines, etag === null ? {} : tag(etag));
    http.expectOne(INVENTORY).flush(stock);
    await stable();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminRecipeEditor);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('sends the loaded ETag, then the refreshed one, and only once per submission', async () => {
    await open();
    expect(q('[data-testid="unit"]')!.textContent!.trim()).toBe('g');
    await type('Quantity 1', '12.5');
    saveButton().click();
    saveButton().click();
    const req = http.expectOne(url('p1'));
    expect(req.request.method).toBe('PUT');
    expect(req.request.headers.get('If-Match')).toBe('"3"');
    expect(req.request.body).toEqual([{ ingredientId: 'i1', quantityPerUnit: 12.5 }]);
    req.flush([{ ...butter, quantityPerUnit: 12.5 }], tag('"4"'));
    await stable();
    await click('recipe-save');
    const next = http.expectOne(url('p1'));
    expect(next.request.headers.get('If-Match')).toBe('"4"');
    next.flush([butter], tag('"5"'));
  });

  it('refuses bad quantities, duplicates and unknown ingredients locally', async () => {
    await open([butter, { ...butter, ingredientId: 'gone' }]);
    for (const bad of ['0', '-1', '1.2345', 'x', '']) {
      await type('Quantity 1', bad);
      await click('recipe-save');
      expect(root.textContent).toContain('above 0');
    }
    expect(root.textContent).toContain('not in the inventory');
    await type('Quantity 1', '1');
    await type('Ingredient 2', 'i1');
    await click('recipe-save');
    expect(root.textContent).toContain('more than once');
    http.expectNone(url('p1'));
  });

  it.each([null, 'W/"3"', '3', ''])('blocks saving when the ETag is %j', async (etag) => {
    await open([butter], etag);
    expect(saveButton().disabled).toBe(true);
    expect(q('[data-testid="recipe-blocked"]')!.textContent).toContain('missing or invalid');
    await click('recipe-save');
    http.expectNone(url('p1'));
  });

  it('keeps edits on 409 and requires a reload before resubmitting', async () => {
    await open();
    await type('Quantity 1', '99');
    await click('recipe-save');
    const s = stale();
    http.expectOne(url('p1')).flush(s.body, s.init);
    await stable();
    expect(quantity()).toBe('99');
    expect(saveButton().disabled).toBe(true);

    await click('recipe-reload');
    http.expectOne(url('p1')).flush([{ ...butter, quantityPerUnit: 300 }], tag('"8"'));
    http.expectOne(INVENTORY).flush(stock);
    await stable();
    expect(quantity()).toBe('99');
    expect(q('[data-testid="recipe-review"]')!.textContent).toContain('Butter: 300 g');
    await click('recipe-save');
    const again = http.expectOne(url('p1'));
    expect(again.request.headers.get('If-Match')).toBe('"8"');
    again.flush([{ ...butter, quantityPerUnit: 99 }], tag('"9"'));
  });

  it('clears an existing recipe only after explicit confirmation', async () => {
    await open();
    await click('recipe-remove');
    await click('recipe-save');
    http.expectNone(url('p1'));
    expect(q('[data-testid="confirm-clear"]')).not.toBeNull();
    await click('clear-recipe');
    const req = http.expectOne(url('p1'));
    expect(req.request.body).toEqual([]);
    expect(req.request.headers.get('If-Match')).toBe('"3"');
    req.flush([], tag('"4"'));
  });

  it('ignores responses that belong to a previous product', async () => {
    await open();
    await click('recipe-save');
    const oldSave = http.expectOne(url('p1'));
    await open([{ ...butter, quantityPerUnit: 7 }], '"1"', 'p2');
    oldSave.flush([butter], tag('"4"'));
    await stable();
    expect(quantity()).toBe('7');
    expect(q('[role="status"]')).toBeNull();
    await click('recipe-save');
    const req = http.expectOne(url('p2'));
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush([butter], tag('"2"'));

    fixture.componentRef.setInput('productId', 'p3');
    await settle();
    const oldLoad = http.expectOne(url('p3'));
    http.expectOne(INVENTORY);
    await open([butter], '"1"', 'p4');
    expect(oldLoad.cancelled).toBe(true);
  });
});
