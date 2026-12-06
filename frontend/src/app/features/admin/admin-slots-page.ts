import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import type { AdminDeliverySlot } from '../../core/api/generated/models';
import { problemOf } from '../../core/http/problem';
import { dhakaDate, formatDhakaDay, formatDhakaRange } from '../../shared/dhaka-time';
import { AdminDeliveryApi } from './admin-delivery-api';
import { parseWhole, saveFailure } from './catalogue-form';
import { MAX_RANGE_DAYS, daysBetween, dhakaInstant } from './dhaka-input';

/**
 * ADMIN delivery slots: list a date range (Asia/Dhaka), create one slot at a time, change
 * capacity and open or close. Capacity cannot go below the units already reserved: checked here
 * and again by the server, which is the authority. Closing a slot keeps its reservations.
 * Slots carry no version (unlike zones), so two admins editing the same slot are not told about
 * each other: the last save wins, within the reservation floor.
 */
@Component({
  selector: 'bb-admin-slots-page',
  imports: [RouterLink],
  templateUrl: './admin-slots-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminSlotsPage {
  private readonly api = inject(AdminDeliveryApi);

  protected readonly from = signal(dhakaDate(new Date()));
  protected readonly to = signal(dhakaDate(new Date(Date.now() + 13 * 86_400_000)));

  protected readonly rangeError = computed(() => {
    const days = daysBetween(this.from(), this.to());
    if (days === null) {
      return 'Enter both dates.';
    }
    if (days < 0) {
      return 'The end date must not be before the start date.';
    }
    if (days > MAX_RANGE_DAYS) {
      return `Show at most ${MAX_RANGE_DAYS} days at a time.`;
    }
    return null;
  });

  protected readonly slots = rxResource({
    params: () => (this.rangeError() ? undefined : { from: this.from(), to: this.to() }),
    stream: ({ params }) => this.api.slots(params.from, params.to),
  });

  protected readonly days = computed(() => {
    const byDay = new Map<string, AdminDeliverySlot[]>();
    const all = this.slots.hasValue() ? this.slots.value() : [];
    for (const s of [...all].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
      const key = dhakaDate(new Date(s.startAt));
      byDay.set(key, [...(byDay.get(key) ?? []), s]);
    }
    return [...byDay].map(([date, list]) => ({ date, label: formatDhakaDay(date), slots: list }));
  });

  protected readonly range = formatDhakaRange;

  // Create form
  protected readonly creating = signal(false);
  protected readonly date = signal('');
  protected readonly start = signal('10:00');
  protected readonly end = signal('12:00');
  protected readonly capacity = signal('');
  protected readonly open = signal(false);
  protected readonly submitted = signal(false);

  // Edit one slot
  protected readonly editingId = signal<string | null>(null);
  protected readonly editCapacity = signal('');
  protected readonly editOpen = signal(false);
  protected readonly editSubmitted = signal(false);

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal<string | null>(null);

  protected readonly createErrors = computed(() => {
    const e: Record<string, string> = {};
    const start = dhakaInstant(this.date(), this.start());
    const end = dhakaInstant(this.date(), this.end());
    if (!start) {
      e['date'] = 'Enter a real date and a start time (HH:MM).';
    } else if (start.getTime() <= Date.now()) {
      e['date'] = 'The slot must start in the future.';
    }
    if (!end || (start && end.getTime() <= start.getTime())) {
      e['end'] = 'The end time must be after the start time.';
    }
    if (parseWhole(this.capacity(), 1, 100000) === null) {
      e['capacity'] = 'Enter a whole number, 1 or more.';
    }
    return e;
  });

  protected pickRange(which: 'from' | 'to', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    (which === 'from' ? this.from : this.to).set(value);
  }

  protected showCreate(): void {
    this.creating.set(true);
    this.submitted.set(false);
    this.error.set(null);
    this.done.set(null);
    this.date.set(this.from());
    this.capacity.set('');
    this.open.set(false);
  }

  protected type(field: 'date' | 'start' | 'end' | 'capacity', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    const target = { date: this.date, start: this.start, end: this.end, capacity: this.capacity }[
      field
    ];
    target.set(value);
  }

  protected toggle(which: 'open' | 'editOpen', event: Event): void {
    (which === 'open' ? this.open : this.editOpen).set((event.target as HTMLInputElement).checked);
  }

  protected create(): void {
    this.submitted.set(true);
    this.done.set(null);
    const start = dhakaInstant(this.date(), this.start());
    const end = dhakaInstant(this.date(), this.end());
    if (this.busy() || Object.keys(this.createErrors()).length > 0 || !start || !end) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.api
      .createSlot({
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        capacityUnits: parseWhole(this.capacity(), 1, 100000) ?? 1,
        active: this.open(),
      })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.done.set(`Slot created for ${formatDhakaDay(this.date())}.`);
          this.creating.set(false);
          this.slots.reload();
        },
        error: (err: unknown) => this.error.set(saveFailure(err).message),
      });
  }

  protected edit(s: AdminDeliverySlot): void {
    this.editingId.set(s.id);
    this.editCapacity.set(String(s.capacityUnits));
    this.editOpen.set(s.active);
    this.editSubmitted.set(false);
    this.error.set(null);
    this.done.set(null);
  }

  protected cancelEdit(): void {
    this.editingId.set(null);
  }

  protected editError(s: AdminDeliverySlot): string | null {
    const capacity = parseWhole(this.editCapacity(), 1, 100000);
    if (capacity === null) {
      return 'Enter a whole number, 1 or more.';
    }
    if (capacity < s.reservedUnits) {
      return `Capacity cannot be lower than the ${s.reservedUnits} units already reserved.`;
    }
    return null;
  }

  protected saveEdit(s: AdminDeliverySlot): void {
    this.editSubmitted.set(true);
    this.done.set(null);
    if (this.busy() || this.editError(s)) {
      return;
    }
    this.update(
      s,
      parseWhole(this.editCapacity(), 1, 100000) ?? s.capacityUnits,
      this.editOpen(),
      true,
    );
  }

  /** Open or close in one click, keeping the capacity. */
  protected setOpen(s: AdminDeliverySlot, active: boolean): void {
    if (this.busy()) {
      return;
    }
    this.done.set(null);
    this.update(s, s.capacityUnits, active, false);
  }

  private update(
    s: AdminDeliverySlot,
    capacityUnits: number,
    active: boolean,
    fromForm: boolean,
  ): void {
    this.busy.set(true);
    this.error.set(null);
    this.api
      .updateSlot(s.id, { capacityUnits, active })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.done.set('The slot was saved.');
          if (fromForm) {
            this.editingId.set(null);
          }
          this.slots.reload();
        },
        error: (err: unknown) => {
          if (problemOf(err)?.code === 'CAPACITY_BELOW_RESERVED') {
            this.error.set(
              'More units were reserved in the meantime, so the capacity was not lowered. The list has been reloaded.',
            );
            this.slots.reload();
          } else {
            this.error.set(saveFailure(err).message);
          }
        },
      });
  }
}
