import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { OrderDetail } from '../../core/api/generated/models';
import { userMessage } from '../../core/http/problem';
import { KeepClear } from '../../layout/back-to-top';
import { BdtPipe } from '../../shared/bdt.pipe';
import { ExternalNavigation } from '../../shared/external-navigation';
import { CheckoutApi } from '../checkout/checkout-api';
import { injectOperationGuard } from '../checkout/checkout-lifecycle';
import { timeLeft } from './manual-payment-panel';

/**
 * Paying an ONLINE order that is still waiting for payment: the time left on the hold (ADR-0008)
 * and a button to the provider's hosted page. Coming back from that page proves nothing; the order
 * shows as paid only once the server has verified the provider's callback.
 */
@Component({
  selector: 'bb-online-payment-panel',
  imports: [BdtPipe, KeepClear],
  templateUrl: './online-payment-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnlinePaymentPanel {
  private readonly api = inject(CheckoutApi);
  private readonly external = inject(ExternalNavigation);
  private readonly destroyRef = inject(DestroyRef);
  private readonly beginOperation = injectOperationGuard();

  readonly order = input.required<OrderDetail>();

  /** The last attempt failed or was cancelled on the provider's page. */
  protected readonly lastAttemptFailed = computed(() => {
    const status = this.order().payment.status;
    return status === 'FAILED' || status === 'CANCELLED';
  });

  private readonly now = signal(Date.now());
  protected readonly remaining = computed(() => {
    const deadline = this.order().expiresAt;
    return deadline ? timeLeft(deadline, this.now()) : null;
  });

  /** Stays true once the browser is on its way to the provider. */
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  protected pay(): void {
    if (this.busy()) {
      return;
    }
    const owned = this.beginOperation();
    if (!owned()) {
      return;
    }
    const orderId = this.order().orderId;
    /** False for an answer to nobody, or about an order this panel no longer shows. */
    const current = (): boolean => {
      if (!owned()) {
        return false;
      }
      if (this.order().orderId === orderId) {
        return true;
      }
      this.busy.set(false);
      return false;
    };
    this.busy.set(true);
    this.error.set(null);
    this.api
      .startOnlinePayment(orderId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (url) => {
          if (!current()) {
            return;
          }
          try {
            this.external.go(url);
          } catch {
            this.busy.set(false);
            this.error.set('We could not open the payment page. Please try again.');
          }
        },
        error: (err: unknown) => {
          if (current()) {
            this.busy.set(false);
            this.error.set(
              userMessage(err, 'We could not open the payment page. Please try again.'),
            );
          }
        },
      });
  }
}
