import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import type { AdminDeliveryZone, DeliveryZoneWrite } from '../../core/api/generated/models';
import { BdtPipe } from '../../shared/bdt.pipe';
import { AdminDeliveryApi } from './admin-delivery-api';
import { SaveFailure, parsePrice, parseWhole, saveFailure } from './catalogue-form';

type Editing = { id: string | null; version: number } | null;

/** Mirrors the server's code pattern (DeliveryZoneWrite). */
const CODE = /^[A-Z0-9_]{2,60}$/;

/**
 * ADMIN delivery zones (ADR-0033): list, create, edit fee, minimum order, sort order and
 * active. Every update sends the whole zone with the version it was loaded at; a stale version
 * keeps the admin's edits until they choose to reload. A new zone starts inactive and a zone
 * cannot be activated without a fee, and no fee is ever suggested. Placed orders keep the fee
 * they were quoted.
 */
@Component({
  selector: 'bb-admin-zones-page',
  imports: [RouterLink, BdtPipe],
  templateUrl: './admin-zones-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminZonesPage {
  private readonly api = inject(AdminDeliveryApi);

  protected readonly zones = rxResource({ stream: () => this.api.zones() });

  protected readonly sorted = computed(() =>
    [...(this.zones.value() ?? [])].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    ),
  );

  protected readonly editing = signal<Editing>(null);
  protected readonly code = signal('');
  protected readonly name = signal('');
  protected readonly fee = signal('');
  protected readonly minOrder = signal('');
  protected readonly sortOrder = signal('0');
  protected readonly active = signal(false);
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal<SaveFailure | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly rowError = signal<string | null>(null);

  protected readonly errors = computed(() => {
    const e: Record<string, string> = {};
    if (!CODE.test(this.code())) {
      e['code'] = 'Use 2 to 60 capital letters, numbers or underscores.';
    }
    const name = this.name().trim();
    if (name.length < 2 || name.length > 120) {
      e['name'] = 'Enter a name of 2 to 120 characters.';
    }
    const fee = this.fee().trim();
    if (fee !== '' && parsePrice(fee) === null) {
      e['fee'] = 'Enter the fee in taka, for example 60 or 60.50.';
    }
    if (this.active() && fee === '') {
      e['fee'] = 'A zone needs a delivery fee before it can be active.';
    }
    const min = this.minOrder().trim();
    if (min !== '' && parsePrice(min) === null) {
      e['minOrder'] = 'Enter the amount in taka, or leave it empty for no minimum.';
    }
    if (parseWhole(this.sortOrder(), 0, 100000) === null) {
      e['sortOrder'] = 'Enter a whole number, 0 or more.';
    }
    return e;
  });

  protected startNew(): void {
    this.open({ id: null, version: 0 }, '', '', '', '', '0', false);
  }

  protected edit(z: AdminDeliveryZone): void {
    this.open(
      { id: z.id, version: z.version },
      z.code,
      z.name,
      z.deliveryFee == null ? '' : String(z.deliveryFee),
      z.minOrderAmount == null ? '' : String(z.minOrderAmount),
      String(z.sortOrder),
      z.active,
    );
  }

  private open(
    e: Editing,
    code: string,
    name: string,
    fee: string,
    min: string,
    sort: string,
    active: boolean,
  ): void {
    this.editing.set(e);
    this.code.set(code);
    this.name.set(name);
    this.fee.set(fee);
    this.minOrder.set(min);
    this.sortOrder.set(sort);
    this.active.set(active);
    this.submitted.set(false);
    this.failure.set(null);
    this.done.set(null);
    this.rowError.set(null);
  }

  protected cancel(): void {
    this.editing.set(null);
    this.failure.set(null);
  }

  protected type(field: 'code' | 'name' | 'fee' | 'minOrder' | 'sortOrder', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    switch (field) {
      case 'code':
        this.code.set(value);
        break;
      case 'name':
        this.name.set(value);
        break;
      case 'fee':
        this.fee.set(value);
        break;
      case 'minOrder':
        this.minOrder.set(value);
        break;
      case 'sortOrder':
        this.sortOrder.set(value);
        break;
    }
  }

  protected toggleActive(event: Event): void {
    this.active.set((event.target as HTMLInputElement).checked);
  }

  private body(): DeliveryZoneWrite {
    const fee = this.fee().trim();
    const min = this.minOrder().trim();
    return {
      code: this.code(),
      name: this.name().trim(),
      deliveryFee: fee === '' ? null : parsePrice(fee),
      minOrderAmount: min === '' ? null : parsePrice(min),
      sortOrder: parseWhole(this.sortOrder(), 0, 100000) ?? 0,
      active: this.active(),
    };
  }

  protected save(): void {
    const editing = this.editing();
    this.submitted.set(true);
    if (!editing || this.busy() || Object.keys(this.errors()).length > 0) {
      return;
    }
    this.busy.set(true);
    this.failure.set(null);
    const body = this.body();
    const call =
      editing.id === null
        ? this.api.createZone(body)
        : this.api.updateZone(editing.id, { ...body, version: editing.version });
    call.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: (saved) => {
        this.done.set(
          editing.id === null ? `${saved.name} was created.` : `${saved.name} was saved.`,
        );
        this.editing.set(null);
        this.zones.reload();
      },
      error: (err: unknown) => this.failure.set(saveFailure(err)),
    });
  }

  /** Activate or deactivate in one click: the whole zone again, with the loaded version. */
  protected setActive(z: AdminDeliveryZone, active: boolean): void {
    if (this.busy()) {
      return;
    }
    this.rowError.set(null);
    this.done.set(null);
    if (active && z.deliveryFee == null) {
      this.rowError.set(`${z.name} has no delivery fee yet. Edit it and set one first.`);
      return;
    }
    this.busy.set(true);
    const body: DeliveryZoneWrite = {
      code: z.code,
      name: z.name,
      deliveryFee: z.deliveryFee ?? null,
      minOrderAmount: z.minOrderAmount ?? null,
      sortOrder: z.sortOrder,
      active,
      version: z.version,
    };
    this.api
      .updateZone(z.id, body)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.done.set(`${z.name} is now ${active ? 'open for delivery' : 'closed'}.`);
          this.zones.reload();
        },
        error: (err: unknown) => {
          const f = saveFailure(err);
          this.rowError.set(
            f.kind === 'stale'
              ? `${z.name} was changed by someone else, so nothing was saved. Reload the list and try again.`
              : f.message,
          );
        },
      });
  }

  /** After a stale-version refusal, only on the admin's request: replaces their edits. */
  protected loadLatest(): void {
    const id = this.editing()?.id;
    if (!id) {
      return;
    }
    this.api.zones().subscribe({
      next: (all) => {
        const latest = all.find((z) => z.id === id);
        if (latest) {
          this.edit(latest);
        } else {
          this.cancel();
          this.rowError.set('That zone no longer exists.');
        }
        this.zones.reload();
      },
      error: () =>
        this.failure.set({ kind: 'other', message: 'We could not load the latest version.' }),
    });
  }
}
