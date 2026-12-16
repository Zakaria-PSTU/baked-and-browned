import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthSession, SessionUser } from '../../core/auth/auth-session';
import { SessionOwnerStore } from '../../core/auth/session-owner';
import { fakeBrowser } from '../../layout/fake-browser.testing';
import { ExternalNavigation } from '../../shared/external-navigation';
import { NotificationChannels } from '../../shared/notification-channels';
import { CartStore } from '../cart/cart-store';
import { OnlinePaymentPanel } from '../orders/online-payment-panel';
import { forgetAttempt } from './checkout-attempt';
import { CheckoutPage } from './checkout-page';

const settle = () => new Promise((resolve) => setTimeout(resolve));

const SID = '11111111-1111-1111-1111-111111111111';
const OTHER_SID = '22222222-2222-2222-2222-222222222222';
const PAY_URL = 'https://sandbox.example/pay?s=a';

const customerA: SessionUser = {
  id: 'u1',
  fullName: 'Customer A',
  phone: '+8801712345678',
  role: 'CUSTOMER',
};
const customerB: SessionUser = { ...customerA, id: 'u2', fullName: 'Customer B' };

const line = (productId: string) => ({
  slug: productId,
  productName: productId,
  choices: [],
  line: { productId, quantity: 1, selectedOptionIds: [], customTexts: {} },
});

type Method = 'COD' | 'ONLINE';
const placedOrder = (paymentMethod: Method) => ({ orderId: 'order-a', paymentMethod });
const quote = {
  subtotal: 100,
  deliveryFee: 10,
  discount: 0,
  total: 110,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  currency: 'BDT',
};

/** A request abandoned by the client cannot be answered; the assertions judge the effects. */
const answer = (request: TestRequest, body: object, status = 200) => {
  if (!request.cancelled) {
    request.flush(body, { status, statusText: String(status) });
  }
};

