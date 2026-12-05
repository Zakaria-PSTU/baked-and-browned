import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, Provider, isDevMode } from '@angular/core';
import { Observable, catchError, map, of, throwError } from 'rxjs';
import type { Category, Product, ProductPage } from '../app/core/api/generated/models';
import { CatalogApi } from '../app/features/catalog/catalog-api';
import { DEFAULT_HOME_CONTENT, HOME_CONTENT, HomeContent } from '../app/features/home/home-content';
import { SIGNATURE_READER } from '../app/features/home/signature-products';
import { CATEGORY_IMAGES, CATEGORY_IMAGE_FILES, CategoryImage } from '../app/layout/category-media';
import { UNAVAILABLE, Unavailable } from '../app/layout/unavailable';
import {
  PREVIEW_BANNER_IMAGE,
  PREVIEW_CATEGORY_IMAGES,
  PREVIEW_CATEGORY_NAMES,
  PREVIEW_PRODUCTS,
} from './illustrative-media';

/*
 * LOCAL PREVIEW ONLY (`npm run start:preview`). Illustrative content fills gaps in the browser;
 * nothing is written to the database, and anything genuine takes precedence.
 */

export const PREVIEW_PRODUCT_NOTE: Unavailable = {
  short: 'Preview only',
  badge: 'Preview',
  long: 'Preview only: cannot be ordered.',
};
export const PREVIEW_CATEGORY_NOTE: Unavailable = {
  short: 'Preview only',
  badge: 'Preview',
  long: 'Preview only: not on the menu.',
};

/*
 * The objects made up here, remembered by identity. A slug or an id never decides: what the API
 * returned is a different object and is never in this map.
 */
const invented = new WeakMap<object, Unavailable>();

function invent<T extends object>(item: T, why: Unavailable): T {
  invented.set(item, why);
  return item;
}

export const previewUnavailable = (item: object): Unavailable | null => invented.get(item) ?? null;

/** Genuine categories win; illustrative ones are added only for slugs the API did not return. */
export function withPreviewCategories(real: readonly Category[]): Category[] {
  const known = new Set(real.map((category) => category.slug));
  const added = Object.entries(PREVIEW_CATEGORY_NAMES)
    .filter(([slug]) => !known.has(slug))
    .map(([slug, name]) => invent({ id: `preview-${slug}`, slug, name }, PREVIEW_CATEGORY_NOTE));
  return [...real, ...added];
}

export function withPreviewContent(real: HomeContent): HomeContent {
  const { banner } = real;
  return {
    ...real,
    signatureSlugs: real.signatureSlugs.length
      ? real.signatureSlugs
      : Object.keys(PREVIEW_PRODUCTS),
    banner:
      banner.published && banner.image
        ? banner
        : { ...banner, published: true, image: banner.image ?? PREVIEW_BANNER_IMAGE },
  };
}

/**
 * A genuine product keeps its own `imageUrl`; without one it may borrow the illustration. A slug
 * the API does not know (404) gets an illustrative card, whose ORDER is disabled, so nothing
 * illustrative can reach a product page or a cart. Other errors stay errors.
 */
export function readPreviewProduct(
  slug: string,
  read: (slug: string) => Observable<Product>,
): Observable<Product> {
  const preview = PREVIEW_PRODUCTS[slug];
  if (!preview) return read(slug);
  return read(slug).pipe(
    map((product) => (product.imageUrl ? product : { ...product, imageUrl: preview.image })),
    catchError((error: unknown) =>
      error instanceof HttpErrorResponse && error.status === 404
        ? of(
            invent<Product>(
              {
                id: `preview-${slug}`,
                slug,
                name: preview.name,
                description: preview.description,
                imageUrl: preview.image,
                // Required by the type; the signature card shows no price.
                basePrice: '0.00' as unknown as Product['basePrice'],
                categoryId: 'preview',
                currency: 'BDT',
                customizationGroups: [],
                disallowedCombinations: [],
                minLeadHours: 0,
              },
              PREVIEW_PRODUCT_NOTE,
            ),
          )
        : throwError(() => error),
    ),
  );
}

/**
 * On the catalogue and product pages, a genuine product without a picture may borrow the illustration for its
 * slug. It stays the genuine product; its own `imageUrl` always wins, and nothing is added.
 */
export function borrowPreviewImage(product: Product): Product {
  if (product.imageUrl || !Object.hasOwn(PREVIEW_PRODUCTS, product.slug)) return product;
  return { ...product, imageUrl: PREVIEW_PRODUCTS[product.slug].image };
}

@Injectable()
class PreviewCatalogApi extends CatalogApi {
  override products(query: Parameters<CatalogApi['products']>[0]): Observable<ProductPage> {
    return super
      .products(query)
      .pipe(map((page) => ({ ...page, content: page.content.map(borrowPreviewImage) })));
  }

  override product(slug: string): Observable<Product> {
    return super.product(slug).pipe(map(borrowPreviewImage));
  }

  override categories(): Observable<Category[]> {
    return super.categories().pipe(map(withPreviewCategories));
  }
}

/** A second guard: even if bundled by mistake, an optimised build ignores the preview. */
export function previewProviders(enabled: boolean): Provider[] {
  if (!enabled) return [];
  const images: Readonly<Record<string, CategoryImage>> = {
    ...PREVIEW_CATEGORY_IMAGES,
    ...CATEGORY_IMAGE_FILES,
  };
  return [
    { provide: CatalogApi, useClass: PreviewCatalogApi },
    {
      provide: CATEGORY_IMAGES,
      useValue: images,
    },
    { provide: HOME_CONTENT, useValue: withPreviewContent(DEFAULT_HOME_CONTENT) },
    { provide: SIGNATURE_READER, useValue: readPreviewProduct },
    { provide: UNAVAILABLE, useValue: previewUnavailable },
  ];
}

export const PREVIEW_PROVIDERS: Provider[] = previewProviders(isDevMode());
