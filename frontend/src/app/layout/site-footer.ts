import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { mediaQuery } from './media-query';
import { StorefrontCategories } from './storefront-categories';
import { SUPPORT_CHANNELS, visibleSupportChannels } from './storefront-config';
import { StorefrontView } from './storefront-view';
import type { Unavailable } from './unavailable';

interface FooterLink {
  readonly label: string;
  /** An in-app path, or a full address when `external`. */
  readonly href: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly external?: boolean;
  /** Set when the entry is listed but cannot be followed. */
  readonly unavailable?: Unavailable | null;
}

interface FooterGroup {
  readonly id: string;
  readonly title: string;
  readonly links: readonly FooterLink[];
}

/**
 * Which configured support channel belongs to which group. A channel without a destination is
 * hidden by `visibleSupportChannels`, and a group with no links is not shown at all, so About and
 * Help appear only once real pages and contacts exist.
 */
const GROUP_CHANNELS = [
  { id: 'about', title: 'About', channels: [] as readonly string[] },
  { id: 'account', title: 'Account', channels: ['account', 'orders'] },
  { id: 'help', title: 'Help', channels: ['faq', 'delivery'] },
  {
    id: 'touch',
    title: 'Stay in touch',
    channels: ['facebook', 'messenger', 'whatsapp', 'email', 'phone'],
  },
] as const;

/** The storefront footer: columns from the tablet width, accordions below it. */
@Component({
  selector: 'bb-site-footer',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <footer class="border-t border-line bg-white" data-testid="site-footer">
      <!-- The bottom space lets the last links scroll clear of the back-to-top button. -->
      <div class="mx-auto max-w-6xl px-4 pt-10 pb-24 md:flex md:gap-12 md:px-6 xl:pb-10">
        <p
          class="pb-6 text-base font-medium tracking-[0.16em] whitespace-nowrap uppercase md:w-56 lg:w-72"
        >
          Baked &amp; Browned
        </p>
        <nav aria-label="Footer" class="md:flex md:flex-1 md:justify-between md:gap-8">
          @for (group of groups(); track group.id) {
            <div class="border-t border-line md:border-t-0">
              <h2 class="text-xs font-medium tracking-[0.14em] uppercase">
                @if (wide()) {
                  <span class="block pb-3">{{ group.title }}</span>
                } @else {
                  <button
                    type="button"
                    class="flex min-h-11 w-full items-center justify-between uppercase"
                    [attr.aria-expanded]="isOpen(group.id)"
                    [attr.aria-controls]="'footer-' + group.id"
                    (click)="toggle(group.id)"
                  >
                    {{ group.title }}
                    <span aria-hidden="true" class="text-lg font-light">{{
                      isOpen(group.id) ? '−' : '+'
                    }}</span>
                  </button>
                }
              </h2>
              <ul
                [id]="'footer-' + group.id"
                class="pb-3 text-sm"
                [class]="group.id === 'shop' ? 'md:grid md:grid-cols-2 md:gap-x-8' : ''"
                [hidden]="!wide() && !isOpen(group.id)"
              >
                @for (link of group.links; track link.label) {
                  <li>
                    @if (link.unavailable; as why) {
                      <span class="flex min-h-11 flex-col justify-center" [title]="why.long"
                        >{{ link.label
                        }}<span class="text-xs text-muted">{{ why.short }}</span></span
                      >
                    } @else if (link.external) {
                      <a
                        [href]="link.href"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="flex min-h-11 items-center hover:underline"
                        >{{ link.label }}</a
                      >
                    } @else {
                      <a
                        [routerLink]="link.href"
                        [queryParams]="link.query"
                        (click)="follow($event, link)"
                        class="flex min-h-11 items-center hover:underline"
                        >{{ link.label }}</a
                      >
                    }
                  </li>
                }
              </ul>
            </div>
          }
        </nav>
      </div>
    </footer>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteFooter {
  private readonly storefront = inject(StorefrontCategories);
  private readonly categories = this.storefront.categories;
  private readonly view = inject(StorefrontView);

  protected readonly wide = mediaQuery('(min-width: 48rem)', true);
  private readonly open = signal<ReadonlySet<string>>(new Set());

  private readonly shop = computed<FooterGroup>(() => {
    // Reading the value of a failed resource throws, so check the error first.
    const list =
      !this.categories.error() && this.categories.hasValue() ? this.categories.value() : [];
    return {
      id: 'shop',
      title: 'Shop',
      links: [
        { label: 'All products', href: '/menu' },
        ...list.map((c) => ({
          label: c.name,
          href: '/menu',
          query: { category: c.slug },
          unavailable: this.storefront.unavailable(c.slug),
        })),
      ],
    };
  });

  protected readonly groups = computed<FooterGroup[]>(() => {
    const channels = visibleSupportChannels(SUPPORT_CHANNELS);
    const configured = GROUP_CHANNELS.map((group) => ({
      id: group.id,
      title: group.title,
      links: channels
        .filter((channel) => (group.channels as readonly string[]).includes(channel.id))
        .map((channel) => ({
          label: channel.label,
          href: channel.href!,
          external: channel.external,
        })),
    }));
    return [this.shop(), ...configured].filter((group) => group.links.length > 0);
  });

  protected isOpen(id: string): boolean {
    return this.open().has(id);
  }

  protected toggle(id: string): void {
    this.open.update((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  protected follow(event: MouseEvent, link: FooterLink): void {
    const query = new URLSearchParams(link.query).toString();
    this.view.followToTop(event, query ? `${link.href}?${query}` : link.href);
  }
}
