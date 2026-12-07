import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, expand, map, reduce, EMPTY } from 'rxjs';
import { ApiConfiguration } from '../../core/api/generated/api-configuration';
import {
  adminCreateCategory,
  adminCreateProduct,
  adminGetProduct,
  adminGetProductRecipe,
  adminListCategories,
  adminListProducts,
  adminSetProductRecipe,
  adminUpdateCategory,
  adminUpdateProduct,
} from '../../core/api/generated/functions';
import type {
  AdminCategory,
  AdminProduct,
  CategoryWrite,
  ProductIngredientLine,
  ProductStatus,
  ProductWrite,
} from '../../core/api/generated/models';

/** The server's largest page (AdminCatalogController). */
const PAGE = 100;

/** A recipe with the `ETag` header it arrived with (ADR-0035); null when there was none. */
export interface VersionedRecipe {
  lines: ProductIngredientLine[];
  etag: string | null;
}

/** ADMIN catalogue reads and writes (contract tag Admin), returning response bodies. */
@Injectable({ providedIn: 'root' })
export class AdminCatalogueApi {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;

  categories(): Observable<AdminCategory[]> {
    return adminListCategories(this.http, this.rootUrl).pipe(map((r) => r.body));
  }

  createCategory(body: CategoryWrite): Observable<AdminCategory> {
    return adminCreateCategory(this.http, this.rootUrl, { body }).pipe(map((r) => r.body));
  }

  /** `body.version` is the loaded version (ADR-0033); a stale one is refused with 409. */
  updateCategory(categoryId: string, body: CategoryWrite): Observable<AdminCategory> {
    return adminUpdateCategory(this.http, this.rootUrl, { categoryId, body }).pipe(
      map((r) => r.body),
    );
  }

  /** Every product, following the pages, so a filter by name sees all of them. */
  products(
    filter: { status?: ProductStatus; categoryId?: string } = {},
  ): Observable<AdminProduct[]> {
    const page = (n: number) =>
      adminListProducts(this.http, this.rootUrl, { ...filter, page: n, size: PAGE }).pipe(
        map((r) => r.body),
      );
    return page(0).pipe(
      expand((p) =>
        p.content.length > 0 && (p.page + 1) * p.size < p.totalElements ? page(p.page + 1) : EMPTY,
      ),
      reduce((all, p) => all.concat(p.content), [] as AdminProduct[]),
    );
  }

  product(productId: string): Observable<AdminProduct> {
    return adminGetProduct(this.http, this.rootUrl, { productId }).pipe(map((r) => r.body));
  }

  createProduct(body: ProductWrite): Observable<AdminProduct> {
    return adminCreateProduct(this.http, this.rootUrl, { body }).pipe(map((r) => r.body));
  }

  /** Replaces the whole record (PATCH semantics); `body.version` is the loaded version. */
  updateProduct(productId: string, body: ProductWrite): Observable<AdminProduct> {
    return adminUpdateProduct(this.http, this.rootUrl, { productId, body }).pipe(
      map((r) => r.body),
    );
  }

  /** Lines only: used to warn before publishing a product with no recipe. */
  recipe(productId: string): Observable<ProductIngredientLine[]> {
    return this.versionedRecipe(productId).pipe(map((r) => r.lines));
  }

  versionedRecipe(productId: string): Observable<VersionedRecipe> {
    return adminGetProductRecipe(this.http, this.rootUrl, { productId }).pipe(
      map((r) => ({ lines: r.body, etag: r.headers.get('ETag') })),
    );
  }

  /** Replaces the whole recipe, only if it is still at `etag` (409 STALE_VERSION otherwise). */
  replaceRecipe(
    productId: string,
    body: ProductIngredientLine[],
    etag: string,
  ): Observable<VersionedRecipe> {
    return adminSetProductRecipe(this.http, this.rootUrl, {
      productId,
      'If-Match': etag,
      body,
    }).pipe(map((r) => ({ lines: r.body, etag: r.headers.get('ETag') })));
  }
}
