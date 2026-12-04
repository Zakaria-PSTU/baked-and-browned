import { Injectable, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { CatalogApi } from '../features/catalog/catalog-api';
import { orderCategories } from './storefront-config';

/**
 * The storefront's active categories, loaded once and shared by the header, the mega menu and the
 * mobile drawer. Only API-backed categories are shown; a failed load is shown as an error state.
 */
@Injectable({ providedIn: 'root' })
export class StorefrontCategories {
  private readonly api = inject(CatalogApi);

  readonly categories = rxResource({
    stream: () => this.api.categories().pipe(map((list) => orderCategories(list))),
  });

  reload(): void {
    this.categories.reload();
  }
}
