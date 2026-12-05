import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StorefrontView } from '../../layout/storefront-view';
import { HOME_CONTENT, type ServiceIcon, type ServiceItem } from './home-content';

/** Outline icons drawn on a 24 by 24 grid. */
const ICONS: Readonly<Record<ServiceIcon, string>> = {
  slot: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4 M12 13v3l2 1',
  payment: 'M3 6h18v12H3z M3 10h18 M6 15h5',
  orders: 'M12 3l8 4v10l-8 4-8-4V7z M4 7l8 4 8-4 M12 11v10',
  help: 'M5 13v-1a7 7 0 0114 0v1 M5 13h3v5H5z M16 13h3v5h-3z M17.5 18c0 2-2 2.5-4 2.5',
};

/** The black strip of published service notes. An unpublished note is not rendered at all. */
@Component({
  selector: 'bb-service-strip',
  imports: [NgTemplateOutlet, RouterLink],
  host: { class: 'block' },
  template: `
    @if (items.length > 0) {
      <section class="bg-ink text-white" aria-label="Ordering and help" data-testid="service-strip">
        <ul class="mx-auto flex max-w-6xl flex-col px-4 md:flex-row md:px-6 md:py-4">
          @for (item of items; track item.id) {
            <li
              class="border-white/25 not-first:border-t md:flex-1 md:not-first:border-t-0 md:not-first:border-l"
            >
              @if (item.link?.external) {
                <a
                  [href]="item.link!.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="item hover:underline"
                >
                  <ng-container *ngTemplateOutlet="content; context: { $implicit: item }" />
                </a>
              } @else if (item.link) {
                <a
                  [routerLink]="item.link.href"
                  (click)="follow($event, item.link.href)"
                  class="item hover:underline"
                >
                  <ng-container *ngTemplateOutlet="content; context: { $implicit: item }" />
                </a>
              } @else {
                <div class="item">
                  <ng-container *ngTemplateOutlet="content; context: { $implicit: item }" />
                </div>
              }
            </li>
          }
        </ul>
      </section>
    }

    <ng-template #content let-item>
      <svg
        aria-hidden="true"
        class="shrink-0"
        width="28"
        height="28"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      >
        <path [attr.d]="icon(item)" />
      </svg>
      <span>
        <span class="block text-xs font-medium tracking-[0.12em] uppercase">{{ item.title }}</span>
        <span class="block text-sm font-light">{{ item.text }}</span>
      </span>
    </ng-template>
  `,
  styles: `
    .item {
      display: flex;
      min-height: 4rem;
      align-items: center;
      gap: 0.875rem;
      padding: 0.75rem 0;
    }
    @media (width >= 48rem) {
      .item {
        justify-content: center;
        padding: 0.5rem 1rem;
      }
    }
    :focus-visible {
      outline-color: #fff;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceStrip {
  private readonly view = inject(StorefrontView);

  protected readonly items = inject(HOME_CONTENT).services.filter((item) => item.published);

  protected icon(item: ServiceItem): string {
    return ICONS[item.id];
  }

  protected follow(event: MouseEvent, href: string): void {
    this.view.followToTop(event, href);
  }
}
