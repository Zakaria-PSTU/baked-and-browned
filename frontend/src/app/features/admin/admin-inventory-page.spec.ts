import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import type { Ingredient } from '../../core/api/generated/models';
import { requireAdmin } from '../../core/auth/auth.guards';
import { settle } from './admin-catalogue.testing';
import { AdminInventoryPage, isLowStock, parseQuantity } from './admin-inventory-page';

const URL = '/api/v1/admin/inventory';

const flour = (o: Partial<Ingredient> = {}): Ingredient => ({
  id: 'i1',
  name: 'Flour',
  unit: 'kg',
  onHand: 10,
  reserved: 4,
  available: 6,
  lowStockThreshold: 5,
  ...o,
});
const sugar = (): Ingredient =>
  flour({
    id: 'i2',
    name: 'Sugar',
    onHand: 50,
    reserved: 0,
    available: 50,
    lowStockThreshold: null,
  });

const staleOnHand = () => ({
  body: { title: 'Conflict', status: 409, code: 'STALE_ON_HAND', detail: 'On-hand is now 8' },
  init: { status: 409, statusText: 'Conflict' },
});

describe('inventory helpers', () => {
  it('accepts quantities up to three decimals and rejects the rest', () => {
    expect(parseQuantity('12.345')).toBe(12.345);
    expect(parseQuantity(' 0 ')).toBe(0);
    for (const bad of ['', '-1', '1.2345', 'abc', '1e3', '123456789012']) {
      expect(parseQuantity(bad)).toBeNull();
    }
  });

  it('flags low stock only with a threshold and available at or below it', () => {
    expect(isLowStock(flour({ available: 5 }))).toBe(true);
    expect(isLowStock(flour({ available: 6 }))).toBe(false);
    expect(isLowStock(flour({ lowStockThreshold: null, available: 0 }))).toBe(false);
  });
});

