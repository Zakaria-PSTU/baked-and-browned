import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { CATEGORY_IMAGES } from './category-media';
import { StorefrontCategories } from './storefront-categories';

/**
 * A square link to one category, with its label at the lower left. With no photograph, or one that
 * fails to load, it is a neutral square. The label names the link, so the picture has no text of
 * its own.
 */
@Component({
  selector: 'bb-category-tile',
  imports: [NgTemplateOutlet, RouterLink],
  host: { class: 'block' },
  template: `
    @if (unavailable(); as why) {
      <div
        class="relative flex aspect-square items-end overflow-hidden bg-wash"
        [class.text-white]="image()"
        [title]="why.long"
      >
        <ng-container [ngTemplateOutlet]="picture" />
        <!-- The caption carries its own shading, however many lines it takes. -->
        <span
          class="relative w-full px-3 pt-4 pb-3"
          [class]="large() ? 'md:px-5 md:pb-5' : ''"
          [class.bb-tile-caption]="image()"
        >
          <span
            class="block text-xs font-medium tracking-[0.12em] uppercase"
            [class]="large() ? 'md:text-base' : ''"
            >{{ label() }}</span
          >
          <!-- Phones show the short note; the full one is still read out. -->
          <span class="mt-1 block text-xs md:hidden" aria-hidden="true">{{ why.short }}</span>
          <span class="sr-only mt-1 text-xs md:not-sr-only md:block">{{ why.long }}</span>
        </span>
      </div>
    } @else {
      <a
        routerLink="/menu"
        [queryParams]="{ category: slug() }"
        (click)="activated.emit($event)"
        class="group relative flex aspect-square items-end overflow-hidden bg-wash"
        [class.text-white]="image()"
      >
        <ng-container [ngTemplateOutlet]="picture" />
        <span
          class="relative p-3 text-xs font-medium tracking-[0.12em] uppercase group-hover:underline"
          [class]="large() ? 'md:p-5 md:text-base' : ''"
          >{{ label() }}</span
        >
      </a>
    }

    <ng-template #picture>
      @if (image(); as file) {
        <img
          [src]="file.src"
          [width]="file.width"
          [height]="file.height"
          [style.object-position]="file.focus ?? '50% 50%'"
          alt=""
          loading="lazy"
          class="absolute inset-0 size-full object-cover"
          (error)="broken.set(true)"
        />
        <span class="bb-tile-shade absolute inset-0" aria-hidden="true"></span>
      }
    </ng-template>
  `,
  styles: `
    /*
     * At least 65% black behind every line, which keeps white text above 4.5:1 even over a white
     * photograph; it fades out only in the empty space above the text.
     */
    .bb-tile-caption {
      background: linear-gradient(
        to top,
        rgb(0 0 0 / 0.75) 0,
        rgb(0 0 0 / 0.65) calc(100% - 1rem),
        rgb(0 0 0 / 0) 100%
      );
    }
    /* Shading only behind the label, so the photograph stays clear. */
    .bb-tile-shade {
      background: linear-gradient(
        to top,
        rgb(0 0 0 / 0.78) 0,
        rgb(0 0 0 / 0.6) 22%,
        rgb(0 0 0 / 0) 55%
      );
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CategoryTile {
  private readonly images = inject(CATEGORY_IMAGES);
  private readonly storefront = inject(StorefrontCategories);

  readonly slug = input.required<string>();
  readonly label = input.required<string>();
  readonly large = input(false);
  readonly activated = output<MouseEvent>();

  protected readonly unavailable = computed(() => this.storefront.unavailable(this.slug()));

  /** A new slug gets a fresh chance to load its picture. */
  protected readonly broken = linkedSignal({ source: this.slug, computation: () => false });
  protected readonly image = computed(() => (this.broken() ? undefined : this.images[this.slug()]));
}