describe('checkout lifecycle (V25)', () => {
  let http: HttpTestingController;
  let session: AuthSession;
  let cart: CartStore;
  let go: ReturnType<typeof vi.spyOn>;
  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    forgetAttempt();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificationChannels, useValue: { sms: signal<boolean | null>(true) } },
      ],
    });
    fakeBrowser();
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(AuthSession);
    cart = TestBed.inject(CartStore);
    go = vi.spyOn(TestBed.inject(ExternalNavigation), 'go').mockReturnValue(undefined);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      http.verify({ ignoreCancelled: true });
    } finally {
      TestBed.resetTestingModule();
    }
  });

  const signIn = (user: SessionUser, sessionId: string | null = null) =>
    session.start('token', 900, user, Date.now(), sessionId);

  /** Records the session as this browser's owner, as a real sign-in (in any tab) does. */
  const own = (user: SessionUser, sessionId: string) => {
    const owners = TestBed.inject(SessionOwnerStore);
    expect(owners.adopt(sessionId, user, owners.beginIntent()!)).toBe('adopted');
  };

  const open = async () => {
    const fixture = TestBed.createComponent(CheckoutPage);
    const root = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/v1/delivery-zones').flush([{ code: 'D', name: 'D', deliveryFee: 10 }]);
    http
      .expectOne((r) => r.url === '/api/v1/delivery-slots')
      .flush([{ id: 's1', startAt: '2026-12-20T10:00:00Z', endAt: '2026-12-20T12:00:00Z' }]);
    http.expectOne('/api/v1/payments/methods').flush({ available: ['COD', 'ONLINE'] });
    await fixture.whenStable();
    return { fixture, root };
  };

  const click = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click();

  const fill = async (fixture: ComponentFixture<CheckoutPage>, method: Method) => {
    const root = fixture.nativeElement as HTMLElement;
    for (const [selector, value, event] of [
      ['#area', 'D', 'change'],
      ['#address', 'House 1, Road 1', 'input'],
    ]) {
      const el = root.querySelector<HTMLInputElement>(selector)!;
      el.value = value;
      el.dispatchEvent(new Event(event));
    }
    root.querySelector<HTMLInputElement>('input[name="slot"]')!.click();
    root.querySelector<HTMLInputElement>(`input[value="${method}"]`)!.click();
    await fixture.whenStable();
  };

  /** Customer A with a cart, priced and submitted; the order request is left unanswered. */
  const submit = async (method: Method, sessionId: string | null = null) => {
    signIn(customerA, sessionId);
    if (sessionId) {
      own(customerA, sessionId);
    }
    cart.add(line('cake-a'));
    const page = await open();
    await fill(page.fixture, method);
    click(page.root, 'Review total');
    http.expectOne('/api/v1/checkout/quote').flush(quote);
    await page.fixture.whenStable();
    click(page.root, 'Place order');
    return { ...page, placed: http.expectOne('/api/v1/orders') };
  };

  /** As `submit`, with the order placed and the payment initiation left unanswered. */
  const initiating = async () => {
    const page = await submit('ONLINE');
    page.placed.flush(placedOrder('ONLINE'), { status: 201, statusText: 'Created' });
    await page.fixture.whenStable();
    return { ...page, initiate: http.expectOne('/api/v1/payments/order-a/initiate') };
  };

  const newerCart = () => {
    cart.clear();
    cart.add(line('cake-b'));
  };

  const replacements: [string, () => void][] = [
    ['logout', () => session.clear()],
    ['another customer signs in', () => signIn(customerB)],
    ['the same customer in a new session', () => signIn(customerA)],
  ];

  const expectNoEffects = () => {
    expect(cart.items().map((i) => i.productName)).toEqual(['cake-b']);
    expect(go).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    http.expectNone('/api/v1/payments/order-a/initiate');
    http.expectNone('/api/v1/orders');
  };

  for (const method of ['COD', 'ONLINE'] as const) {
    it(`${method}: a destroyed checkout ignores a late order success`, async () => {
      const { fixture, placed } = await submit(method);
      fixture.destroy();
      newerCart();
      answer(placed, placedOrder(method), 201);
      expectNoEffects();
      // The outcome is unknown to the client: the attempt is kept, so a resubmission is idempotent.
      expect(sessionStorage.getItem('bb.checkout.attempt.v1')).not.toBeNull();
    });

    for (const [name, replace] of replacements) {
      it(`${method}: ${name} during order creation`, async () => {
        const { placed } = await submit(method);
        replace();
        newerCart();
        answer(placed, placedOrder(method), 201);
        expectNoEffects();
      });
    }
  }

  it('another tab taking over the browser during order creation', async () => {
    const { placed } = await submit('ONLINE', SID);
    own(customerB, OTHER_SID);
    newerCart();
    answer(placed, placedOrder('ONLINE'), 201);
    expectNoEffects();
  });

  it('a late order error is not shown after the session is replaced', async () => {
    const { fixture, root, placed } = await submit('COD');
    signIn(customerB);
    answer(placed, { status: 409, code: 'COD_ACTIVE_ORDER_LIMIT_REACHED', detail: 'A only' }, 409);
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('a late quote is not shown after the session is replaced', async () => {
    signIn(customerA);
    cart.add(line('cake-a'));
    const { fixture, root } = await open();
    await fill(fixture, 'COD');
    click(root, 'Review total');
    const pending = http.expectOne('/api/v1/checkout/quote');
    signIn(customerB);
    answer(pending, quote);
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="quote"]')).toBeNull();
  });

  it('an old checkout cannot touch a newer one that is still placing', async () => {
    const old = await submit('COD');
    old.fixture.destroy();
    signIn(customerB);
    const page = await open();
    await fill(page.fixture, 'COD');
    click(page.root, 'Review total');
    http.expectOne('/api/v1/checkout/quote').flush(quote);
    await page.fixture.whenStable();
    click(page.root, 'Place order');
    const newer = http.expectOne('/api/v1/orders');
    answer(old.placed, { status: 500, detail: 'A only' }, 500);
    await page.fixture.whenStable();
    expect(page.root.textContent).toContain('Placing your order');
    expect(page.root.textContent).not.toContain('A only');
    answer(newer, placedOrder('COD'), 201);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('keeps a cart changed while the order was being placed', async () => {
    const { placed } = await submit('COD');
    cart.add(line('cake-b'));
    answer(placed, placedOrder('COD'), 201);
    expect(cart.items().map((i) => i.productName)).toEqual(['cake-a', 'cake-b']);
    expect(navigate).toHaveBeenCalledWith(['/orders', 'order-a'], { queryParams: { placed: 1 } });
  });

  it('an ambiguous order outcome is not retried, and a second click sends nothing', async () => {
    const { fixture, root, placed } = await submit('COD');
    fixture.detectChanges();
    click(root, 'Placing your order');
    http.expectNone('/api/v1/orders');
    placed.error(new ProgressEvent('error'), { status: 0 });
    await fixture.whenStable();
    http.expectNone('/api/v1/orders');
    expect(cart.items().length).toBe(1);
  });

  for (const outcome of ['success', 'error'] as const) {
    const settleInitiation = (request: TestRequest) =>
      outcome === 'success'
        ? answer(request, { checkoutUrl: PAY_URL })
        : answer(request, { status: 503 }, 503);

    it(`a destroyed checkout ignores a late payment initiation ${outcome}`, async () => {
      const { fixture, initiate } = await initiating();
      fixture.destroy();
      settleInitiation(initiate);
      expect(go).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    for (const [name, replace] of replacements) {
      it(`${name} during payment initiation (${outcome})`, async () => {
        const { initiate } = await initiating();
        replace();
        settleInitiation(initiate);
        expect(go).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
      });
    }
  }

  describe('missing personal text (V28)', () => {
    const written = (text: string) => ({
      slug: 'cake',
      productName: 'cake',
      choices: [`Message: ${text}`],
      line: { productId: 'cake', quantity: 1, selectedOptionIds: [], customTexts: { m: text } },
    });

    it('blocks checkout until the customer removes the line and enters it again', async () => {
      cart.add(written('as a guest'));
      signIn(customerA);
      TestBed.tick();
      const { fixture, root } = await open();
      await fill(fixture, 'COD');
      click(root, 'Review total');
      await fixture.whenStable();
      http.expectNone('/api/v1/checkout/quote');
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('enter it again');

      cart.remove(cart.items()[0].id);
      cart.add(written('typed again'));
      await fixture.whenStable();
      click(root, 'Review total');
      const priced = http.expectOne('/api/v1/checkout/quote');
      expect(priced.request.body).toMatchObject({ items: [{ customTexts: { m: 'typed again' } }] });
      priced.flush(quote);
      await fixture.whenStable();
      click(root, 'Place order');
      http.expectOne('/api/v1/orders').flush(placedOrder('COD'));
      expect(cart.items()).toEqual([]);
    });
  });

  it('keeps one operation at a time, so an old completion cannot reset a newer one', async () => {
    const { fixture, root, placed } = await submit('COD');
    signIn(customerB);
    fixture.detectChanges();
    click(root, 'Placing your order');
    http.expectNone('/api/v1/orders');
    answer(placed, placedOrder('COD'), 201);
    await fixture.whenStable();
    expect(root.textContent).not.toContain('Placing your order');
  });

  describe('order page payment button', () => {
    const openPanel = async () => {
      signIn(customerA);
      const fixture = TestBed.createComponent(OnlinePaymentPanel);
      fixture.componentRef.setInput('order', {
        orderId: 'order-a',
        total: 110,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        payment: { method: 'ONLINE', status: 'PENDING' },
      });
      await fixture.whenStable();
      (fixture.nativeElement as HTMLElement).querySelector('button')!.click();
      return { fixture, initiate: http.expectOne('/api/v1/payments/order-a/initiate') };
    };

    it('still opens the payment page for the signed-in owner', async () => {
      const { initiate } = await openPanel();
      answer(initiate, { checkoutUrl: PAY_URL });
      expect(go).toHaveBeenCalledWith(PAY_URL);
    });

    it('ignores a late URL once destroyed', async () => {
      const { fixture, initiate } = await openPanel();
      fixture.destroy();
      answer(initiate, { checkoutUrl: PAY_URL });
      expect(go).not.toHaveBeenCalled();
    });

    for (const [name, replace] of replacements) {
      it(`${name} during payment initiation`, async () => {
        const { initiate } = await openPanel();
        replace();
        answer(initiate, { checkoutUrl: PAY_URL });
        expect(go).not.toHaveBeenCalled();
      });
    }

    it('ignores a late URL after the panel moved to another order', async () => {
      const { fixture, initiate } = await openPanel();
      fixture.componentRef.setInput('order', {
        orderId: 'order-z',
        total: 1,
        payment: { method: 'ONLINE', status: 'PENDING' },
      });
      await fixture.whenStable();
      answer(initiate, { checkoutUrl: PAY_URL });
      expect(go).not.toHaveBeenCalled();
    });
  });
});
