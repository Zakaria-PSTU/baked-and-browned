import type { CategoryImage } from '../app/layout/category-media';

/**
 * LOCAL PREVIEW ONLY. Every illustrative photograph and name, in one place. The files are in
 * `preview-media/`; to replace a photograph, overwrite the file under the same name. See
 * `IMAGE-REPLACEMENT-GUIDE.md`. Nothing here is approved for production or shows a real product.
 */
const file = (name: string, width: number, height = width): CategoryImage => ({
  src: `/media/preview/${name}.png`,
  width,
  height,
});

/** By category slug. A category without an entry stays a neutral square. */
export const PREVIEW_CATEGORY_IMAGES: Readonly<Record<string, CategoryImage>> = {
  brownies: file('category-brownies', 1200),
  'signature-cakes': file('category-signature-cakes', 1200),
  bomboloni: file('category-bomboloni', 1200),
  'cookies-and-treats': file('category-cookies-and-treats', 1200),
  'swiss-roll': file('category-swiss-roll', 1200),
  cheesecakes: file('category-cheesecakes', 1200),
  'brioche-and-buns': file('category-brioche-and-buns', 1200),
  'artisan-breads': file('category-artisan-breads', 1200),
  'pound-cake': file('category-pound-cake', 1200),
};

/** Names for categories the local API does not return, so that their tiles can be seen. */
export const PREVIEW_CATEGORY_NAMES: Readonly<Record<string, string>> = {
  brownies: 'Brownies',
  'signature-cakes': 'Signature Cakes',
  bomboloni: 'Bomboloni',
  cheesecakes: 'Cheesecakes',
  'brioche-and-buns': 'Brioche & Buns',
  'artisan-breads': 'Artisan Breads',
  'cookies-and-treats': 'Cookies & Treats',
  'pound-cake': 'Pound Cake',
  'swiss-roll': 'Swiss Roll',
};

export interface PreviewProduct {
  readonly name: string;
  readonly description: string;
  readonly image: string;
}

/** Signature cards by product slug, in display order. The wording is from the mockscreens. */
export const PREVIEW_PRODUCTS: Readonly<Record<string, PreviewProduct>> = {
  'classic-fudge-brownie': {
    name: 'Classic Fudge Brownie',
    description: 'A rich, decadent brownie with intense chocolate depth.',
    image: file('product-classic-fudge-brownie', 800).src,
  },
  'signature-chocolate-cake': {
    name: 'Signature Chocolate Cake',
    description: 'Moist chocolate layers with silky ganache.',
    image: file('product-signature-chocolate-cake', 800).src,
  },
  'chocolate-bomboloni': {
    name: 'Chocolate Bomboloni',
    description: 'A soft, fluffy doughnut generously filled with chocolate.',
    image: file('product-chocolate-bomboloni', 800).src,
  },
  'chocolate-chip-cookie': {
    name: 'Chocolate Chip Cookie',
    description: 'A classic cookie with chewy texture and rich chocolate chips.',
    image: file('product-chocolate-chip-cookie', 800).src,
  },
  'chocolate-swiss-roll': {
    name: 'Chocolate Swiss Roll',
    description: 'A light chocolate sponge with smooth creamy filling.',
    image: file('product-chocolate-swiss-roll', 800).src,
  },
  'classic-cheesecake': {
    name: 'Classic Cheesecake',
    description: 'A creamy, perfectly balanced cheesecake with a buttery base.',
    image: file('product-classic-cheesecake', 800).src,
  },
};

export const PREVIEW_BANNER_IMAGE = file('editorial-banner', 1448, 1086);
