import type { Category } from '../core/api/generated/models';
import { SUPPORT_CHANNELS, orderCategories, visibleSupportChannels } from './storefront-config';

const category = (slug: string, name = slug): Category => ({ id: `id-${slug}`, slug, name });

describe('orderCategories', () => {
  it('puts the approved groups first, in their approved order', () => {
    const ordered = orderCategories([
      category('swiss-roll'),
      category('brownies'),
      category('cookies-and-treats'),
    ]).map((c) => c.slug);
    expect(ordered).toEqual(['brownies', 'cookies-and-treats', 'swiss-roll']);
  });

  it('keeps any other active category, after the approved groups, sorted by name', () => {
    const ordered = orderCategories([
      category('zebra', 'Zebra'),
      category('brownies', 'Brownies'),
      category('apple', 'Apple'),
    ]).map((c) => c.slug);
    expect(ordered).toEqual(['brownies', 'apple', 'zebra']);
  });

  it('does not mutate its input', () => {
    const input = [category('swiss-roll'), category('brownies')];
    orderCategories(input);
    expect(input.map((c) => c.slug)).toEqual(['swiss-roll', 'brownies']);
  });
});

describe('support channels', () => {
  it('shows only channels with a genuine destination', () => {
    const shown = visibleSupportChannels().map((c) => c.id);
    expect(shown).toEqual(['facebook', 'account', 'orders']);
  });

  it('keeps unconfigured channels in the list, so they can be added later', () => {
    const hidden = SUPPORT_CHANNELS.filter((c) => c.href === null).map((c) => c.id);
    expect(hidden).toEqual(['messenger', 'whatsapp', 'email', 'phone', 'faq', 'delivery']);
  });

  it('uses the existing Facebook page', () => {
    expect(SUPPORT_CHANNELS.find((c) => c.id === 'facebook')?.href).toBe(
      'https://www.facebook.com/baked.browned',
    );
  });
});
