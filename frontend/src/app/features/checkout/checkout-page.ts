import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import type {
  CheckoutQuote,
  CheckoutQuoteRequest,
  DeliveryZone,
  PaymentMethod,
} from '../../core/api/generated/models';
import { AuthSession } from '../../core/auth/auth-session';
import { problemOf, userMessage } from '../../core/http/problem';
import { BD_MOBILE_PATTERN, normalizeBdMobile } from '../auth/phone';
import { KeepClear } from '../../layout/back-to-top';
import { CartStore } from '../cart/cart-store';
import { BdtPipe, formatBdt } from '../../shared/bdt.pipe';
import { formatDhakaDay, formatDhakaRange, nextDhakaDates } from '../../shared/dhaka-time';
import { ExternalNavigation } from '../../shared/external-navigation';
import { CheckoutApi } from './checkout-api';
import { forgetAttempt, idempotencyKeyFor } from './checkout-attempt';
import { injectOperationGuard } from './checkout-lifecycle';

/** How many days ahead customers can pick a delivery date. */
export const BOOKING_DAYS = 14;

/**
 * Checkout: delivery details, a slot, then a server quote the customer confirms before placing
 * the order, paid cash on delivery, by transfer or online. Every amount shown comes from the
 * server; any change after a quote drops it, so the total placed is always the total reviewed.
 */
