import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  AdminOrderDetail,
  AdminPayment,
  OrderStatus,
  PaymentStatus,
} from '../../core/api/generated/models';
import { AdminOrderPage } from './admin-order-page';

const settle = () => new Promise((resolve) => setTimeout(resolve));

const ORDER_URL = '/api/v1/admin/orders/o1';

const codPayment = (status: PaymentStatus): AdminPayment => ({
  id: 'pay1',
  orderId: 'o1',
  orderNumber: 'BB-20261120-000001',
  method: 'COD',
  amount: 1310,
  currency: 'BDT',
  status,
  createdAt: '2026-11-20T04:00:00Z',
  verificationNote: status === 'SUCCEEDED' ? 'Rider handed it in' : null,
});

const order = (
  status: OrderStatus,
  paymentStatus: PaymentStatus = 'PENDING',
): AdminOrderDetail => ({
  orderId: 'o1',
  orderNumber: 'BB-20261120-000001',
  status,
  paymentStatus,
  paymentMethod: 'COD',
  subtotal: 1250,
  deliveryFee: 60,
  discount: 0,
  total: 1310,
  currency: 'BDT',
  createdAt: '2026-11-20T04:00:00Z',
  updatedAt: '2026-11-20T04:00:00Z',
  cancellationDeadline: '2026-11-21T04:00:00Z',
  cancellable: false,
  items: [],
  delivery: {
    name: 'Test Customer',
    phone: '+8801700000000',
    zoneCode: 'DHANMONDI',
    zoneName: 'Dhanmondi',
    address: 'House 1, Road 1',
    slotStartAt: '2026-11-22T04:00:00Z',
    slotEndAt: '2026-11-22T06:00:00Z',
  },
  payment: { method: 'COD', status: paymentStatus },
  statusHistory: [],
  customerUserId: 'u1',
  customerName: 'Test Customer',
  customerPhone: '+8801700000000',
  statusEvents: [],
  payments: [codPayment(paymentStatus)],
  refunds: [],
  notices: [],
});

