import { ChangeDetectionStrategy, Component } from '@angular/core';
import { CatalogueLink } from './storefront-view';

/**
 * Presentation only: no offer, discount or price. The single CTA links to the working catalogue
 * route. Carlo's Bakery influences the bar's presentation alone.
 */
@Component({
  selector: 'bb-announcement-bar',
  imports: [CatalogueLink],
  template: `
    <section aria-label="Announcement" class="bg-ink text-white">
      <!-- The link keeps a 44px target by padding that its negative margin takes back. -->
      <p
        class="px-4 py-2.5 text-center text-[11px] leading-5 font-medium tracking-[0.1em] uppercase sm:text-xs sm:tracking-[0.14em] md:py-3"
      >
        <span>Discover our signature creations</span>
        <span aria-hidden="true"> · </span>
        <a
          bbCatalogueLink
          href="/"
          class="-my-3 inline-block py-3 underline underline-offset-4 hover:no-underline"
          >Explore the menu</a
        >
      </p>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnnouncementBar {}
