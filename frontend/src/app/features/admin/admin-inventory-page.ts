import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import type { Ingredient, InventoryMovement } from '../../core/api/generated/models';
import { problemOf, userMessage } from '../../core/http/problem';
import { AdminInventoryApi } from './admin-inventory-api';

/** Up to 11 whole digits and 3 decimals, matching the server's Quantity (precision 14, scale 3). */
const QUANTITY = /^\d{1,11}(\.\d{1,3})?$/;

/** A non-negative quantity with at most three decimals, or null. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  return QUANTITY.test(t) ? Number(t) : null;
}

/** Low when a threshold is set and available stock has fallen to it (same rule as the dashboard). */
export function isLowStock(i: Ingredient): boolean {
  return i.lowStockThreshold != null && i.available <= i.lowStockThreshold;
}

interface Adjusting {
  ingredient: Ingredient;
  expected: number;
}
interface Failure {
  kind: 'stale' | 'other';
  message: string;
}

/**
 * ADMIN inventory (ADR-0033): ingredients with on-hand, reserved and available quantities, create,
 * adjust and movement history. Every adjustment sends the on-hand quantity that was loaded; if
 * stock changed meanwhile the server refuses, the typed quantity and reason stay in the form, and
 * stock is only re-read when the admin asks. Reserved stock is owned by orders and never edited.
 */
