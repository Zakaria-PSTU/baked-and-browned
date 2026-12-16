import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthSession } from '../../core/auth/auth-session';
import type { OrderDetail } from '../../core/api/generated/models';
import { ExternalNavigation } from '../../shared/external-navigation';
import { NotificationChannels } from '../../shared/notification-channels';
import { OrderPage } from './order-page';

const settle = () => new Promise((resolve) => setTimeout(resolve));

/** What the channel service reports: SMS on, as in every deployment before ADR-0034, unless a test says otherwise. */
const smsState = signal<boolean | null>(true);
const smsOn = { provide: NotificationChannels, useValue: { sms: smsState } };
afterEach(() => smsState.set(true));

const detail = (overrides: Partial<OrderDetail> = {}): OrderDetail => ({
  orderId: 'o1',
  orderNumber: 'BB-20261118-000001',
  status: 'CONFIRMED',
  paymentStatus: 'PENDING',
  paymentMethod: 'COD',
  currency: 'BDT',
  subtotal: 1250,
  deliveryFee: 60,
  discount: 0,
  total: 1310,
  createdAt: '2026-11-18T08:05:00Z',
  updatedAt: '2026-11-18T08:05:00Z',
  items: [],
  delivery: {
    name: 'Rahim',
    phone: '+8801711000000',
    address: 'House 1, Road 2',
    zoneCode: 'DHN',
    zoneName: 'Dhanmondi',
    slotStartAt: '2026-11-20T10:00:00Z',
    slotEndAt: '2026-11-20T12:00:00Z',
  },
  payment: { method: 'COD', status: 'PENDING' },
  statusHistory: [],
  cancellationDeadline: '2026-11-19T10:00:00Z',
  cancellable: true,
  ...overrides,
});

describe('OrderPage cancellation', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const open = async (order: OrderDetail) => {
    const fixture = TestBed.createComponent(OrderPage);
    fixture.componentRef.setInput('orderId', order.orderId);
    await settle();
    http.expectOne(`/api/v1/orders/${order.orderId}`).flush(order);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const click = async (testId: string) => {
      root.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
      await fixture.whenStable();
    };
    return { fixture, root, click };
  };

  it('shows the deadline in Dhaka time and cancels with an optional reason after confirming', async () => {
    const { fixture, root, click } = await open(detail());
    expect(root.querySelector('[data-testid="cancel-deadline"]')?.textContent).toContain(
      'Thu, 19 Nov, 4:00 pm',
    );
    expect(root.querySelector('[data-testid="confirm-cancel"]')).toBeNull();

    await click('start-cancel');
    const reason = root.querySelector<HTMLTextAreaElement>('#cancel-reason')!;
    reason.value = '  Plans changed  ';
    reason.dispatchEvent(new Event('input'));
    await click('confirm-cancel');

    const req = http.expectOne('/api/v1/orders/o1/cancel');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ reason: 'Plans changed' });
    req.flush(detail({ status: 'CANCELLED', cancellable: false }));
    await fixture.whenStable();

    expect(root.querySelector('[data-testid="order-status"]')?.textContent).toContain('Cancelled');
    expect(root.querySelector('[data-testid="cancelled"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="cancel-panel"]')).toBeNull();
  });

  it('sends no body without a reason and keeps the order when asked', async () => {
    const { root, click } = await open(detail());
    await click('start-cancel');
    await click('keep-order');
    expect(root.querySelector('[data-testid="confirm-cancel"]')).toBeNull();

    await click('start-cancel');
    await click('confirm-cancel');
    const req = http.expectOne('/api/v1/orders/o1/cancel');
    expect(req.request.body).toBeNull();
    req.flush(detail({ status: 'CANCELLED', cancellable: false }));
  });

  it('shows the server message when the window has closed', async () => {
    const { fixture, root, click } = await open(detail());
    await click('start-cancel');
    await click('confirm-cancel');
    http.expectOne('/api/v1/orders/o1/cancel').flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'CANCELLATION_WINDOW_CLOSED',
        detail: 'The cancellation window for this order has closed. Please contact us for help.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="cancel-error"]')?.textContent).toContain(
      'cancellation window for this order has closed',
    );
  });

  it('hides cancelling when the server says it is not allowed', async () => {
    const { root } = await open(detail({ cancellable: false }));
    expect(root.querySelector('[data-testid="cancel-panel"]')).toBeNull();
  });

  it('warns that a paid order is refunded after review', async () => {
    const { root } = await open(detail({ payment: { method: 'MANUAL', status: 'SUCCEEDED' } }));
    expect(root.querySelector('[data-testid="cancel-deadline"]')?.textContent).toContain(
      'review a refund',
    );
  });

  it('shows the open refund on a cancelled paid order', async () => {
    const { root } = await open(
      detail({
        status: 'CANCELLED',
        cancellable: false,
        payment: { method: 'MANUAL', status: 'SUCCEEDED', refundStatus: 'REQUESTED' },
      }),
    );
    expect(root.querySelector('[data-testid="refund-note"]')?.textContent).toContain(
      'processing a refund',
    );
  });
});

