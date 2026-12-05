import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HOME_TILES, availableTiles } from '../../layout/category-media';
import { CategoryTile } from '../../layout/category-tile';
import { StorefrontCategories } from '../../layout/storefront-categories';
import { COLLECTIONS_ID } from '../../layout/storefront-view';

/**
 * Three large square tiles over four smaller ones from the tablet width, two columns below it. A
 * category the API does not return has no tile.
 */
@Component({
  selector: 'bb-collection-grid',
  imports: [RouterLink, CategoryTile],
  host: { class: 'block' },
  template: `
    <section
      class="mx-auto max-w-6xl px-4 py-10 md:px-6 md:py-14"
      [attr.aria-labelledby]="headingId"
    >
      <!-- The scroll margin leaves room for the sticky header. -->
      <h2
        [id]="headingId"
        tabindex="-1"
        class="mb-6 scroll-mt-[4.75rem] text-center bb-heading md:mb-8 md:scroll-mt-28"
      >
        Discover the world of Baked &amp; Browned
      </h2>

      @if (categories.error()) {
        <div class="text-center">
          <p class="bb-alert bb-alert-error text-left" role="alert">
            We could not load our collections. Please try again.
          </p>
          <button type="button" class="mt-4 bb-btn bb-btn-outline" (click)="reload()">
            Try again
          </button>
          <p class="mt-4">
            <a routerLink="/menu" class="inline-block py-3 bb-link-caps">View the full menu</a>
          </p>
        </div>
      } @else if (!categories.hasValue()) {
        <p class="sr-only" aria-live="polite">Loading collections…</p>
        <ul class="grid grid-cols-2 gap-3 md:grid-cols-12 md:gap-4" aria-hidden="true">
          @for (tile of placeholders; track tile.slug) {
            <li
              class="aspect-square bg-wash"
              [class]="$index < 3 ? 'md:col-span-4' : 'md:col-span-3'"
            ></li>
          }
        </ul>
      } @else if (tiles().length === 0) {
        <p class="text-center text-muted">Our collections are currently unavailable.</p>
        <p class="mt-2 text-center">
          <a routerLink="/menu" class="inline-block py-3 bb-link-caps">View the full menu</a>
        </p>
      } @else {
        <ul class="grid grid-cols-2 gap-3 md:grid-cols-12 md:gap-4" data-testid="collection-grid">
          @for (tile of tiles(); track tile.slug) {
            <li [class]="$index < 3 ? 'md:col-span-4' : 'md:col-span-3'">
              <bb-category-tile [slug]="tile.slug" [label]="tile.label" [large]="$index < 3" />
            </li>
          }
          <!-- Fills the eighth place of the two-column grid; only when all seven are there. -->
          @if (complete()) {
            <li class="md:hidden">
              <a
                routerLink="/menu"
                class="flex aspect-square items-end border border-ink p-3 text-xs font-medium tracking-[0.12em] uppercase hover:underline"
                >Full menu</a
              >
            </li>
          }
        </ul>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CollectionGrid {
  private readonly storefront = inject(StorefrontCategories);

  protected readonly categories = this.storefront.categories;
  protected readonly headingId = COLLECTIONS_ID;
  protected readonly placeholders = HOME_TILES;

  protected readonly tiles = computed(() =>
    !this.categories.error() && this.categories.hasValue()
      ? availableTiles(this.categories.value())
      : [],
  );
  protected readonly complete = computed(() => this.tiles().length === HOME_TILES.length);

  protected reload(): void {
    this.storefront.reload();
  }
}
