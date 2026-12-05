import { InjectionToken } from '@angular/core';
import { SUPPORT_CHANNELS } from '../../layout/storefront-config';

/**
 * Everything on the home page that is business content, kept apart from the components. Nothing is
 * shown unless it is published here, so an unapproved product, picture or claim cannot appear by
 * accident. The collection tiles and their photographs are in `layout/category-media.ts`.
 */
export interface BannerImage {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  /** CSS `object-position` used when the picture is cropped. */
  readonly focus?: string;
}

export interface BannerContent {
  readonly published: boolean;
  readonly heading: string;
  readonly copy: string;
  readonly cta: { readonly label: string; readonly link: string };
  readonly image: BannerImage | null;
}

export type ServiceIcon = 'slot' | 'payment' | 'orders' | 'help';

export interface ServiceItem {
  readonly id: ServiceIcon;
  readonly published: boolean;
  readonly title: string;
  readonly text: string;
  /** In-app path, or a full address when `external`. */
  readonly link?: { readonly href: string; readonly external: boolean };
}

export interface HomeContent {
  /**
   * Slugs of the products in "signature creations", in display order, ten at most. Add only real,
   * approved products. A missing or inactive product is skipped. Empty hides the section.
   */
  readonly signatureSlugs: readonly string[];
  readonly banner: BannerContent;
  readonly services: readonly ServiceItem[];
}

const facebook = SUPPORT_CHANNELS.find((channel) => channel.id === 'facebook')?.href;

export const DEFAULT_HOME_CONTENT: HomeContent = {
  signatureSlugs: [],
  banner: {
    // The wording is approved for local review only, and no photograph is approved.
    published: false,
    heading: 'A story in every creation',
    copy: 'Discover brownies, cakes and bakes from Baked & Browned.',
    cta: { label: 'Explore the menu', link: '/menu' },
    image: null,
  },
  services: [
    {
      id: 'slot',
      // Needs configured delivery zones and slots, which are not confirmed for production.
      published: false,
      title: 'Choose your slot',
      text: 'Delivery options at checkout',
    },
    {
      id: 'payment',
      published: true,
      title: 'Payment options',
      text: 'View available methods at checkout',
    },
    {
      id: 'orders',
      published: true,
      title: 'Order status',
      text: 'View your orders',
      link: { href: '/orders', external: false },
    },
    {
      id: 'help',
      published: !!facebook,
      title: 'Here to help',
      text: 'Find us on Facebook',
      link: facebook ? { href: facebook, external: true } : undefined,
    },
  ],
};

export const HOME_CONTENT = new InjectionToken<HomeContent>('bb.homeContent', {
  providedIn: 'root',
  factory: () => DEFAULT_HOME_CONTENT,
});