describe('AdminInventoryPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminInventoryPage>;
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
  const submit = async (sel: string) => {
    q<HTMLFormElement>(sel)!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
  };
  const open = async (list: Ingredient[] = [flour(), sugar()]) => {
    await settle();
    http.expectOne(URL).flush(list);
    await fixture.whenStable();
  };
  const openAdjust = async () => {
    button('Adjust').click();
    await fixture.whenStable();
    await type('#a-onhand', '8');
    await type('#a-reason', 'Spoiled stock');
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminInventoryPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('is behind the admin guard', () => {
    expect(routes.find((r) => r.path === 'admin/inventory')?.canMatch).toEqual([requireAdmin]);
  });

  it('lists on-hand, reserved and available with a low-stock indicator', async () => {
    await open();
    const rows = [...root.querySelectorAll('[data-testid="ingredient"]')];
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('Flour');
    expect(rows[0].textContent).toMatch(/On hand 10 kg.*Reserved 4.*Available\s+6/s);
    expect(rows[0].querySelector('[data-testid="low-stock"]')).toBeNull();
    expect(rows[1].querySelector('[data-testid="low-stock"]')).toBeNull();
  });

  it('shows the low-stock badge when available is at the threshold', async () => {
    await open([flour({ available: 5, onHand: 9 })]);
    expect(q('[data-testid="low-stock"]')).not.toBeNull();
  });

  it('shows a retryable error when the list cannot be loaded', async () => {
    await settle();
    http.expectOne(URL).flush({}, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(q('[role="alert"]')?.textContent).toContain('could not load the inventory');
    button('Try again').click();
    await settle();
    http.expectOne(URL).flush([]);
    await fixture.whenStable();
    expect(q('[data-testid="no-ingredients"]')).not.toBeNull();
  });

  describe('create', () => {
    it('validates before sending anything', async () => {
      await open([]);
      button('New ingredient').click();
      await fixture.whenStable();
      await type('#i-name', 'x');
      await type('#i-onhand', '1.2345');
      await submit('[data-testid="create-form"]');
      http.expectNone(URL);
      expect(q('[data-testid="create-form"]')!.textContent).toContain('2 to 120 characters');
      expect(q('[data-testid="create-form"]')!.textContent).toContain('unit');
      expect(q('[data-testid="create-form"]')!.textContent).toContain('3 decimal places');
    });

    it('creates once even when submitted twice, and reloads the list', async () => {
      await open([]);
      button('New ingredient').click();
      await fixture.whenStable();
      await type('#i-name', 'Cocoa');
      await type('#i-unit', 'kg');
      await type('#i-threshold', '2.5');
      await submit('[data-testid="create-form"]');
      await submit('[data-testid="create-form"]');
      const req = http.expectOne({ method: 'POST', url: URL });
      expect(req.request.body).toEqual({ name: 'Cocoa', unit: 'kg', lowStockThreshold: 2.5 });
      req.flush(flour({ id: 'i3', name: 'Cocoa' }), { status: 201, statusText: 'Created' });
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ id: 'i3', name: 'Cocoa' })]);
      await fixture.whenStable();
      expect(q('[role="status"]')?.textContent).toContain('Cocoa was added');
    });

    it('shows the server refusal and keeps the form', async () => {
      await open([]);
      button('New ingredient').click();
      await fixture.whenStable();
      await type('#i-name', 'Flour');
      await type('#i-unit', 'kg');
      await submit('[data-testid="create-form"]');
      http
        .expectOne({ method: 'POST', url: URL })
        .flush(
          { title: 'Conflict', status: 409, detail: 'An ingredient named Flour exists.' },
          { status: 409, statusText: 'Conflict' },
        );
      await fixture.whenStable();
      expect(q('[role="alert"]')?.textContent).toContain('exists');
      expect(q<HTMLInputElement>('#i-name')!.value).toBe('Flour');
    });
  });

  describe('adjust', () => {
    it('requires a reason and refuses a quantity below reserved without calling the API', async () => {
      await open();
      button('Adjust').click();
      await fixture.whenStable();
      await type('#a-onhand', '3');
      await submit('[data-testid="adjust-form"]');
      http.expectNone({ method: 'PATCH' });
      const text = q('[data-testid="adjust-form"]')!.textContent!;
      expect(text).toContain('already reserved');
      expect(text).toContain('reason of 3 to 300');
    });

    it('sends expectedOnHand with the loaded on-hand and sends once', async () => {
      await open();
      await openAdjust();
      await submit('[data-testid="adjust-form"]');
      await submit('[data-testid="adjust-form"]');
      const req = http.expectOne({ method: 'PATCH', url: `${URL}/i1` });
      expect(req.request.body).toEqual({
        onHand: 8,
        reason: 'Spoiled stock',
        expectedOnHand: 10,
      });
      req.flush(flour({ onHand: 8, available: 4 }));
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 8, available: 4 })]);
      await fixture.whenStable();
      expect(q('[data-testid="adjust-form"]')).toBeNull();
      expect(q('[role="status"]')?.textContent).toContain('on-hand is now 8 kg');
    });

    it('keeps the inputs on a stale-stock conflict and reloads only on request', async () => {
      await open();
      await openAdjust();
      await submit('[data-testid="adjust-form"]');
      const req = http.expectOne({ method: 'PATCH', url: `${URL}/i1` });
      const s = staleOnHand();
      req.flush(s.body, s.init);
      await fixture.whenStable();
      expect(q('[data-testid="adjust-failure"]')?.getAttribute('data-kind')).toBe('stale');
      expect(q<HTMLInputElement>('#a-onhand')!.value).toBe('8');
      expect(q<HTMLInputElement>('#a-reason')!.value).toBe('Spoiled stock');
      http.expectNone(URL);

      q<HTMLButtonElement>('[data-testid="load-latest"]')!.click();
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 9, available: 5 })]);
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 9, available: 5 })]);
      await fixture.whenStable();
      expect(q('[data-testid="adjust-baseline"]')?.textContent).toContain('loaded: 9 kg');
      expect(q<HTMLInputElement>('#a-onhand')!.value).toBe('8');
      expect(q<HTMLInputElement>('#a-reason')!.value).toBe('Spoiled stock');

      await submit('[data-testid="adjust-form"]');
      const retry = http.expectOne({ method: 'PATCH', url: `${URL}/i1` });
      expect(retry.request.body.expectedOnHand).toBe(9);
      retry.flush(flour({ onHand: 8, available: 4 }));
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 8, available: 4 })]);
      await fixture.whenStable();
    });

    it('shows a below-reserved refusal from the server as an ordinary error', async () => {
      await open();
      await openAdjust();
      await submit('[data-testid="adjust-form"]');
      http
        .expectOne({ method: 'PATCH', url: `${URL}/i1` })
        .flush(
          { title: 'Conflict', status: 409, code: 'BELOW_RESERVED', detail: 'Below reserved.' },
          { status: 409, statusText: 'Conflict' },
        );
      await fixture.whenStable();
      const f = q('[data-testid="adjust-failure"]')!;
      expect(f.getAttribute('data-kind')).toBe('other');
      expect(f.textContent).toContain('Below reserved.');
      expect(q('[data-testid="load-latest"]')).toBeNull();
    });
  });

  describe('movements', () => {
    it('shows the history with reason, actor and balance, and pages', async () => {
      await open();
      button('History').click();
      await settle();
      const req = http.expectOne((r) => r.url === `${URL}/i1/movements`);
      expect(req.request.params.get('page')).toBe('0');
      req.flush({
        content: [
          {
            id: 'm1',
            ingredientId: 'i1',
            movementType: 'ADJUSTMENT',
            quantityDelta: -2,
            onHandAfter: 8,
            actorType: 'ADMIN',
            reason: 'Spoiled stock',
            createdAt: '2026-12-01T05:00:00Z',
          },
        ],
        page: 0,
        size: 20,
        totalElements: 25,
      });
      await fixture.whenStable();
      const row = q('[data-testid="movement"]')!;
      expect(row.textContent).toContain('ADJUSTMENT');
      expect(row.textContent).toContain('-2');
      expect(row.textContent).toContain('Spoiled stock');
      expect(row.textContent).toContain('11:00 AM');
      button('Older').click();
      await settle();
      const next = http.expectOne((r) => r.url === `${URL}/i1/movements`);
      expect(next.request.params.get('page')).toBe('1');
      next.flush({ content: [], page: 1, size: 20, totalElements: 25 });
      await fixture.whenStable();
      expect(q('[data-testid="no-movements"]')).not.toBeNull();
    });

    it('shows a retryable error when movements fail', async () => {
      await open();
      button('History').click();
      await settle();
      http
        .expectOne((r) => r.url === `${URL}/i1/movements`)
        .flush({}, { status: 500, statusText: 'Server Error' });
      await fixture.whenStable();
      expect(q('[data-testid="history"] [role="alert"]')?.textContent).toContain(
        'could not load the movements',
      );
    });
  });

  describe('races', () => {
    const MOV = (r: { url: string }) => /\/movements$/.test(r.url);
    const page = (id: string, delta: number, at = '2026-12-01T05:00:00Z') => ({
      content: [
        {
          id,
          ingredientId: 'x',
          movementType: 'ADJUSTMENT',
          quantityDelta: delta,
          onHandAfter: 8,
          actorType: 'ADMIN',
          reason: 'r-' + id,
          createdAt: at,
        },
      ],
      page: 0,
      size: 20,
      totalElements: 1,
    });
    const goStale = async () => {
      await openAdjust();
      await submit('[data-testid="adjust-form"]');
      const s = staleOnHand();
      http.expectOne({ method: 'PATCH', url: `${URL}/i1` }).flush(s.body, s.init);
      await fixture.whenStable();
    };
    const loadLatestBtn = () => q<HTMLButtonElement>('[data-testid="load-latest"]')!;

    it('sends one reload for repeated clicks and blocks saving while it loads', async () => {
      await open();
      await goStale();
      loadLatestBtn().click();
      loadLatestBtn().click();
      await fixture.whenStable();
      const req = http.expectOne({ method: 'GET', url: URL });
      expect(loadLatestBtn().disabled).toBe(true);
      await submit('[data-testid="adjust-form"]');
      http.expectNone({ method: 'PATCH' });
      req.flush([flour({ onHand: 9, available: 5 })]);
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 9, available: 5 })]);
      await fixture.whenStable();
      expect(q<HTMLInputElement>('#a-onhand')!.value).toBe('8');
      expect(q<HTMLInputElement>('#a-reason')!.value).toBe('Spoiled stock');
    });

    it('drops a reload response after the adjustment was cancelled or switched', async () => {
      await open();
      await goStale();
      loadLatestBtn().click();
      await fixture.whenStable();
      const late = http.expectOne({ method: 'GET', url: URL });
      button('Cancel').click();
      await fixture.whenStable();
      expect(late.cancelled).toBe(true);
      expect(q('[data-testid="adjust-form"]')).toBeNull();

      // Switch to another ingredient: its form must show its own baseline, untouched.
      const adjustButtons = [...root.querySelectorAll('button')].filter((b) =>
        b.textContent?.includes('Adjust'),
      );
      adjustButtons[1].click();
      await fixture.whenStable();
      expect(q('[data-testid="adjust-baseline"]')?.textContent).toContain('loaded: 50 kg');
      expect(q('[data-testid="adjust-failure"]')).toBeNull();
      expect(q('[data-testid="load-latest"]')).toBeNull();
    });

    it('keeps a failed reload retryable with the inputs preserved', async () => {
      await open();
      await goStale();
      loadLatestBtn().click();
      await fixture.whenStable();
      http
        .expectOne({ method: 'GET', url: URL })
        .flush({}, { status: 500, statusText: 'Server Error' });
      await fixture.whenStable();
      expect(q('[data-testid="reload-error"]')?.textContent).toContain('Try again');
      expect(q('[data-testid="adjust-failure"]')?.getAttribute('data-kind')).toBe('stale');
      expect(loadLatestBtn().disabled).toBe(false);
      expect(q<HTMLInputElement>('#a-onhand')!.value).toBe('8');
      expect(q<HTMLInputElement>('#a-reason')!.value).toBe('Spoiled stock');

      loadLatestBtn().click();
      await fixture.whenStable();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 9, available: 5 })]);
      await settle();
      http.expectOne({ method: 'GET', url: URL }).flush([flour({ onHand: 9, available: 5 })]);
      await fixture.whenStable();
      expect(q('[data-testid="reload-error"]')).toBeNull();
      expect(q('[data-testid="adjust-baseline"]')?.textContent).toContain('loaded: 9 kg');
    });

    it('clears records and ignores the old response when history switches ingredient', async () => {
      await open();
      const histories = () =>
        [...root.querySelectorAll('button')].filter((b) => b.textContent?.includes('History'));
      histories()[0].click();
      await settle();
      http.expectOne((r) => MOV(r) && r.url.includes('/i1/')).flush(page('flour-1', -2));
      await fixture.whenStable();
      expect(q('[data-testid="movement"]')?.textContent).toContain('r-flour-1');

      histories()[1].click();
      await settle();
      expect(q('[data-testid="movement"]')).toBeNull();
      const sugarReq = http.expectOne((r) => MOV(r) && r.url.includes('/i2/'));
      histories()[0].click();
      await settle();
      expect(sugarReq.cancelled).toBe(true);
      const flourAgain = http.expectOne((r) => MOV(r) && r.url.includes('/i1/'));
      flourAgain.flush(page('flour-2', 1));
      await fixture.whenStable();
      expect(q('[data-testid="history"]')?.textContent).toContain('Flour');
      expect(q('[data-testid="movement"]')?.textContent).toContain('r-flour-2');
      expect(root.querySelectorAll('[data-testid="movement"]').length).toBe(1);
    });

    it('ignores a late response and error after history is closed', async () => {
      await open();
      button('History').click();
      await settle();
      const req = http.expectOne(MOV);
      button('Close').click();
      await fixture.whenStable();
      expect(req.cancelled).toBe(true);
      expect(q('[data-testid="history"]')).toBeNull();
    });

    it('lets only the latest page request update pagination', async () => {
      await open();
      button('History').click();
      await settle();
      http.expectOne(MOV).flush({ ...page('a', 1), totalElements: 60 });
      await fixture.whenStable();
      button('Older').click();
      await settle();
      const p1 = http.expectOne(MOV);
      expect(p1.request.params.get('page')).toBe('1');
      p1.flush({ ...page('b', 1), page: 1, totalElements: 60 });
      await fixture.whenStable();
      button('Newer').click();
      await settle();
      const p0 = http.expectOne(MOV);
      expect(p0.request.params.get('page')).toBe('0');
      p0.flush({ ...page('c', 1), totalElements: 60 });
      await fixture.whenStable();
      expect(q('[data-testid="movement"]')?.textContent).toContain('r-c');
    });

    it('shows movement times at a fixed +0600 offset, across midnight, whatever the host zone', async () => {
      await open();
      button('History').click();
      await settle();
      http.expectOne(MOV).flush(page('t', 1, '2026-12-01T19:30:00Z'));
      await fixture.whenStable();
      expect(q('[data-testid="movement"]')?.textContent).toContain('2 Dec 2026, 1:30 AM');
    });
  });
});