describe('OrderPage placed banner and cash wording', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const open = async (order: OrderDetail) => {
    const fixture = TestBed.createComponent(OrderPage);
    fixture.componentRef.setInput('orderId', order.orderId);
    fixture.componentRef.setInput('placed', '1');
    await settle();
    http.expectOne(`/api/v1/orders/${order.orderId}`).flush(order);
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  };

  it('thanks for a live cash order and asks for cash, until it is cancelled', async () => {
    const { fixture, root } = await open(detail());
    expect(root.querySelector('[data-testid="placed"]')).not.toBeNull();
    expect(root.textContent).toContain('in cash when it arrives');

    root.querySelector<HTMLButtonElement>('[data-testid="start-cancel"]')!.click();
    await fixture.whenStable();
    root.querySelector<HTMLButtonElement>('[data-testid="confirm-cancel"]')!.click();
    http
      .expectOne('/api/v1/orders/o1/cancel')
      .flush(detail({ status: 'CANCELLED', cancellable: false }));
    await fixture.whenStable();

    expect(root.querySelector('[data-testid="cancelled"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="placed"]')).toBeNull();
    expect(root.textContent).not.toContain('in cash when it arrives');
  });

  for (const status of ['CANCELLED', 'EXPIRED', 'DELIVERED'] as const) {
    it(`keeps the payment and refund information on a ${status} paid order`, async () => {
      const { root } = await open(
        detail({
          status,
          cancellable: false,
          payment: { method: 'ONLINE', status: 'SUCCEEDED', refundStatus: 'COMPLETED' },
        }),
      );
      expect(root.querySelector('[data-testid="paid-online"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="refund-note"]')?.textContent).toContain(
        'has been sent',
      );
    });
  }

  for (const status of ['CANCELLED', 'EXPIRED', 'DELIVERED'] as const) {
    it(`says neither on a ${status} order`, async () => {
      const { root } = await open(detail({ status, cancellable: false }));
      expect(root.querySelector('[data-testid="placed"]')).toBeNull();
      expect(root.textContent).not.toContain('in cash when it arrives');
    });
  }
});

describe('OrderPage online payment', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthSession).start('token', 900, {
      id: 'u1',
      fullName: 'Nusrat Jahan',
      phone: '+8801712345678',
      role: 'CUSTOMER',
    });
  });

  afterEach(() => http.verify());

  const pending = (status: OrderDetail['payment']['status'] = 'PENDING') =>
    detail({
      status: 'PENDING_PAYMENT',
      paymentMethod: 'ONLINE',
      payment: { method: 'ONLINE', status },
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });

  const open = async (order: OrderDetail) => {
    const fixture = TestBed.createComponent(OrderPage);
    fixture.componentRef.setInput('orderId', order.orderId);
    await settle();
    http.expectOne(`/api/v1/orders/${order.orderId}`).flush(order);
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  };

  it('sends the browser to the hosted page for the time left on the hold', async () => {
    const go = vi.spyOn(TestBed.inject(ExternalNavigation), 'go').mockReturnValue(undefined);
    const { fixture, root } = await open(pending());
    expect(root.querySelector('[data-testid="time-left"]')?.textContent).toMatch(/\d+:\d{2}/);
    expect(root.querySelector('[data-testid="attempt-failed"]')).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="pay-online"]')!.click();
    await fixture.whenStable();
    http
      .expectOne('/api/v1/payments/o1/initiate')
      .flush({ paymentId: 'p1', checkoutUrl: 'https://sandbox.example/pay?s=1' });
    await fixture.whenStable();
    expect(go).toHaveBeenCalledWith('https://sandbox.example/pay?s=1');
  });

  it('offers a retry after a failed attempt and shows why a retry is refused', async () => {
    const { fixture, root } = await open(pending('FAILED'));
    expect(root.querySelector('[data-testid="attempt-failed"]')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="pay-online"]')!.click();
    await fixture.whenStable();
    http.expectOne('/api/v1/payments/o1/initiate').flush(
      {
        title: 'Conflict',
        status: 409,
        code: 'PAYMENT_HOLD_EXPIRED',
        detail: 'The time to pay for this order has run out. Please place a new order.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="pay-error"]')?.textContent).toContain(
      'time to pay for this order has run out',
    );
  });

  it('says a confirmed online order is paid and offers no payment', async () => {
    const { root } = await open(
      detail({ paymentMethod: 'ONLINE', payment: { method: 'ONLINE', status: 'SUCCEEDED' } }),
    );
    expect(root.querySelector('[data-testid="online-payment"]')).toBeNull();
    expect(root.querySelector('[data-testid="paid-online"]')).not.toBeNull();
  });
});

