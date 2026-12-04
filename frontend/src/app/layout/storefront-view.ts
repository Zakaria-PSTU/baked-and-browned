import { Location } from '@angular/common';
import {
  Directive,
  Injectable,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { prefersReducedMotion } from './media-query';

/** The id of the catalogue heading, the destination of DISCOVER and the menu links. */
export const CATALOGUE_ID = 'catalogue';

/** A click the application may take over; a modified one keeps its normal browser behaviour. */
export function isPlainClick(event: MouseEvent): boolean {
  return !(event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);
}

/**
 * The hero sits above the default, unfiltered catalogue only: the root path with no category, no
 * search and no later page. The same page rule as the catalogue itself.
 */
export function isHeroUrl(router: Router, url: string): boolean {
  const tree = router.parseUrl(url);
  if (tree.root.hasChildren()) {
    return false;
  }
  const { category, q, page } = tree.queryParams;
  return !category && !q && !(Number.parseInt(page ?? '0', 10) > 0);
}

/**
 * Which storefront view is on screen, and where the page is scrolled when it changes. Until the
 * first navigation has finished the view is read from the address, so the hero is in the first
 * paint of the home page (nothing is pushed down later) and a deep link never requests its media.
 */
@Injectable({ providedIn: 'root' })
export class StorefrontView {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);

  private readonly url = signal(this.router.navigated ? this.router.url : inject(Location).path());
  readonly isHeroView = computed(() => isHeroUrl(this.router, this.url()));

  private fromHistory = false;
  private catalogueOnArrival = false;

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.fromHistory = event.navigationTrigger === 'popstate';
      } else if (event instanceof NavigationEnd) {
        this.arrive(event.urlAfterRedirects);
      }
    });
  }

  /** Menu links: go to the catalogue from anywhere. */
  goToCatalogue(): void {
    if (this.isHeroView()) {
      this.scrollToCatalogue();
      return;
    }
    this.catalogueOnArrival = true;
    void this.router.navigate(['/']);
  }

  /**
   * For the catalogue's own controls that lead back to the unfiltered list: the hero returns above
   * it, so the catalogue is brought back into view.
   */
  keepCatalogueInView(): void {
    if (!this.isHeroView()) {
      this.catalogueOnArrival = true;
    }
  }

  scrollToCatalogue(): void {
    afterNextRender(
      () => {
        const heading = document.getElementById(CATALOGUE_ID);
        heading?.scrollIntoView?.({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'start',
        });
        heading?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  private arrive(url: string): void {
    const wasHeroView = this.isHeroView();
    this.url.set(url);
    if (this.catalogueOnArrival) {
      this.catalogueOnArrival = false;
      this.scrollToCatalogue();
      return;
    }
    // The header stays on screen while the hero page is scrolled, so a link used from there must
    // not leave the next page part-way down. Back and forward are left to the browser.
    if (wasHeroView && !this.isHeroView() && !this.fromHistory) {
      document.documentElement.scrollTop = 0;
    }
  }
}

/** A link to the catalogue. */
@Directive({
  selector: 'a[bbCatalogueLink]',
  host: { '(click)': 'activate($event)' },
})
export class CatalogueLink {
  private readonly view = inject(StorefrontView);

  protected activate(event: MouseEvent): void {
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    this.view.goToCatalogue();
  }
}
