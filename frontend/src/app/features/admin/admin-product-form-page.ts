import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { finalize, forkJoin, of } from 'rxjs';
import type { AdminProduct, ProductStatus, ProductWrite } from '../../core/api/generated/models';
import { AdminCatalogueApi } from './admin-catalogue-api';
import { PRODUCT_STATUS_LABELS } from './admin-products-page';
import { AdminRecipeEditor } from './admin-recipe-editor';
import { SLUG, SaveFailure, parsePrice, parseWhole, saveFailure, slugFrom } from './catalogue-form';

type Field =
  'name' | 'slug' | 'description' | 'price' | 'image' | 'lead' | 'units' | 'cutoff' | 'category';

/**
 * Create or edit one product (`/admin/products/new`, `/admin/products/:productId`). An update
 * replaces the whole record with the version it was loaded at; a stale version keeps the admin's
 * edits and offers an explicit reload (ADR-0033). Publishing never happens silently: moving a
 * product to ACTIVE lists what is incomplete first (no recipe, no customization groups, no image)
 * and needs a second, explicit click. The product recipe is edited in its own section with its own
 * save (ADR-0035). Customization assignments and combinations are not edited here (ADR-0033: no
 * safe read/write round trip yet).
 */
@Component({
  selector: 'bb-admin-product-form-page',
  imports: [RouterLink, AdminRecipeEditor],
  templateUrl: './admin-product-form-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminProductFormPage {
  private readonly api = inject(AdminCatalogueApi);
  private readonly router = inject(Router);

  /** Route parameter `:productId`; the literal `new` on `/admin/products/new`. */
  readonly productId = input.required<string>();

  /** The product being edited, or null when creating. */
  protected readonly id = computed(() => (this.productId() === 'new' ? null : this.productId()));

  protected readonly labels = PRODUCT_STATUS_LABELS;
  protected readonly statuses: ProductStatus[] = ['DRAFT', 'ACTIVE', 'ARCHIVED'];

  protected readonly loaded = rxResource({
    params: () => this.id(),
    stream: ({ params }) =>
      forkJoin({
        categories: this.api.categories(),
        product: params ? this.api.product(params) : of(null),
      }),
  });

  protected readonly notFound = computed(() => {
    const error = this.loaded.error();
    const cause = error && 'cause' in error ? error.cause : error;
    return cause instanceof HttpErrorResponse && cause.status === 404;
  });

  protected readonly categories = computed(() =>
    this.loaded.hasValue() ? this.loaded.value().categories : [],
  );

  /** The record as loaded or last saved: its version and status are what the next save builds on. */
  protected readonly original = signal<AdminProduct | null>(null);

  protected readonly name = signal('');
  protected readonly slug = signal('');
  protected readonly slugTouched = signal(false);
  protected readonly description = signal('');
  protected readonly price = signal('');
  protected readonly imageUrl = signal('');
  protected readonly lead = signal('24');
  protected readonly units = signal('1');
  protected readonly cutoff = signal('24');
  protected readonly categoryId = signal('');
  protected readonly status = signal<ProductStatus>('DRAFT');

  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal<SaveFailure | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly publishWarnings = signal<string[] | null>(null);

  /** The product whose recipe section the admin opened. */
  protected readonly recipeFor = signal<string | null>(null);

  private filledFor: string | null = null;

  constructor() {
    // Fills the form once per loaded record, never over the admin's edits.
    effect(() => {
      if (!this.loaded.hasValue()) {
        return;
      }
      const value = this.loaded.value();
      const key = value.product?.id ?? '';
      if (this.filledFor !== key) {
        this.filledFor = key;
        untracked(() => this.fill(value.product));
      }
    });
  }

  protected readonly creating = computed(() => this.id() === null);

  protected readonly errors = computed(() => {
    const e: Partial<Record<Field, string>> = {};
    const name = this.name().trim();
    if (name.length === 0 || name.length > 180) {
      e.name = 'Enter a name of up to 180 characters.';
    }
    if (!SLUG.test(this.slug()) || this.slug().length > 200) {
      e.slug = 'Use lowercase letters, numbers and single hyphens, up to 200 characters.';
    }
    if (this.description().length > 5000) {
      e.description = 'The description can be at most 5000 characters.';
    }
    if (parsePrice(this.price()) === null) {
      e.price = 'Enter the price in taka, for example 1250 or 1250.50.';
    }
    const image = this.imageUrl().trim();
    if (image !== '' && (!/^https:\/\/\S+$/i.test(image) || image.length > 2048)) {
      e.image = 'The image address must start with https:// (up to 2048 characters).';
    }
    if (parseWhole(this.lead(), 0, 100000) === null) {
      e.lead = 'Enter whole hours, 0 or more.';
    }
    if (parseWhole(this.units(), 1, 100000) === null) {
      e.units = 'Enter a whole number, 1 or more.';
    }
    if (parseWhole(this.cutoff(), 0, 720) === null) {
      e.cutoff = 'Enter whole hours from 0 to 720.';
    }
    if (!this.categoryId()) {
      e.category = 'Choose a category.';
    }
    return e;
  });

  private fill(p: AdminProduct | null): void {
    this.original.set(p);
    this.name.set(p?.name ?? '');
    this.slug.set(p?.slug ?? '');
    this.slugTouched.set(p !== null);
    this.description.set(p?.description ?? '');
    this.price.set(p ? String(p.basePrice) : '');
    this.imageUrl.set(p?.imageUrl ?? '');
    this.lead.set(String(p?.minLeadHours ?? 24));
    this.units.set(String(p?.productionUnits ?? 1));
    this.cutoff.set(String(p?.cancellationCutoffHours ?? 24));
    this.categoryId.set(p?.categoryId ?? this.categories()[0]?.id ?? '');
    this.status.set(p?.status ?? 'DRAFT');
    this.submitted.set(false);
    this.failure.set(null);
    this.publishWarnings.set(null);
  }

  protected type(field: Field | 'status', event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)
      .value;
    this.publishWarnings.set(null);
    switch (field) {
      case 'name':
        this.name.set(value);
        if (!this.slugTouched()) {
          this.slug.set(slugFrom(value));
        }
        break;
      case 'slug':
        this.slugTouched.set(true);
        this.slug.set(value);
        break;
      case 'description':
        this.description.set(value);
        break;
      case 'price':
        this.price.set(value);
        break;
      case 'image':
        this.imageUrl.set(value);
        break;
      case 'lead':
        this.lead.set(value);
        break;
      case 'units':
        this.units.set(value);
        break;
      case 'cutoff':
        this.cutoff.set(value);
        break;
      case 'category':
        this.categoryId.set(value);
        break;
      case 'status':
        this.status.set(value as ProductStatus);
        break;
    }
  }

  private body(): ProductWrite {
    const image = this.imageUrl().trim();
    const original = this.original();
    return {
      categoryId: this.categoryId(),
      name: this.name().trim(),
      slug: this.slug(),
      description: this.description().trim() || undefined,
      basePrice: parsePrice(this.price()) ?? 0,
      minLeadHours: parseWhole(this.lead(), 0, 100000) ?? 0,
      productionUnits: parseWhole(this.units(), 1, 100000) ?? 1,
      cancellationCutoffHours: parseWhole(this.cutoff(), 0, 720) ?? 24,
      imageUrl: image === '' ? null : image,
      status: this.status(),
      ...(original ? { version: original.version } : {}),
    };
  }

  /** Whether this save would publish: a new product, or one not ACTIVE yet, going ACTIVE. */
  private publishing(): boolean {
    return this.status() === 'ACTIVE' && this.original()?.status !== 'ACTIVE';
  }

  protected save(confirmed = false): void {
    this.submitted.set(true);
    this.done.set(null);
    if (this.busy() || Object.keys(this.errors()).length > 0) {
      return;
    }
    if (this.publishing() && !confirmed) {
      this.checkBeforePublishing();
      return;
    }
    this.send();
  }

  /** Lists what is incomplete; the admin then decides. Never changes anything. */
  private checkBeforePublishing(): void {
    const original = this.original();
    this.busy.set(true);
    (original ? this.api.recipe(original.id) : of([]))
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (recipe) => {
          const warnings: string[] = [];
          if (recipe.length === 0) {
            warnings.push(
              'No recipe is set. Add one in the Recipe section so ingredient use is accounted for before customers order it.',
            );
          }
          if (!original || original.customizationGroups.length === 0) {
            warnings.push(
              'This product has no customization groups. That is fine if it has no options to choose; otherwise customers cannot pick them.',
            );
          }
          if (this.imageUrl().trim() === '') {
            warnings.push('There is no image, so the menu shows a placeholder.');
          }
          if (warnings.length === 0) {
            this.send();
          } else {
            this.publishWarnings.set(warnings);
          }
        },
        error: () =>
          this.publishWarnings.set([
            'We could not check the recipe. Publish only if you know this product is complete.',
          ]),
      });
  }

  protected publishAnyway(): void {
    if (this.busy()) {
      return;
    }
    this.publishWarnings.set(null);
    this.send();
  }

  protected backToDraft(): void {
    this.status.set(this.original()?.status === 'ARCHIVED' ? 'ARCHIVED' : 'DRAFT');
    this.publishWarnings.set(null);
  }

  private send(): void {
    const original = this.original();
    this.busy.set(true);
    this.failure.set(null);
    const call = original
      ? this.api.updateProduct(original.id, this.body())
      : this.api.createProduct(this.body());
    call.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: (saved) => {
        if (!original) {
          void this.router.navigate(['/admin/products', saved.id], { replaceUrl: true });
          this.done.set(`${saved.name} was created as ${saved.status.toLowerCase()}.`);
          return;
        }
        this.fill(saved);
        this.done.set(`${saved.name} was saved.`);
      },
      error: (err: unknown) => this.failure.set(saveFailure(err)),
    });
  }

  /** The admin's explicit request after a stale-version refusal; only now are their edits replaced. */
  protected loadLatest(): void {
    const id = this.original()?.id;
    if (!id) {
      return;
    }
    this.api.product(id).subscribe({
      next: (latest) => {
        this.fill(latest);
        this.done.set('Loaded the latest version. Re-apply your edits and save again.');
      },
      error: () =>
        this.failure.set({ kind: 'other', message: 'We could not load the latest version.' }),
    });
  }
}