@Component({
  selector: 'bb-checkout-page',
  imports: [ReactiveFormsModule, RouterLink, BdtPipe, KeepClear],
  templateUrl: './checkout-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CheckoutPage {
  private readonly api = inject(CheckoutApi);
  private readonly router = inject(Router);
  private readonly external = inject(ExternalNavigation);
  protected readonly cart = inject(CartStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly beginOperation = injectOperationGuard();

  protected readonly zones = rxResource({ stream: () => this.api.zones() });

  protected readonly dates = nextDhakaDates(new Date(), BOOKING_DAYS);
  protected readonly date = signal(this.dates[0]);
  protected readonly slots = rxResource({
    params: () => this.date(),
    stream: ({ params }) => this.api.slots(params),
  });
  protected readonly slotId = signal<string | null>(null);

  /**
   * What the server offers here (contract v1.4): transfer with configured receiving accounts
   * (ADR-0022), online with an active gateway. Until it answers, or if it fails, only cash.
   */
  protected readonly methods = rxResource({ stream: () => this.api.paymentMethods() });
  protected readonly manualOffered = computed(() => this.offered('MANUAL'));
  protected readonly onlineOffered = computed(() => this.offered('ONLINE'));
  protected readonly paymentMethod = signal<PaymentMethod>('COD');

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(150)],
    }),
    phone: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    area: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    address: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(5), Validators.maxLength(500)],
    }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  /** The server's quote for exactly the request shown; cleared by any change. */
  protected readonly quote = signal<CheckoutQuote | null>(null);
  protected readonly busy = signal(false);
  /** The order is placed and the browser is on its way to the payment page. */
  protected readonly redirecting = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The refusal for too many cash orders in progress, so its message can link to them. */
  protected readonly orderLimitError = signal<string | null>(null);

  private readonly summary = viewChild<ElementRef<HTMLElement>>('summary');

  protected readonly formatDay = formatDhakaDay;
  protected readonly formatRange = formatDhakaRange;

  constructor() {
    const user = inject(AuthSession).user();
    if (user) {
      this.form.patchValue({ name: user.fullName, phone: user.phone });
    }
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.quote.set(null);
    });
    // The cart can change in another tab while this page is open.
    effect(() => {
      this.cart.items();
      this.quote.set(null);
    });
  }

  /** "Dhanmondi · delivery ৳60.00 (orders from ৳500.00)". Amounts as the server sent them. */
  protected zoneLabel(zone: DeliveryZone): string {
    const minimum = zone.minOrderAmount ? ` (orders from ${formatBdt(zone.minOrderAmount)})` : '';
    return `${zone.name} · delivery ${formatBdt(zone.deliveryFee)}${minimum}`;
  }

  private offered(method: PaymentMethod): boolean {
    return this.methods.hasValue() && this.methods.value().includes(method);
  }

  protected choosePayment(method: PaymentMethod): void {
    this.paymentMethod.set(method);
    this.error.set(null);
  }

  protected chooseDate(event: Event): void {
    this.date.set((event.target as HTMLSelectElement).value);
    this.slotId.set(null);
    this.quote.set(null);
  }

  protected chooseSlot(id: string): void {
    this.slotId.set(id);
    this.quote.set(null);
  }

  protected phoneInvalid(): boolean {
    const control = this.form.controls.phone;
    return control.touched && !BD_MOBILE_PATTERN.test(normalizeBdMobile(control.value));
  }

  protected review(): void {
    const request = this.request();
    if (!request || this.busy()) {
      return;
    }
    const live = this.beginOperation();
    if (!live()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.api
      .quote(request)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (quote) => {
          if (!live()) {
            return;
          }
          this.quote.set(quote);
          this.focusSummary();
        },
        error: (err: unknown) => {
          if (live()) {
            this.error.set(userMessage(err, 'We could not price your order. Please try again.'));
          }
        },
      });
  }

  /**
   * "Review total" goes away once priced, which would drop keyboard focus. It moves to the summary,
   * one step before "Place order", so a repeated key press cannot place the order. Focus the
   * customer has moved to a field meanwhile is left alone.
   */
  private focusSummary(): void {
    const active = document.activeElement;
    if (!active || active === document.body || active instanceof HTMLButtonElement) {
      this.summary()?.nativeElement.focus();
    }
  }

  protected place(): void {
    const request = this.request();
    if (!request || !this.quote() || this.busy()) {
      return;
    }
    const live = this.beginOperation();
    if (!live()) {
      return;
    }
    const body = { ...request, paymentMethod: this.paymentMethod() };
    const submitted = JSON.stringify(this.cart.items());
    this.busy.set(true);
    this.error.set(null);
    this.api
      .place({ ...body, idempotencyKey: idempotencyKeyFor(body) })
      .pipe(
        // Stops listening only: the server may still place the order. The attempt key is kept.
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (order) => {
          if (!live()) {
            return;
          }
          forgetAttempt();
          // A cart changed meanwhile (another tab) is not the one just ordered: keep it.
          if (JSON.stringify(this.cart.items()) === submitted) {
            this.cart.clear();
          }
          if (order.paymentMethod === 'ONLINE') {
            this.startOnlinePayment(order.orderId, live);
          } else {
            this.showPlaced(order.orderId);
          }
        },
        error: (err: unknown) => {
          if (!live()) {
            return;
          }
          // A slot or stock change since the quote makes it stale; price again before retrying.
          this.quote.set(null);
          const message = userMessage(err, 'We could not place your order. Please try again.');
          this.error.set(message);
          if (problemOf(err)?.code === 'COD_ACTIVE_ORDER_LIMIT_REACHED') {
            this.orderLimitError.set(message);
          }
        },
      });
  }

  private showPlaced(orderId: string): void {
    void this.router.navigate(['/orders', orderId], { queryParams: { placed: 1 } });
  }

  /**
   * Straight on to the hosted payment page. The order is placed either way, so if the page cannot
   * be opened the order page shows it with a button to try again.
   */
  private startOnlinePayment(orderId: string, live: () => boolean): void {
    this.redirecting.set(true);
    this.api
      .startOnlinePayment(orderId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (url) => {
          if (!live()) {
            return;
          }
          try {
            this.external.go(url);
          } catch {
            this.showPlaced(orderId);
          }
        },
        error: () => {
          if (live()) {
            this.showPlaced(orderId);
          }
        },
      });
  }

  /** The request, or null (marking fields) while something is missing or invalid. */
  private request(): CheckoutQuoteRequest | null {
    this.form.markAllAsTouched();
    const slotId = this.slotId();
    const items = this.cart.items();
    const v = this.form.getRawValue();
    const phone = normalizeBdMobile(v.phone);
    if (this.form.invalid || !BD_MOBILE_PATTERN.test(phone)) {
      this.error.set('Please check the delivery details below.');
      return null;
    }
    if (!slotId) {
      this.error.set('Please choose a delivery time.');
      return null;
    }
    if (items.length === 0) {
      this.error.set('Your cart is empty.');
      return null;
    }
    if (this.cart.needsText()) {
      this.error.set('A personal message was removed. Go back to your cart to enter it again.');
      return null;
    }
    const notes = v.notes.trim();
    return {
      deliverySlotId: slotId,
      delivery: {
        name: v.name.trim(),
        phone,
        area: v.area,
        address: v.address.trim(),
        ...(notes ? { notes } : {}),
      },
      items: items.map((i) => i.line),
    };
  }
}
