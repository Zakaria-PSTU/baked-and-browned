import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HOME_CONTENT } from './home-content';

/**
 * The editorial banner: photograph and words side by side from the tablet width, stacked on a
 * phone. The words are on solid black, so their contrast never depends on the picture. Shown only
 * when its content is published.
 */
@Component({
  selector: 'bb-editorial-banner',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    @if (banner.published) {
      <section
        class="bg-ink text-white md:flex md:items-stretch"
        aria-labelledby="story-title"
        data-testid="editorial-banner"
      >
        @if (banner.image; as image) {
          @if (!broken()) {
            <div class="relative h-60 overflow-hidden md:h-auto md:min-h-[24rem] md:w-1/2">
              <img
                [src]="image.src"
                [width]="image.width"
                [height]="image.height"
                [style.object-position]="image.focus ?? '50% 50%'"
                alt=""
                loading="lazy"
                class="absolute inset-0 size-full object-cover"
                (error)="broken.set(true)"
              />
            </div>
          }
        }
        <div
          class="flex flex-1 flex-col items-start justify-center px-6 py-10 md:min-h-[24rem] md:px-14"
        >
          <h2 id="story-title" class="bb-heading">{{ banner.heading }}</h2>
          <p class="mt-3 max-w-md font-light">{{ banner.copy }}</p>
          <a
            [routerLink]="banner.cta.link"
            class="mt-4 inline-flex min-h-11 items-center bb-link-caps"
            >{{ banner.cta.label }}</a
          >
        </div>
      </section>
    }
  `,
  styles: `
    :focus-visible {
      outline-color: #fff;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EditorialBanner {
  protected readonly banner = inject(HOME_CONTENT).banner;
  protected readonly broken = signal(false);
}
