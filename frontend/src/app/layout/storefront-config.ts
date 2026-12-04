import type { Category } from '../core/api/generated/models';

/**
 * The nine original menu groups, in approved order. These are merchandising intentions, not
 * database records. A group appears only when the API returns an active category with this slug;
 * nothing here creates or assumes a category.
 */
export const APPROVED_CATEGORY_SLUGS: readonly string[] = [
  'brownies',
  'signature-cakes',
  'bomboloni',
  'cheesecakes',
  'brioche-and-buns',
  'artisan-breads',
  'cookies-and-treats',
  'pound-cake',
  'swiss-roll',
];

/**
 * Approved groups first, in their approved order; any other active category follows, by name.
 * The API already returns active categories only.
 */
export function orderCategories(categories: readonly Category[]): Category[] {
  const rank = (slug: string) => {
    const index = APPROVED_CATEGORY_SLUGS.indexOf(slug);
    return index === -1 ? APPROVED_CATEGORY_SLUGS.length : index;
  };
  return [...categories].sort(
    (a, b) => rank(a.slug) - rank(b.slug) || a.name.localeCompare(b.name),
  );
}

/**
 * The desktop primary navigation, with short labels for the approved groups. A link appears only
 * when the API returns that category, so there are no broken links. Every other category stays
 * reachable from the Collections menu, the drawer and the complete menu.
 */
export const PRIMARY_NAV: readonly { readonly label: string; readonly slug: string }[] = [
  { label: 'Brownies', slug: 'brownies' },
  { label: 'Cakes', slug: 'signature-cakes' },
  { label: 'Bomboloni', slug: 'bomboloni' },
  { label: 'Cookies', slug: 'cookies-and-treats' },
];

export function primaryNavLinks(categories: readonly Category[]) {
  return PRIMARY_NAV.filter((item) => categories.some((c) => c.slug === item.slug));
}

/**
 * One customer support channel. A channel with no `href` is hidden: it stays in this list so it
 * can be configured later, but nothing is shown until a genuine destination is supplied.
 */
export interface SupportChannel {
  readonly id: string;
  readonly label: string;
  /** Full destination. `mailto:` for email and `tel:` for phone, once configured. */
  readonly href: string | null;
  /** External destinations open in a new tab; internal routes use the router. */
  readonly external: boolean;
}

export const SUPPORT_CHANNELS: readonly SupportChannel[] = [
  // The existing Facebook page (owner-supplied).
  {
    id: 'facebook',
    label: 'Facebook',
    href: 'https://www.facebook.com/baked.browned',
    external: true,
  },
  // Messenger needs a verified business destination. Not supplied yet.
  { id: 'messenger', label: 'Messenger', href: null, external: true },
  // Not supplied yet.
  { id: 'whatsapp', label: 'WhatsApp', href: null, external: true },
  { id: 'email', label: 'Email', href: null, external: true },
  { id: 'phone', label: 'Phone', href: null, external: true },
  // Existing routes. The guards send signed-out visitors to log in.
  { id: 'account', label: 'My Account', href: '/account', external: false },
  { id: 'orders', label: 'My Orders', href: '/orders', external: false },
  // No route and no owner-approved copy yet.
  { id: 'faq', label: 'FAQ', href: null, external: false },
  { id: 'delivery', label: 'Delivery Information', href: null, external: false },
];

export function visibleSupportChannels(
  channels: readonly SupportChannel[] = SUPPORT_CHANNELS,
): SupportChannel[] {
  return channels.filter((channel) => channel.href !== null);
}
