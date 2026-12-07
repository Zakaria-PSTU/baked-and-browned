import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription, forkJoin } from 'rxjs';
import type { Ingredient, ProductIngredientLine } from '../../core/api/generated/models';
import { problemOf, userMessage } from '../../core/http/problem';
import { AdminCatalogueApi, VersionedRecipe } from './admin-catalogue-api';
import { AdminInventoryApi } from './admin-inventory-api';
import { parseQuantity } from './admin-inventory-page';

/** The only ETag form the server issues and accepts (ADR-0035). */
const ETAG = /^"\d{1,18}"$/;

interface Row {
  key: number;
  ingredientId: string;
  quantity: string;
}

/**
 * One product's recipe: quantities per sellable unit, in each ingredient's own unit. A save
 * replaces the whole recipe and always names the `ETag` it was loaded at; without a usable one
 * nothing is sent. After 409 the admin's rows stay, and saving is blocked until they reload and
 * see the stored recipe. Responses for a previous product or an earlier load are ignored.
 */
@Component({
  selector: 'bb-admin-recipe-editor',
  imports: [RouterLink],
  templateUrl: './admin-recipe-editor.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminRecipeEditor {
  private readonly api = inject(AdminCatalogueApi);
  private readonly inventory = inject(AdminInventoryApi);

  readonly productId = input.required<string>();

  protected readonly ingredients = signal<Ingredient[]>([]);
  /** The stored recipe as last read or saved; null until the first load succeeds. */
  protected readonly stored = signal<ProductIngredientLine[] | null>(null);
  private readonly etag = signal<string | null>(null);
  protected readonly rows = signal<Row[]>([]);

  protected readonly loading = signal(false);
  protected readonly loadError = signal(false);
  protected readonly busy = signal(false);
  protected readonly stale = signal(false);
  protected readonly reviewing = signal(false);
  protected readonly confirmingClear = signal(false);
  protected readonly submitted = signal(false);
  protected readonly failure = signal<string | null>(null);
  protected readonly done = signal<string | null>(null);

  private readonly byId = computed(() => new Map(this.ingredients().map((i) => [i.id, i])));
  protected readonly tokenMissing = computed(() => !ETAG.test(this.etag() ?? ''));

  protected readonly errors = computed(() => {
    const rows = this.rows();
    return rows.map((row) => {
      const e: { ingredient?: string; quantity?: string } = {};
      if (!row.ingredientId) {
        e.ingredient = 'Choose an ingredient.';
      } else if (!this.byId().has(row.ingredientId)) {
        e.ingredient = 'This ingredient is not in the inventory.';
      } else if (rows.filter((r) => r.ingredientId === row.ingredientId).length > 1) {
        e.ingredient = 'This ingredient is listed more than once.';
      }
      if (!parseQuantity(row.quantity)) {
        e.quantity = 'Enter a quantity above 0 with up to 3 decimal places.';
      }
      return e;
    });
  });

  /** Moves on with every product change, load and destroy; older responses are dropped. */
  private context = 0;
  private loadSub: Subscription | null = null;
  private nextKey = 0;

  constructor() {
    effect(() => {
      const id = this.productId();
      untracked(() => this.open(id));
    });
    inject(DestroyRef).onDestroy(() => {
      this.context++;
      this.loadSub?.unsubscribe();
    });
  }

  private open(productId: string): void {
    this.stored.set(null);
    this.etag.set(null);
    this.rows.set([]);
    this.busy.set(false);
    this.stale.set(false);
    this.reviewing.set(false);
    this.confirmingClear.set(false);
    this.submitted.set(false);
    this.failure.set(null);
    this.done.set(null);
    this.load(productId);
  }

  /** The first load fills the rows; a later one keeps them and shows the stored recipe. */
  private load(productId: string): void {
    const context = ++this.context;
    this.loadSub?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(false);
    this.loadSub = forkJoin({
      recipe: this.api.versionedRecipe(productId),
      ingredients: this.inventory.ingredients(),
    }).subscribe({
      next: ({ recipe, ingredients }) => {
        if (context !== this.context) {
          return;
        }
        const first = this.stored() === null;
        this.loading.set(false);
        this.ingredients.set([...ingredients].sort((a, b) => a.name.localeCompare(b.name)));
        this.accept(recipe);
        this.stale.set(false);
        this.failure.set(null);
        this.confirmingClear.set(false);
        this.reviewing.set(!first);
        if (first) {
          this.fill(recipe.lines);
        }
      },
      error: () => {
        if (context === this.context) {
          this.loading.set(false);
          this.loadError.set(true);
        }
      },
    });
  }

  private accept(recipe: VersionedRecipe): void {
    this.stored.set(recipe.lines);
    this.etag.set(recipe.etag);
  }

  private fill(lines: ProductIngredientLine[]): void {
    this.rows.set(
      lines.map((l) => ({
        key: this.nextKey++,
        ingredientId: l.ingredientId,
        quantity: String(l.quantityPerUnit),
      })),
    );
    this.submitted.set(false);
  }

  protected reload(): void {
    if (!this.busy() && !this.loading()) {
      this.done.set(null);
      this.load(this.productId());
    }
  }

  protected useStored(): void {
    this.fill(this.stored() ?? []);
    this.reviewing.set(false);
    this.confirmingClear.set(false);
  }

  protected unitOf(ingredientId: string): string {
    return this.byId().get(ingredientId)?.unit ?? '';
  }

  protected add(): void {
    this.edit([...this.rows(), { key: this.nextKey++, ingredientId: '', quantity: '' }]);
  }

  protected remove(key: number): void {
    this.edit(this.rows().filter((r) => r.key !== key));
  }

  protected type(key: number, field: 'ingredientId' | 'quantity', event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement).value;
    this.edit(this.rows().map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }

  private edit(rows: Row[]): void {
    this.rows.set(rows);
    this.confirmingClear.set(false);
    this.done.set(null);
  }

  protected cancelClear(): void {
    this.confirmingClear.set(false);
  }

  protected save(confirmedClear = false): void {
    this.submitted.set(true);
    this.done.set(null);
    const etag = this.etag();
    const stored = this.stored();
    if (this.busy() || this.loading() || this.stale() || stored === null) {
      return;
    }
    if (etag === null || this.tokenMissing()) {
      return;
    }
    if (this.errors().some((e) => e.ingredient || e.quantity)) {
      return;
    }
    if (this.rows().length === 0 && stored.length > 0 && !confirmedClear) {
      this.confirmingClear.set(true);
      return;
    }
    const lines = this.rows().map((r) => ({
      ingredientId: r.ingredientId,
      quantityPerUnit: Number(r.quantity.trim()),
    }));
    const context = this.context;
    this.busy.set(true);
    this.failure.set(null);
    this.confirmingClear.set(false);
    // Not unsubscribed on a context change: aborting a write would not tell us whether it applied.
    this.api.replaceRecipe(this.productId(), lines, etag).subscribe({
      next: (saved) => {
        if (context !== this.context) {
          return;
        }
        this.busy.set(false);
        this.reviewing.set(false);
        this.accept(saved);
        this.fill(saved.lines);
        this.done.set('The recipe was saved.');
      },
      error: (err: unknown) => {
        if (context !== this.context) {
          return;
        }
        this.busy.set(false);
        if (problemOf(err)?.code === 'STALE_VERSION') {
          this.stale.set(true);
          this.reviewing.set(false);
        } else {
          this.failure.set(userMessage(err, 'We could not save the recipe. Please try again.'));
        }
      },
    });
  }
}
