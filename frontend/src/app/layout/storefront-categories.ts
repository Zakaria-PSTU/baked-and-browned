import { Injectable, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { CatalogApi } from '../features/catalog/catalog-api';
import { orderCategories } from './storefront-config';
import { UNAVAILABLE, type Unavailable } from './unavailable';

/**
 * The storefront's active categories, loaded once and shared by the header, the mega menu and the
 * mobile drawer. Only API-backed categories are shown; a failed load is shown as an error state.
 */
@Injectable({ providedIn: 'root' })
export class StorefrontCategories {
  private readonly api = inject(CatalogApi);
  private readonly why = inject(UNAVAILABLE);

  readonly categories = rxResource({
    stream: () => this.api.categories().pipe(map((list) => orderCategories(list))),
  });

  /** Why the loaded category with this slug cannot be followed, or `null` when it can. */
  unavailable(slug: string): Unavailable | null {
    const resource = this.categories;
    const list = !resource.error() && resource.hasValue() ? resource.value() : [];
    const category = list.find((c) => c.slug === slug);
    return category ? this.why(category) : null;
  }

  reload(): void {
    this.categories.reload();
  }
}
