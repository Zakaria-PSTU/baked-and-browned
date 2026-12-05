import { InjectionToken } from '@angular/core';
import type { Category } from '../core/api/generated/models';

/**
 * Category photographs and the categories shown as tiles, shared by the home page grid and the
 * collections menu. Both are keyed by the slug the API returns, so nothing here creates a category:
 * a tile appears only when the API lists its slug.
 *
 * To add or replace a photograph: put an optimised copy of an approved original in
 * `public/media/categories/`, add an entry under its slug below, then check the crop and that the
 * label stays readable over it. A category without an entry shows a neutral tile.
 */
export interface CategoryImage {
  /** Same-origin path, for example `/media/categories/brownies.webp`. */
  readonly src: string;
  /** The file's own pixel size; the tile crops it to a square. */
  readonly width: number;
  readonly height: number;
  /** CSS `object-position` for the square crop. */
  readonly focus?: string;
}

/** No photograph is approved yet. */
export const CATEGORY_IMAGE_FILES: Readonly<Record<string, CategoryImage>> = {};

export const CATEGORY_IMAGES = new InjectionToken<Readonly<Record<string, CategoryImage>>>(
  'bb.categoryImages',
  { providedIn: 'root', factory: () => CATEGORY_IMAGE_FILES },
);

export interface CategoryTileRef {
  readonly slug: string;
  readonly label: string;
}

/** The home page grid, in order: the first three are the large tiles. */
export const HOME_TILES: readonly CategoryTileRef[] = [
  { slug: 'brownies', label: 'Brownies' },
  { slug: 'signature-cakes', label: 'Cakes' },
  { slug: 'bomboloni', label: 'Bomboloni' },
  { slug: 'cookies-and-treats', label: 'Cookies' },
  { slug: 'swiss-roll', label: 'Swiss Rolls' },
  { slug: 'cheesecakes', label: 'Cheesecakes' },
  { slug: 'brioche-and-buns', label: 'Brioche & Buns' },
];

/** The four photograph squares in the collections menu. */
export const FEATURED_SLUGS: readonly string[] = [
  'brownies',
  'signature-cakes',
  'bomboloni',
  'cookies-and-treats',
];

/** The tiles whose category the API returns, in the configured order. */
export function availableTiles(
  categories: readonly Category[],
  slugs: readonly string[] = HOME_TILES.map((tile) => tile.slug),
): CategoryTileRef[] {
  return slugs
    .filter((slug) => categories.some((category) => category.slug === slug))
    .map((slug) => HOME_TILES.find((tile) => tile.slug === slug)!);
}
