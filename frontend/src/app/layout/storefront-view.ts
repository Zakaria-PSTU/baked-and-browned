import { Location } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
} from '@angular/router';
import { isCatalogueAddress } from './catalogue-address';
import { prefersReducedMotion } from './media-query';

/** The id of the home page's collection heading, the destination of DISCOVER. */
export const COLLECTIONS_ID = 'collections';

/** A click the application may take over; a modified one keeps its normal browser behaviour. */
export function isPlainClick(event: MouseEvent): boolean {
  return !(event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);
}

/** The hero belongs to the home page only. An old catalogue address on `/` is not the home page. */
export function isHeroUrl(router: Router, url: string): boolean {
  const tree = router.parseUrl(url);
  return !tree.root.hasChildren() && !isCatalogueAddress(tree.queryParams, tree.fragment);
}

/**
 * Which storefront view is on screen, and where the page is scrolled when it changes. Until the
 * first navigation has finished the view is read from the address, so the hero is in the first
 * paint of the home page (nothing is pushed down later) and a deep link never requests its media.
 */
@Injectable({ providedIn: 'root' })
export class StorefrontView {
  private readonly router = inject(Router);

  private readonly url = signal(
    this.router.navigated ? this.router.url : inject(Location).path(true),
  );
  readonly isHeroView = computed(() => isHeroUrl(this.router, this.url()));

  private fromHistory = false;
  private topOnArrival = false;

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.fromHistory = event.navigationTrigger === 'popstate';
      } else if (event instanceof NavigationEnd) {
        this.arrive(event.urlAfterRedirects);
      } else if (
        event instanceof NavigationError ||
        // A redirect or a newer navigation cancels this one, and still arrives somewhere.
        (event instanceof NavigationCancel &&
          event.code !== NavigationCancellationCode.Redirect &&
          event.code !== NavigationCancellationCode.SupersededByNewNavigation)
      ) {
        this.topOnArrival = false;
      }
    });
  }

  /**
   * Moves to the collection section. Returns false when it is not on screen yet, so the caller can
   * leave the link to do its normal work.
   */
  scrollToCollections(): boolean {
    const heading = document.getElementById(COLLECTIONS_ID);
    if (!heading) return false;
    heading.scrollIntoView?.({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
    heading.focus({ preventScroll: true });
    return true;
  }

  scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  /** For links used from the bottom of a page: the page they lead to starts at the top. */
  followToTop(event: MouseEvent, url: string): void {
    if (!isPlainClick(event)) return;
    if (this.router.url === url) {
      this.scrollToTop();
    } else {
      this.topOnArrival = true;
    }
  }

  private arrive(url: string): void {
    const wasHome = this.isHeroView();
    this.url.set(url);
    const requested = this.topOnArrival;
    this.topOnArrival = false;
    // The home page is long and its header stays on screen, so a link into or out of it must not
    // leave the next page part-way down. Back and forward are left to the browser.
    if (!this.fromHistory && (requested || wasHome !== this.isHeroView())) {
      document.documentElement.scrollTop = 0;
    }
  }
}
