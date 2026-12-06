import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import type { AdminCategory, CategoryWrite } from '../../core/api/generated/models';
import { AdminCatalogueApi } from './admin-catalogue-api';
import { SLUG, SaveFailure, parseWhole, saveFailure, slugFrom } from './catalogue-form';

type Editing = { id: string | null; version: number } | null;

/**
 * ADMIN categories (ADR-0033): list in storefront order, create, edit, re-order by sort order and
 * activate or deactivate. Every update sends the whole record with the version it was loaded at.
 * A stale version is explained and the admin's edits are kept until they choose to reload.
 */
@Component({
  selector: 'bb-admin-categories-page',
  imports: [RouterLink],
  templateUrl: './admin-categories-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminCategoriesPage {
  private readonly api = inject(AdminCatalogueApi);

  protected readonly categories = rxResource({ stream: () => this.api.categories() });

  protected readonly sorted = computed(() =>
    [...(this.categories.value() ?? [])].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    ),
  );

  protected readonly editing = signal<Editing>(null);
  protected readonly name = signal('');
  protected readonly slug = signal('');
  protected readonly slugTouched = signal(false);
  protected readonly sortOrder = signal('0');
  protected readonly active = signal(true);
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal<SaveFailure | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly rowError = signal<string | null>(null);

  protected readonly errors = computed(() => {
    const e: Record<string, string> = {};
    const name = this.name().trim();
    if (name.length < 2 || name.length > 100) {
      e['name'] = 'Enter a name of 2 to 100 characters.';
    }
    if (!SLUG.test(this.slug()) || this.slug().length > 120) {
      e['slug'] = 'Use lowercase letters, numbers and single hyphens, up to 120 characters.';
    }
    if (parseWhole(this.sortOrder(), 0, 100000) === null) {
      e['sortOrder'] = 'Enter a whole number, 0 or more.';
    }
    return e;
  });

  protected startNew(): void {
    this.open({ id: null, version: 0 }, '', '', '0', true);
  }

  protected edit(c: AdminCategory): void {
    this.open({ id: c.id, version: c.version }, c.name, c.slug, String(c.sortOrder), c.active);
  }

  private open(e: Editing, name: string, slug: string, sort: string, active: boolean): void {
    this.editing.set(e);
    this.name.set(name);
    this.slug.set(slug);
    this.slugTouched.set(e?.id != null);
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

  protected typeName(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.name.set(value);
    if (!this.slugTouched()) {
      this.slug.set(slugFrom(value));
    }
  }

  protected typeSlug(event: Event): void {
    this.slugTouched.set(true);
    this.slug.set((event.target as HTMLInputElement).value);
  }

  protected typeSort(event: Event): void {
    this.sortOrder.set((event.target as HTMLInputElement).value);
  }

  protected toggleActive(event: Event): void {
    this.active.set((event.target as HTMLInputElement).checked);
  }

  protected save(): void {
    const editing = this.editing();
    this.submitted.set(true);
    if (!editing || this.busy() || Object.keys(this.errors()).length > 0) {
      return;
    }
    const body: CategoryWrite = {
      name: this.name().trim(),
      slug: this.slug(),
      sortOrder: parseWhole(this.sortOrder(), 0, 100000) ?? 0,
      active: this.active(),
    };
    this.send(editing, body);
  }

  /** Activate or deactivate in one click: the whole record again, with the loaded version. */
  protected setActive(c: AdminCategory, active: boolean): void {
    if (this.busy()) {
      return;
    }
    this.rowError.set(null);
    this.done.set(null);
    this.busy.set(true);
    const body: CategoryWrite = {
      name: c.name,
      slug: c.slug,
      sortOrder: c.sortOrder,
      active,
      version: c.version,
    };
    this.api
      .updateCategory(c.id, body)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.done.set(`${c.name} is now ${active ? 'shown' : 'hidden'} on the menu.`);
          this.categories.reload();
        },
        error: (err: unknown) => {
          const f = saveFailure(err);
          this.rowError.set(
            f.kind === 'stale'
              ? `${c.name} was changed by someone else, so nothing was saved. Reload the list and try again.`
              : f.message,
          );
        },
      });
  }

  private send(editing: NonNullable<Editing>, body: CategoryWrite): void {
    this.busy.set(true);
    this.failure.set(null);
    const call =
      editing.id === null
        ? this.api.createCategory(body)
        : this.api.updateCategory(editing.id, { ...body, version: editing.version });
    call.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: (saved) => {
        this.done.set(
          editing.id === null ? `${saved.name} was created.` : `${saved.name} was saved.`,
        );
        this.editing.set(null);
        this.categories.reload();
      },
      error: (err: unknown) => this.failure.set(saveFailure(err)),
    });
  }

  /**
   * After a stale-version refusal: the admin asks for the latest record. Only then are their edits
   * replaced by what is stored.
   */
  protected loadLatest(): void {
    const editing = this.editing();
    if (!editing?.id) {
      return;
    }
    this.api.categories().subscribe({
      next: (all) => {
        const latest = all.find((c) => c.id === editing.id);
        if (latest) {
          this.edit(latest);
        } else {
          this.cancel();
          this.rowError.set('That category no longer exists.');
        }
        this.categories.reload();
      },
      error: () =>
        this.failure.set({ kind: 'other', message: 'We could not load the latest version.' }),
    });
  }
}