@Component({
  selector: 'bb-admin-inventory-page',
  imports: [RouterLink, DatePipe],
  templateUrl: './admin-inventory-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminInventoryPage {
  private readonly api = inject(AdminInventoryApi);

  protected readonly ingredients = rxResource({ stream: () => this.api.ingredients() });
  protected readonly sorted = computed(() =>
    [...(this.ingredients.value() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly isLow = isLowStock;

  protected readonly done = signal<string | null>(null);

  // Create form
  protected readonly creating = signal(false);
  protected readonly cName = signal('');
  protected readonly cUnit = signal('');
  protected readonly cOnHand = signal('');
  protected readonly cThreshold = signal('');
  protected readonly cSubmitted = signal(false);
  protected readonly cBusy = signal(false);
  protected readonly cFailure = signal<string | null>(null);

  protected readonly cErrors = computed(() => {
    const e: Record<string, string> = {};
    const name = this.cName().trim();
    if (name.length < 2 || name.length > 120) {
      e['name'] = 'Enter a name of 2 to 120 characters.';
    }
    const unit = this.cUnit().trim();
    if (unit.length < 1 || unit.length > 20) {
      e['unit'] = 'Enter a unit of up to 20 characters, for example kg or pcs.';
    }
    const onHand = this.cOnHand().trim();
    if (onHand !== '' && parseQuantity(onHand) === null) {
      e['onHand'] = 'Enter a quantity with up to 3 decimal places, or leave it empty for 0.';
    }
    const t = this.cThreshold().trim();
    if (t !== '' && parseQuantity(t) === null) {
      e['threshold'] = 'Enter a quantity with up to 3 decimal places, or leave it empty.';
    }
    return e;
  });

  // Adjust form
  protected readonly adjusting = signal<Adjusting | null>(null);
  protected readonly newOnHand = signal('');
  protected readonly reason = signal('');
  protected readonly aSubmitted = signal(false);
  protected readonly aBusy = signal(false);
  protected readonly aFailure = signal<Failure | null>(null);
  protected readonly aNotice = signal<string | null>(null);
  protected readonly reloading = signal(false);
  protected readonly reloadError = signal<string | null>(null);
  private latestToken = 0;
  private latestSub: Subscription | null = null;

  protected readonly aErrors = computed(() => {
    const e: Record<string, string> = {};
    const target = parseQuantity(this.newOnHand());
    const a = this.adjusting();
    if (target === null) {
      e['onHand'] = 'Enter the new on-hand quantity with up to 3 decimal places.';
    } else if (a && target < a.ingredient.reserved) {
      e['onHand'] =
        `On-hand cannot be below the ${a.ingredient.reserved} already reserved for orders.`;
    }
    const r = this.reason().trim();
    if (r.length < 3 || r.length > 300) {
      e['reason'] = 'Give a reason of 3 to 300 characters.';
    }
    return e;
  });

  // Movements
  protected readonly history = signal<Ingredient | null>(null);
  protected readonly movements = signal<InventoryMovement[]>([]);
  protected readonly mPage = signal(0);
  protected readonly mTotal = signal(0);
  protected readonly mSize = 20;
  protected readonly mLoading = signal(false);
  protected readonly mError = signal(false);
  private historyToken = 0;
  private historySub: Subscription | null = null;
  protected readonly mHasNext = computed(() => (this.mPage() + 1) * this.mSize < this.mTotal());

  // ---- create ----
  protected startCreate(): void {
    this.creating.set(true);
    this.cName.set('');
    this.cUnit.set('');
    this.cOnHand.set('');
    this.cThreshold.set('');
    this.cSubmitted.set(false);
    this.cFailure.set(null);
    this.done.set(null);
  }

  protected cancelCreate(): void {
    this.creating.set(false);
  }

  protected typeCreate(field: 'name' | 'unit' | 'onHand' | 'threshold', event: Event): void {
    const v = (event.target as HTMLInputElement).value;
    const target = {
      name: this.cName,
      unit: this.cUnit,
      onHand: this.cOnHand,
      threshold: this.cThreshold,
    }[field];
    target.set(v);
  }

  protected create(): void {
    this.cSubmitted.set(true);
    if (this.cBusy() || Object.keys(this.cErrors()).length > 0) {
      return;
    }
    this.cBusy.set(true);
    this.cFailure.set(null);
    const onHand = parseQuantity(this.cOnHand());
    const threshold = parseQuantity(this.cThreshold());
    this.api
      .create({
        name: this.cName().trim(),
        unit: this.cUnit().trim(),
        ...(onHand === null ? {} : { onHand }),
        ...(threshold === null ? {} : { lowStockThreshold: threshold }),
      })
      .pipe(finalize(() => this.cBusy.set(false)))
      .subscribe({
        next: (saved) => {
          this.done.set(`${saved.name} was added.`);
          this.creating.set(false);
          this.ingredients.reload();
        },
        error: (err: unknown) =>
          this.cFailure.set(userMessage(err, 'We could not add the ingredient. Please try again.')),
      });
  }

  // ---- adjust ----
  protected startAdjust(i: Ingredient): void {
    this.abandonReload();
    this.adjusting.set({ ingredient: i, expected: i.onHand });
    this.newOnHand.set(String(i.onHand));
    this.reason.set('');
    this.aSubmitted.set(false);
    this.aFailure.set(null);
    this.aNotice.set(null);
    this.done.set(null);
  }

  /** Invalidates any in-flight stock reload so a late response cannot touch another context. */
  private abandonReload(): void {
    this.latestToken++;
    this.latestSub?.unsubscribe();
    this.latestSub = null;
    this.reloading.set(false);
    this.reloadError.set(null);
  }

  protected cancelAdjust(): void {
    this.abandonReload();
    this.adjusting.set(null);
    this.aFailure.set(null);
    this.aNotice.set(null);
  }

  protected typeAdjust(field: 'onHand' | 'reason', event: Event): void {
    const v = (event.target as HTMLInputElement).value;
    (field === 'onHand' ? this.newOnHand : this.reason).set(v);
  }

  protected adjust(): void {
    const a = this.adjusting();
    this.aSubmitted.set(true);
    if (!a || this.aBusy() || this.reloading() || Object.keys(this.aErrors()).length > 0) {
      return;
    }
    const target = parseQuantity(this.newOnHand());
    if (target === null) {
      return;
    }
    this.aBusy.set(true);
    this.aFailure.set(null);
    this.aNotice.set(null);
    this.api
      .adjust(a.ingredient.id, target, this.reason().trim(), a.expected)
      .pipe(finalize(() => this.aBusy.set(false)))
      .subscribe({
        next: (saved) => {
          this.abandonReload();
          this.done.set(`${saved.name} on-hand is now ${saved.onHand} ${saved.unit}.`);
          this.adjusting.set(null);
          this.ingredients.reload();
          if (this.history()?.id === saved.id) {
            this.showHistory(saved);
          }
        },
        error: (err: unknown) => {
          const stale = problemOf(err)?.code === 'STALE_ON_HAND';
          this.aFailure.set({
            kind: stale ? 'stale' : 'other',
            message: stale
              ? 'Stock changed after you opened this form, so nothing was saved. Your quantity and reason are still here. Load the latest stock to see the current on-hand, then review and save again.'
              : userMessage(err, 'We could not save the adjustment. Please try again.'),
          });
        },
      });
  }

  /** After a stale refusal, only on request: re-reads stock, keeps the typed inputs. */
  protected loadLatest(): void {
    const a = this.adjusting();
    if (!a || this.aBusy() || this.reloading()) {
      return;
    }
    const token = ++this.latestToken;
    const id = a.ingredient.id;
    this.reloading.set(true);
    this.reloadError.set(null);
    const current = () => token === this.latestToken && this.adjusting()?.ingredient.id === id;
    this.latestSub = this.api.ingredients().subscribe({
      next: (all) => {
        if (!current()) {
          return;
        }
        this.reloading.set(false);
        const latest = all.find((i) => i.id === id);
        if (!latest) {
          this.cancelAdjust();
          this.done.set(null);
          this.ingredients.reload();
          return;
        }
        this.adjusting.set({ ingredient: latest, expected: latest.onHand });
        this.aFailure.set(null);
        this.aNotice.set(
          `Latest stock loaded: on-hand is now ${latest.onHand} ${latest.unit}. Your quantity and reason were kept; check them before saving.`,
        );
        this.ingredients.reload();
      },
      error: () => {
        if (current()) {
          this.reloading.set(false);
          this.reloadError.set('We could not load the latest stock. Try again.');
        }
      },
    });
  }

  // ---- movements ----
  protected showHistory(i: Ingredient, page = 0): void {
    const token = this.invalidateHistory();
    if (this.history()?.id !== i.id) {
      this.movements.set([]);
      this.mPage.set(0);
      this.mTotal.set(0);
    }
    this.history.set(i);
    this.mLoading.set(true);
    this.mError.set(false);
    this.historySub = this.api.movements(i.id, page, this.mSize).subscribe({
      next: (p) => {
        if (token !== this.historyToken) {
          return;
        }
        this.movements.set(p.content);
        this.mPage.set(p.page);
        this.mTotal.set(p.totalElements);
        this.mLoading.set(false);
      },
      error: () => {
        if (token === this.historyToken) {
          this.mError.set(true);
          this.mLoading.set(false);
        }
      },
    });
  }

  /** Makes any in-flight movements request obsolete; returns the token of the next one. */
  private invalidateHistory(): number {
    this.historySub?.unsubscribe();
    this.historySub = null;
    return ++this.historyToken;
  }

  protected closeHistory(): void {
    this.invalidateHistory();
    this.history.set(null);
    this.movements.set([]);
    this.mPage.set(0);
    this.mTotal.set(0);
    this.mLoading.set(false);
    this.mError.set(false);
  }

  protected goto(delta: number): void {
    const h = this.history();
    if (h && !this.mLoading()) {
      this.showHistory(h, this.mPage() + delta);
    }
  }
}