describe('AdminOrderPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminOrderPage>;
  let root: HTMLElement;

  const button = (label: string) => {
    const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
    if (!found) {
      throw new Error(`no button "${label}"`);
    }
    return found;
  };
  const banner = () => root.querySelector('[role="status"]')?.textContent?.trim() ?? null;
  const paymentLine = () => root.querySelector('[data-testid="payment"]')?.textContent ?? '';
  const stale = () => root.querySelector('[data-testid="stale"]');
  const serverError = () => ({ title: 'Server Error', status: 500 });

  async function open(initial: AdminOrderDetail): Promise<void> {
    fixture.componentRef.setInput('orderId', 'o1');
    await settle();
    http.expectOne(ORDER_URL).flush(initial);
    await fixture.whenStable();
  }

  async function recordCash(): Promise<void> {
    const note = root.querySelector<HTMLInputElement>('#cash-note');
    if (!note) {
      throw new Error('no cash note');
    }
    note.value = 'Rider handed it in';
    note.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('Record cash collected').click();
    const verify = http.expectOne('/api/v1/admin/payments/pay1/verification');
    expect(verify.request.body).toEqual({ decision: 'APPROVE', note: 'Rider handed it in' });
    verify.flush(codPayment('SUCCEEDED'));
    await settle();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminOrderPage);
    root = fixture.nativeElement as HTMLElement;
  });

  afterEach(() => http.verify());

  it('confirms cash collection only once the updated payment is on screen (QA-02)', async () => {
    await open(order('DELIVERED'));
    expect(paymentLine()).toContain('COD · PENDING');

    await recordCash();
    await fixture.whenStable();
    // The server accepted it, but the order has not been read again yet: no banner beside the old line.
    expect(banner()).toBeNull();
    expect(paymentLine()).toContain('COD · PENDING');
    expect(button('Saving…').disabled).toBe(true);

    http.expectOne(ORDER_URL).flush(order('DELIVERED', 'SUCCEEDED'));
    await fixture.whenStable();
    expect(banner()).toBe('Cash collection recorded.');
    expect(paymentLine()).toContain('COD · SUCCEEDED');
    expect(root.querySelector('#cash-note')).toBeNull();
    expect(stale()).toBeNull();
  });

  it('lists the customer notices and sets a skipped one apart from sent, failed and expired ones', async () => {
    await open({
      ...order('CONFIRMED'),
      notices: [
        {
          kind: 'ORDER_RECEIVED',
          channel: 'SMS',
          status: 'SKIPPED',
          createdAt: '2026-11-20T04:00:00Z',
          resolvedAt: '2026-11-20T04:00:01Z',
          reason: 'SMS_DISABLED',
        },
        {
          kind: 'ORDER_CONFIRMED',
          channel: 'SMS',
          status: 'SENT',
          createdAt: '2026-11-20T04:05:00Z',
          resolvedAt: '2026-11-20T04:05:02Z',
        },
        {
          kind: 'ORDER_DISPATCHED',
          channel: 'SMS',
          status: 'FAILED',
          createdAt: '2026-11-20T05:00:00Z',
          resolvedAt: '2026-11-20T05:00:01Z',
          reason: '4025',
        },
        {
          kind: 'ORDER_CANCELLED',
          channel: 'SMS',
          status: 'EXPIRED',
          createdAt: '2026-11-20T06:00:00Z',
          resolvedAt: '2026-11-21T06:00:00Z',
          reason: 'EXPIRED',
        },
        {
          kind: 'ORDER_EXPIRED',
          channel: 'SMS',
          status: 'PENDING',
          createdAt: '2026-11-20T07:00:00Z',
        },
      ],
    });

    const rows = [...root.querySelectorAll('[data-testid="notice"]')];
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual([
      'SKIPPED',
      'SENT',
      'FAILED',
      'EXPIRED',
      'PENDING',
    ]);
    const outcome = (i: number) =>
      rows[i].querySelector('[data-testid="notice-outcome"]')?.textContent?.trim();
    expect(outcome(0)).toBe('Not sent: SMS is disabled. The customer was not told by SMS.');
    expect(outcome(1)).toBe('Sent by SMS');
    expect(outcome(2)).toBe('Failed: the SMS provider rejected it (code 4025).');
    expect(outcome(3)).toBe('Not sent: still unsent a day after the event.');
    expect(outcome(4)).toBe('Waiting to be sent');
    expect(rows[0].textContent).toContain('Order received');
    // Only the skipped one is highlighted, and nobody's text or number is shown.
    expect(rows.filter((r) => r.className.includes('bg-amber-50')).length).toBe(1);
    expect(root.querySelector('[data-testid="no-notices"]')).toBeNull();
  });

  it('says so when no notice has been recorded yet', async () => {
    await open(order('CONFIRMED'));
    expect(root.querySelector('[data-testid="notice"]')).toBeNull();
    expect(root.querySelector('[data-testid="no-notices"]')?.textContent).toContain(
      'No notices recorded yet',
    );
  });

  it('shows a fulfilment step together with the new status', async () => {
    await open(order('CONFIRMED'));
    // Without a confirmation note nothing is sent.
    button('Start baking').click();
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('customer confirmed');
    const note = root.querySelector<HTMLInputElement>('#confirmation-note')!;
    note.value = '  Called, confirmed  ';
    note.dispatchEvent(new Event('input'));
    button('Start baking').click();
    const change = http.expectOne(`${ORDER_URL}/status`);
    expect(change.request.body).toEqual({ status: 'PREPARING', reason: 'Called, confirmed' });
    change.flush({ ...order('PREPARING') });
    await settle();
    await fixture.whenStable();
    expect(banner()).toBeNull();

    http.expectOne(ORDER_URL).flush(order('PREPARING'));
    await fixture.whenStable();
    expect(banner()).toBe('Now preparing.');
    expect(root.querySelector('[data-testid="status"]')?.textContent).toBe('Preparing');
  });

  it('when the order cannot be read again, says it may be out of date and pauses actions', async () => {
    await open(order('DELIVERED'));
    await recordCash();
    http.expectOne(ORDER_URL).flush(serverError(), { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();

    // The action did succeed, so it is confirmed, but the old line is flagged and cannot be acted on.
    expect(banner()).toBe('Cash collection recorded.');
    expect(stale()?.textContent).toContain('may be out of date');
    expect(button('Record cash collected').disabled).toBe(true);

    // A reload that fails again keeps everything paused.
    button('Reload').click();
    http.expectOne(ORDER_URL).error(new ProgressEvent('error'));
    await fixture.whenStable();
    expect(stale()).not.toBeNull();
    expect(button('Record cash collected').disabled).toBe(true);

    // A successful reload shows the real state and clears the notice.
    button('Reload').click();
    http.expectOne(ORDER_URL).flush(order('DELIVERED', 'SUCCEEDED'));
    await fixture.whenStable();
    expect(stale()).toBeNull();
    expect(paymentLine()).toContain('COD · SUCCEEDED');
    expect(root.querySelector('#cash-note')).toBeNull();
  });

  it('a refused action shows the error and the current order, with no success message', async () => {
    await open(order('DELIVERED'));
    const note = root.querySelector<HTMLInputElement>('#cash-note')!;
    note.value = 'Rider handed it in';
    note.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('Record cash collected').click();
    http.expectOne('/api/v1/admin/payments/pay1/verification').flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'PAYMENT_ALREADY_DECIDED',
        detail: 'This payment has already been verified.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    http.expectOne(ORDER_URL).flush(order('DELIVERED', 'SUCCEEDED'));
    await fixture.whenStable();

    expect(banner()).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('already been verified');
    expect(paymentLine()).toContain('COD · SUCCEEDED');
    expect(stale()).toBeNull();
  });

  it('does not carry the out-of-date notice over to another order', async () => {
    await open(order('DELIVERED'));
    await recordCash();
    http.expectOne(ORDER_URL).flush(serverError(), { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    expect(stale()).not.toBeNull();

    fixture.componentRef.setInput('orderId', 'o2');
    await settle();
    http
      .expectOne('/api/v1/admin/orders/o2')
      .flush({ ...order('CONFIRMED'), orderId: 'o2', orderNumber: 'BB-20261120-000002' });
    await fixture.whenStable();
    expect(stale()).toBeNull();
    expect(button('Start baking').disabled).toBe(false);
  });

  describe('requesting a refund (N-05)', () => {
    const REQUEST_URL = '/api/v1/admin/payments/pay1/refunds';
    const panel = () => root.querySelector('[data-testid="request-refund"]');
    const alertText = () => root.querySelector('[role="alert"]')?.textContent?.trim() ?? '';

    async function type(selector: string, value: string): Promise<void> {
      const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    }

    async function click(label: string): Promise<void> {
      button(label).click();
      await fixture.whenStable();
    }

    const requestedRefund = {
      id: 'r1',
      paymentId: 'pay1',
      orderId: 'o1',
      orderNumber: 'BB-20261120-000001',
      amount: 1310,
      currency: 'BDT' as const,
      status: 'REQUESTED' as const,
      requestReason: 'Cake arrived damaged',
      requestedByType: 'ADMIN' as const,
      requestedBy: 'admin-1',
      createdAt: '2026-11-20T08:00:00Z',
    };

    it('requests everything left, then shows the order with the open request', async () => {
      await open(order('DELIVERED', 'SUCCEEDED'));
      await click('Request refund');
      expect(panel()?.textContent).toContain('Left to refund: ৳1,310.00');

      await click('Review request');
      expect(alertText()).toContain('Give the reason');
      await type('#refund-reason-pay1', '  Cake arrived damaged ');
      await click('Review request');
      expect(root.querySelector('[data-testid="refund-request-confirm"]')?.textContent).toContain(
        'Request a refund of ৳1,310.00? Another admin must approve it',
      );

      // A double click sends one request.
      button('Yes, request the refund').click();
      button('Yes, request the refund').click();
      const req = http.expectOne(REQUEST_URL);
      expect(req.request.method).toBe('POST');
      // A full refund names no amount, so the server refunds exactly what is left.
      expect(req.request.body).toEqual({ reason: 'Cake arrived damaged' });
      req.flush(requestedRefund, { status: 201, statusText: 'Created' });
      await settle();
      await fixture.whenStable();
      expect(banner()).toBeNull();

      http
        .expectOne(ORDER_URL)
        .flush({ ...order('DELIVERED', 'SUCCEEDED'), refunds: [requestedRefund] });
      await fixture.whenStable();
      expect(banner()).toContain('Another admin must approve it before any money is sent.');
      expect(root.querySelector('[data-testid="refund"]')?.textContent).toContain('REQUESTED');
      // One open refund per payment: no second request.
      expect(panel()).toBeNull();
    });

    it('checks a partial amount, and shows the server refusing it', async () => {
      const partlyRefunded = order('DELIVERED', 'SUCCEEDED');
      partlyRefunded.payments = [{ ...partlyRefunded.payments[0], refundedAmount: 810 }];
      await open(partlyRefunded);
      await click('Request refund');
      expect(panel()?.textContent).toContain('Left to refund: ৳500.00');
      await type('#refund-reason-pay1', 'One box missing');

      for (const [text, message] of [
        ['12.345', 'Enter the amount in taka'],
        ['abc', 'Enter the amount in taka'],
        ['0', 'more than 0 and at most what is left'],
        ['500.01', 'more than 0 and at most what is left'],
      ]) {
        await type('#refund-amount-pay1', text);
        await click('Review request');
        expect(alertText()).toContain(message);
        http.expectNone(REQUEST_URL);
      }

      await type('#refund-amount-pay1', '250.50');
      await click('Review request');
      expect(root.querySelector('[data-testid="refund-request-confirm"]')?.textContent).toContain(
        '৳250.50',
      );
      button('Yes, request the refund').click();
      const req = http.expectOne(REQUEST_URL);
      expect(req.request.body).toEqual({ reason: 'One box missing', amount: 250.5 });
      req.flush(
        {
          title: 'Conflict',
          status: 409,
          code: 'REFUND_ALREADY_OPEN',
          detail: 'This payment already has a refund in progress.',
        },
        { status: 409, statusText: 'Conflict' },
      );
      await fixture.whenStable();
      expect(alertText()).toBe('This payment already has a refund in progress.');
      expect(banner()).toBeNull();
      // The form keeps what was typed, for another try.
      expect(root.querySelector<HTMLInputElement>('#refund-amount-pay1')?.value).toBe('250.50');
    });

    it('is not offered for a payment not received, or one with a refund in progress', async () => {
      await open(order('DELIVERED'));
      expect(panel()).toBeNull();

      fixture.componentRef.setInput('orderId', 'o2');
      await settle();
      http.expectOne('/api/v1/admin/orders/o2').flush({
        ...order('DELIVERED', 'SUCCEEDED'),
        orderId: 'o2',
        refunds: [{ ...requestedRefund, status: 'APPROVED' as const }],
      });
      await fixture.whenStable();
      expect(panel()).toBeNull();
    });
  });
});
