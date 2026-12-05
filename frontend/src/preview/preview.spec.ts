import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { Product } from '../app/core/api/generated/models';
import { DEFAULT_HOME_CONTENT } from '../app/features/home/home-content';
import { PREVIEW_PRODUCTS } from './illustrative-media';
import { PREVIEW_PROVIDERS } from './preview-providers';
import {
  borrowPreviewImage,
  previewProviders,
  readPreviewProduct,
  withPreviewCategories,
  withPreviewContent,
} from './preview-providers.local';

const slug = 'classic-fudge-brownie';
const failing = (status: number) => () => throwError(() => new HttpErrorResponse({ status }));

describe('local visual preview', () => {
  it('is off in the ordinary configuration and in optimised builds', () => {
    expect(PREVIEW_PROVIDERS).toEqual([]);
    expect(previewProviders(false)).toEqual([]);
    expect(DEFAULT_HOME_CONTENT.signatureSlugs).toEqual([]);
    expect(DEFAULT_HOME_CONTENT.banner.published).toBe(false);
  });

  it('keeps genuine categories and adds only the missing ones', () => {
    const real = { id: '1', slug: 'brownies', name: 'Our Brownies' };
    const all = withPreviewCategories([real]);
    expect(all.filter((c) => c.slug === 'brownies')).toEqual([real]);
    expect(all.length).toBe(9);
  });

  it('prefers genuine signature products and banner image', () => {
    const image = { src: '/media/real.webp', width: 10, height: 10 };
    const content = withPreviewContent({
      ...DEFAULT_HOME_CONTENT,
      signatureSlugs: ['real'],
      banner: { ...DEFAULT_HOME_CONTENT.banner, published: true, image },
    });
    expect(content.signatureSlugs).toEqual(['real']);
    expect(content.banner.image).toBe(image);
  });

  it('keeps a genuine product picture, and illustrates only what is missing', async () => {
    const real = { slug, imageUrl: 'https://img.test/real.webp' } as Product;
    expect(await firstValueFrom(readPreviewProduct(slug, () => of(real)))).toBe(real);
    const bare = { ...real, imageUrl: null };
    const filled = await firstValueFrom(readPreviewProduct(slug, () => of(bare)));
    expect(filled.imageUrl).toBe(PREVIEW_PRODUCTS[slug].image);
    const absent = await firstValueFrom(readPreviewProduct(slug, failing(404)));
    expect(absent.name).toBe(PREVIEW_PRODUCTS[slug].name);
  });

  it('illustrates a listed product only when it has no picture of its own', () => {
    const own = { slug, imageUrl: 'https://img.test/real.webp' } as Product;
    expect(borrowPreviewImage(own)).toBe(own);
    expect(borrowPreviewImage({ ...own, imageUrl: null }).imageUrl).toBe(
      PREVIEW_PRODUCTS[slug].image,
    );
    for (const other of ['something-else', 'constructor']) {
      const bare = { slug: other, imageUrl: null } as Product;
      expect(borrowPreviewImage(bare)).toBe(bare);
    }
  });

  it('does not hide a real failure', async () => {
    await expect(firstValueFrom(readPreviewProduct(slug, failing(500)))).rejects.toMatchObject({
      status: 500,
    });
  });
});
