import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * Presentation only: no offer, discount or price. The single CTA links to the working catalogue
 * route. Carlo's Bakery influences the bar's presentation alone.
 */
@Component({
  selector: 'bb-announcement-bar',
  imports: [RouterLink],
  template: `
    <section aria-label="Announcement" class="bg-ink text-white">
      <p class="px-4 py-2 text-center text-xs font-medium tracking-[0.14em] uppercase">
        <span>Discover our signature creations</span>
        <span aria-hidden="true"> · </span>
        <a
          routerLink="/"
          class="inline-flex min-h-11 items-center underline underline-offset-4 hover:no-underline"
          >Explore the menu</a
        >
      </p>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnnouncementBar {}
