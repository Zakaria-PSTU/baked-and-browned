import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import type { ProductStatus } from '../../core/api/generated/models';
import { BdtPipe } from '../../shared/bdt.pipe';
import { AdminCatalogueApi } from './admin-catalogue-api';

export const PRODUCT_STATUS_LABELS: Record<ProductStatus, string> = {
  DRAFT: 'Draft (not on the menu)',
  ACTIVE: 'Active (on the menu)',
  ARCHIVED: 'Archived (retired)',
};

/**
 * ADMIN product list: filter by category and status (answered by the server) and search by name or
 * slug (done here, over every product the server returned). Editing happens on its own page.
 */
@Component({
  selector: 'bb-admin-products-page',
  imports: [RouterLink, BdtPipe],
  templateUrl: './admin-products-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminProductsPage {
  private readonly api = inject(AdminCatalogueApi);

  protected readonly status = signal<ProductStatus | ''>('');
  protected readonly categoryId = signal('');
  protected readonly search = signal('');
  protected readonly labels = PRODUCT_STATUS_LABELS;
  protected readonly statuses: ProductStatus[] = ['DRAFT', 'ACTIVE', 'ARCHIVED'];

  protected readonly data = rxResource({
    params: () => ({ status: this.status(), categoryId: this.categoryId() }),
    stream: ({ params }) =>
      forkJoin({
        categories: this.api.categories(),
        products: this.api.products({
          status: params.status || undefined,
          categoryId: params.categoryId || undefined,
        }),
      }),
  });

  /** Empty while loading or failed: reading a failed resource's value would throw. */
  protected readonly categoryList = computed(() =>
    this.data.hasValue() ? this.data.value().categories : [],
  );

  protected readonly categoryName = computed(() => {
    const names = new Map(this.categoryList().map((c) => [c.id, c.name]));
    return (id: string) => names.get(id) ?? 'Unknown category';
  });

  protected readonly visible = computed(() => {
    const q = this.search().trim().toLowerCase();
    const all = this.data.hasValue() ? this.data.value().products : [];
    const matched = q
      ? all.filter((p) => p.name.toLowerCase().includes(q) || p.slug.includes(q))
      : all;
    return [...matched].sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly filtered = computed(
    () => this.status() !== '' || this.categoryId() !== '' || this.search().trim() !== '',
  );

  protected pick(target: 'status' | 'category' | 'search', event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement).value;
    if (target === 'status') {
      this.status.set(value as ProductStatus | '');
    } else if (target === 'category') {
      this.categoryId.set(value);
    } else {
      this.search.set(value);
    }
  }

  protected clear(): void {
    this.status.set('');
    this.categoryId.set('');
    this.search.set('');
  }
}
