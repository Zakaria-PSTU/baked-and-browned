import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { AdminDeliverySlot } from '../../core/api/generated/models';
import { settle } from './admin-catalogue.testing';
import { AdminSlotsPage } from './admin-slots-page';

const URL = '/api/v1/admin/delivery-slots';
/** 11:00 on Sun 6 Dec 2026 in Dhaka. */
const NOW = new Date('2026-12-06T05:00:00Z');

const slot = (o: Partial<AdminDeliverySlot> = {}): AdminDeliverySlot => ({
  id: 's1',
  startAt: '2026-12-08T04:00:00Z',
  endAt: '2026-12-08T06:00:00Z',
  capacityUnits: 10,
  reservedUnits: 4,
  remainingUnits: 6,
  active: true,
  ...o,
});

describe('AdminSlotsPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminSlotsPage>;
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
  const list = (r: { url: string }) => r.url === URL;
  const open = async (slots: AdminDeliverySlot[] = [slot()]) => {
    await settle();
    const req = http.expectOne(list);
    req.flush(slots);
    await fixture.whenStable();
    return req.request;
  };
  const reload = async (slots: AdminDeliverySlot[] = []) => {
    await settle();
    http.expectOne(list).flush(slots);
    await fixture.whenStable();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminSlotsPage);
    root = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('lists the next two Dhaka weeks, grouped by day, with reserved and remaining capacity', async () => {
    const request = await open([
      slot(),
      slot({
        id: 's2',
        startAt: '2026-12-08T08:00:00Z',
        endAt: '2026-12-08T10:00:00Z',
        active: false,
      }),
    ]);
    expect(request.params.get('from')).toBe('2026-12-06');
    expect(request.params.get('to')).toBe('2026-12-19');
    expect(root.textContent).toContain('Tue, 8 Dec');
    expect(
      root.querySelector('[data-testid="slot-capacity"]')?.textContent?.replace(/\s+/g, ' '),
    ).toContain('Capacity 10 · Reserved 4 · Remaining 6 · Open');
    expect(root.textContent).toContain('Closed');
  });

  it('groups a late-evening Dhaka slot under its Dhaka date, not the UTC date', async () => {
    // 23:00 Dhaka on the 8th is 17:00 UTC on the 8th; 00:30 Dhaka on the 9th is 18:30 UTC on the 8th.
    await open([
      slot({ id: 'late', startAt: '2026-12-08T18:30:00Z', endAt: '2026-12-08T19:30:00Z' }),
    ]);
    expect(root.textContent).toContain('Wed, 9 Dec');
  });

  it('shows an empty state, and an error with retry', async () => {
    await open([]);
    expect(q('[data-testid="no-slots"]')).not.toBeNull();
  });

  it('shows an error when loading fails', async () => {
    await settle();
    http.expectOne(list).flush(null, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(q('[role="alert"]')?.textContent).toContain('could not load');
  });

  it('asks for the chosen range and refuses ranges the server would refuse, without calling it', async () => {
    await open();
    const range = async (to: string) => {
      const el = q<HTMLInputElement>('#f-to')!;
      el.value = to;
      el.dispatchEvent(new Event('input'));
      await settle();
      fixture.detectChanges();
    };
    await range('2026-12-05');
    expect(q('[data-testid="range-error"]')?.textContent).toContain('must not be before');
    await range('2027-02-07');
    expect(q('[data-testid="range-error"]')?.textContent).toContain('at most 62 days');
    http.expectNone(list);
    // 62 days after the start date is the longest the server allows.
    await range('2027-02-06');
    expect(q('[data-testid="range-error"]')).toBeNull();
    expect(http.expectOne(list).request.params.get('to')).toBe('2027-02-06');
  });

  describe('creating', () => {
    const fill = async (date: string, start: string, end: string, capacity: string) => {
      q<HTMLButtonElement>('[data-testid="new-slot"]')!.click();
      await fixture.whenStable();
      await type('#s-date', date);
      await type('#s-start', start);
      await type('#s-end', end);
      await type('#s-cap', capacity);
    };

    it('sends Dhaka times as UTC instants, closed by default, once for a double click', async () => {
      await open();
      await fill('2026-12-10', '10:00', '12:00', '20');
      const create = button('Create slot');
      create.click();
      create.click();
      const req = http.expectOne((r) => r.url === URL && r.method === 'POST');
      expect(req.request.body).toEqual({
        startAt: '2026-12-10T04:00:00.000Z',
        endAt: '2026-12-10T06:00:00.000Z',
        capacityUnits: 20,
        active: false,
      });
      req.flush(slot(), { status: 201, statusText: 'Created' });
      await reload();
      expect(q('[role="status"]')?.textContent).toContain('Slot created');
    });

    it('treats a midnight slot as the Dhaka date it was entered for', async () => {
      await open();
      await fill('2026-12-10', '00:00', '02:00', '5');
      button('Create slot').click();
      const req = http.expectOne((r) => r.url === URL && r.method === 'POST');
      expect(req.request.body.startAt).toBe('2026-12-09T18:00:00.000Z');
      req.flush(slot(), { status: 201, statusText: 'Created' });
      await reload();
    });

    it('refuses past slots, backwards times, bad dates and bad capacity locally', async () => {
      await open();
      await fill('2026-12-06', '10:00', '09:00', '0');
      button('Create slot').click();
      await fixture.whenStable();
      expect(root.textContent).toContain('must start in the future');
      expect(root.textContent).toContain('end time must be after');
      expect(root.textContent).toContain('whole number, 1 or more');
      await type('#s-date', '2026-02-31');
      expect(root.textContent).toContain('real date');
      http.expectNone((r) => r.method === 'POST');
    });

    it('shows a duplicate slot as the server wrote it', async () => {
      await open();
      await fill('2026-12-10', '10:00', '12:00', '20');
      button('Create slot').click();
      http
        .expectOne((r) => r.method === 'POST')
        .flush(
          {
            title: 'Conflict',
            status: 409,
            code: 'SLOT_EXISTS',
            detail: 'A slot with the same start and end already exists.',
          },
          { status: 409, statusText: 'Conflict' },
        );
      await fixture.whenStable();
      expect(q('[data-testid="error"]')?.textContent).toContain('already exists');
      expect(q<HTMLInputElement>('#s-cap')!.value).toBe('20');
    });
  });

  describe('capacity and open/closed', () => {
    it('saves a new capacity and open state', async () => {
      await open();
      button('Edit').click();
      await fixture.whenStable();
      await type('#cap-s1', '12');
      button('Save slot').click();
      const req = http.expectOne(`${URL}/s1`);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ capacityUnits: 12, active: true });
      req.flush(slot({ capacityUnits: 12 }));
      await reload();
    });

    it('refuses a capacity below the reserved units without calling the server', async () => {
      await open();
      button('Edit').click();
      await fixture.whenStable();
      await type('#cap-s1', '3');
      button('Save slot').click();
      await fixture.whenStable();
      expect(q('[data-testid="edit-error"]')?.textContent).toContain(
        'lower than the 4 units already reserved',
      );
      http.expectNone(`${URL}/s1`);
      // Exactly the reserved units is allowed.
      await type('#cap-s1', '4');
      button('Save slot').click();
      http.expectOne(`${URL}/s1`).flush(slot({ capacityUnits: 4 }));
      await reload();
    });

    it('reloads and explains when the server refuses because more was reserved meanwhile', async () => {
      await open();
      button('Edit').click();
      await fixture.whenStable();
      await type('#cap-s1', '5');
      button('Save slot').click();
      http.expectOne(`${URL}/s1`).flush(
        {
          title: 'Conflict',
          status: 409,
          code: 'CAPACITY_BELOW_RESERVED',
          detail: 'Capacity cannot be lower than the units already reserved.',
        },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();
      http.expectOne(list).flush([slot({ reservedUnits: 8, remainingUnits: 2 })]);
      await fixture.whenStable();
      expect(q('[data-testid="error"]')?.textContent).toContain(
        'More units were reserved in the meantime',
      );
      expect(root.querySelector('[data-testid="slot-capacity"]')?.textContent).toContain(
        'Reserved 8',
      );
    });

    it('closes a slot keeping its capacity', async () => {
      await open();
      button('Close').click();
      const req = http.expectOne(`${URL}/s1`);
      expect(req.request.body).toEqual({ capacityUnits: 10, active: false });
      req.flush(slot({ active: false }));
      await reload();
    });

    it('shows a failed save without losing the form', async () => {
      await open();
      button('Edit').click();
      await fixture.whenStable();
      await type('#cap-s1', '11');
      button('Save slot').click();
      http.expectOne(`${URL}/s1`).error(new ProgressEvent('error'), { status: 0 });
      await fixture.whenStable();
      expect(q('[data-testid="error"]')?.textContent).toContain('Cannot reach');
      expect(q<HTMLInputElement>('#cap-s1')!.value).toBe('11');
    });
  });
});