describe('OrderPage payment received after expiry (QA-03)', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const latePaid = (
    payment: Partial<OrderDetail['payment']> = {},
    overrides: Partial<OrderDetail> = {},
  ): OrderDetail =>
    detail({
      status: 'EXPIRED',
      paymentStatus: 'SUCCEEDED',
      paymentMethod: 'ONLINE',
      cancellable: false,
      payment: { method: 'ONLINE', status: 'SUCCEEDED', underReview: true, ...payment },
      ...overrides,
    });

  const open = async (order: OrderDetail) => {
    const fixture = TestBed.createComponent(OrderPage);
    fixture.componentRef.setInput('orderId', order.orderId);
    await settle();
    http.expectOne(`/api/v1/orders/${order.orderId}`).flush(order);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    return {
      late: () => root.querySelector('[data-testid="late-payment"]'),
      refund: () => root.querySelector('[data-testid="refund-note"]'),
    };
  };

  it('explains a late payment while the shop is reviewing it', async () => {
    const { late, refund } = await open(latePaid());
    const text = late()?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('Payment received after order expiry');
    expect(text).toContain(
      "We received your payment after your order expired. Our team is reviewing the payment and order status. We'll update you once the review is complete.",
    );
    expect(text).toContain(
      "If the order cannot be fulfilled, we'll arrange a refund according to our refund policy.",
    );
    expect(late()?.getAttribute('aria-labelledby')).toBe('late-payment-title');
    expect(refund()).toBeNull();
  });

  it('says nothing once the case was closed without action', async () => {
    const { late } = await open(latePaid({ underReview: false }));
    expect(late()).toBeNull();
  });

  it('says nothing when the server does not report a review (older API)', async () => {
    const { late } = await open(latePaid({ underReview: undefined }));
    expect(late()).toBeNull();
  });

  it('lets the refund note take over once a refund was opened', async () => {
    const { late, refund } = await open(latePaid({ refundStatus: 'REQUESTED' }));
    expect(late()).toBeNull();
    expect(refund()?.textContent).toContain('processing a refund');
  });

  it('says nothing for an expired order that was never paid, or a reinstated one', async () => {
    const unpaid = await open(
      latePaid({ status: 'PENDING', underReview: false }, { paymentStatus: 'PENDING' }),
    );
    expect(unpaid.late()).toBeNull();
    const reinstated = await open(
      latePaid({ underReview: false }, { orderId: 'o2', status: 'CONFIRMED' }),
    );
    expect(reinstated.late()).toBeNull();
  });
});

describe('OrderPage notification wording (ADR-0034)', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const open = async (order: OrderDetail) => {
    const fixture = TestBed.createComponent(OrderPage);
    fixture.componentRef.setInput('orderId', order.orderId);
    await settle();
    http.expectOne(`/api/v1/orders/${order.orderId}`).flush(order);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  };

  const refunding = () =>
    detail({
      status: 'CANCELLED',
      cancellable: false,
      payment: { method: 'ONLINE', status: 'SUCCEEDED', refundStatus: 'REQUESTED' },
    });

  it('promises an SMS for a refund only while SMS notices are sent', async () => {
    const root = await open(refunding());
    expect(root.querySelector('[data-testid="refund-note"]')?.textContent).toContain(
      'will send you an SMS',
    );
    expect(root.querySelector('[data-testid="no-sms"]')).toBeNull();
  });

  it('says nothing about SMS for a refund when SMS is disabled, and says how to follow the order', async () => {
    smsState.set(false);
    const root = await open(
      detail({
        payment: { method: 'COD', status: 'PENDING', refundStatus: 'APPROVED' },
      }),
    );
    expect(root.querySelector('[data-testid="refund-note"]')?.textContent).toContain(
      'Check this page to see when it is done',
    );
    expect(root.querySelector('[data-testid="refund-note"]')?.textContent).not.toContain('SMS');
    expect(root.querySelector('[data-testid="no-sms"]')?.textContent).toContain(
      'We do not send SMS updates. Check this page',
    );
  });

  it('never promises an SMS while it is not known whether SMS is sent', async () => {
    smsState.set(null);
    const root = await open(refunding());
    expect(root.querySelector('[data-testid="refund-note"]')?.textContent).not.toContain('SMS');
    // Not "we do not send SMS" either: that is only said once the server has said so.
    expect(root.querySelector('[data-testid="no-sms"]')).toBeNull();
  });

  it('does not show the no-SMS guidance on an order that is already over', async () => {
    smsState.set(false);
    for (const status of ['CANCELLED', 'EXPIRED', 'DELIVERED'] as const) {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), smsOn],
      });
      http = TestBed.inject(HttpTestingController);
      const root = await open(detail({ status, cancellable: false }));
      expect(root.querySelector('[data-testid="no-sms"]')).toBeNull();
      http.verify();
    }
  });
});
