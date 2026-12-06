import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import type { AdminDeliveryZone } from '../../core/api/generated/models';
import { requireAdmin } from '../../core/auth/auth.guards';
import { settle, stale } from './admin-catalogue.testing';
import { AdminZonesPage } from './admin-zones-page';

const URL = '/api/v1/admin/delivery-zones';

const zone = (o: Partial<AdminDeliveryZone> = {}): AdminDeliveryZone => ({
  id: 'z1',
  code: 'DHANMONDI',
  name: 'Dhanmondi',
  deliveryFee: 60,
  minOrderAmount: 500,
  sortOrder: 1,
  active: true,
  version: 4,
  ...o,
});

describe('AdminZonesPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminZonesPage>;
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
  const reloadList = async (list: AdminDeliveryZone[] = []) => {
    await settle();
    http.expectOne(URL).flush(list);
    await fixture.whenStable();
  };
  const open = async (
    list = [
      zone(),
      zone({
        id: 'z2',
        code: 'GULSHAN',
        name: 'Gulshan',
        sortOrder: 0,
        active: false,
        deliveryFee: null,
        minOrderAmount: null,
        version: 1,
      }),
    ],
  ) => {
    await reloadList(list);
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminZonesPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => http.verify());

  it('is behind the admin guard', () => {
    for (const path of ['admin/zones', 'admin/slots']) {
      expect(routes.find((r) => r.path === path)?.canMatch).toEqual([requireAdmin]);
    }
  });

  it('lists zones in sort order with fee, minimum and state', async () => {
    await open();
    const rows = [...root.querySelectorAll('[data-testid="zone"]')];
    expect(rows[0].textContent).toContain('Gulshan');
    expect(rows[0].textContent).toContain('Fee not set');
    expect(rows[0].textContent).toContain('Closed');
    expect(rows[1].textContent).toContain('৳60.00');
    expect(rows[1].textContent).toContain('৳500.00');
  });

  it('shows empty and error states', async () => {
    await open([]);
    expect(q('[data-testid="no-zones"]')).not.toBeNull();
  });

  it('shows an error with a retry when loading fails', async () => {
    await settle();
    http.expectOne(URL).flush(null, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(q('[role="alert"]')?.textContent).toContain('could not load');
  });

  it('starts a new zone closed and refuses bad codes, fees and activation without a fee', async () => {
    await open();
    q<HTMLButtonElement>('[data-testid="new-zone"]')!.click();
    await fixture.whenStable();
    expect(q<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
    await type('#z-code', 'bad code');
    await type('#z-fee', '12.345');
    q<HTMLInputElement>('input[type=checkbox]')!.click();
    await fixture.whenStable();
    button('Save zone').click();
    await fixture.whenStable();
    expect(root.textContent).toContain('capital letters');
    expect(root.textContent).toContain('Enter a name');
    expect(root.textContent).toContain('Enter the fee in taka');
    http.expectNone(URL);
    await type('#z-fee', '');
    expect(root.textContent).toContain('needs a delivery fee before it can be active');
  });

  it('creates a zone without a version, with no invented fee', async () => {
    await open();
    q<HTMLButtonElement>('[data-testid="new-zone"]')!.click();
    await fixture.whenStable();
    await type('#z-code', 'BANANI');
    await type('#z-name', 'Banani');
    button('Save zone').click();
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      code: 'BANANI',
      name: 'Banani',
      deliveryFee: null,
      minOrderAmount: null,
      sortOrder: 0,
      active: false,
    });
    req.flush(zone({ id: 'z3', name: 'Banani' }), { status: 201, statusText: 'Created' });
    await reloadList();
    expect(q('[role="status"]')?.textContent).toContain('Banani was created');
  });

  it('edits the fee sending the whole zone and the loaded version, once for a double click', async () => {
    await open();
    button('Edit Dhanmondi').click();
    await fixture.whenStable();
    await type('#z-fee', '75.50');
    const save = button('Save zone');
    save.click();
    save.click();
    const req = http.expectOne(`${URL}/z1`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({
      code: 'DHANMONDI',
      name: 'Dhanmondi',
      deliveryFee: 75.5,
      minOrderAmount: 500,
      sortOrder: 1,
      active: true,
      version: 4,
    });
    req.flush(zone({ deliveryFee: 75.5, version: 5 }));
    await reloadList();
  });

  it('keeps edits on a stale version and replaces them only on request', async () => {
    await open();
    button('Edit Dhanmondi').click();
    await fixture.whenStable();
    await type('#z-fee', '99');
    button('Save zone').click();
    const s = stale();
    http.expectOne(`${URL}/z1`).flush(s.body, s.init);
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.getAttribute('data-kind')).toBe('stale');
    expect(q<HTMLInputElement>('#z-fee')!.value).toBe('99');

    q<HTMLButtonElement>('[data-testid="load-latest"]')!.click();
    await settle();
    http.expectOne(URL).flush([zone({ deliveryFee: 80, version: 6 })]);
    await settle();
    http.expectOne(URL).flush([zone({ deliveryFee: 80, version: 6 })]);
    await fixture.whenStable();
    expect(q<HTMLInputElement>('#z-fee')!.value).toBe('80');
  });

  it('shows a taken code as the server wrote it', async () => {
    await open();
    button('Edit Dhanmondi').click();
    await fixture.whenStable();
    button('Save zone').click();
    http.expectOne(`${URL}/z1`).flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'ZONE_EXISTS',
        detail: 'Another delivery zone already uses this code or name.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    expect(q('[data-testid="save-failure"]')?.getAttribute('data-kind')).toBe('other');
    expect(q('[data-testid="save-failure"]')?.textContent).toContain('already uses this code');
  });

  it('closes a zone with the whole record and its version', async () => {
    await open();
    button('Close Dhanmondi').click();
    const req = http.expectOne(`${URL}/z1`);
    expect(req.request.body).toEqual({
      code: 'DHANMONDI',
      name: 'Dhanmondi',
      deliveryFee: 60,
      minOrderAmount: 500,
      sortOrder: 1,
      active: false,
      version: 4,
    });
    req.flush(zone({ active: false, version: 5 }));
    await reloadList();
  });

  it('will not open a zone that has no fee, without calling the server', async () => {
    await open();
    button('Open Gulshan').click();
    await fixture.whenStable();
    expect(q('[role="alert"]')?.textContent).toContain('no delivery fee yet');
    http.expectNone(`${URL}/z2`);
  });
});
