import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthSession } from '../core/auth/auth-session';
import { CartStore } from '../features/cart/cart-store';
import { AnnouncementBar } from './announcement-bar';
import { FEATURED_SLUGS, availableTiles } from './category-media';
import { CategoryTile } from './category-tile';
import { mediaQuery } from './media-query';
import { MobileDrawer } from './mobile-drawer';
import { SearchPanel } from './search-panel';
import { StorefrontCategories } from './storefront-categories';
import { primaryNavLinks, visibleSupportChannels } from './storefront-config';
import { StorefrontView } from './storefront-view';

/** The one disclosure that can be open at a time (the mobile drawer is separate). */
type Panel = 'menu' | 'search' | 'account' | 'help';

/**
 * The storefront header, used on every page outside `/admin`. Two tiers from the tablet width up
 * (utilities and wordmark, then a single-line category row); one compact row below it, with the
 * drawer. The account and help actions are disclosures: a button that shows a short list.
 *
 * On the hero view the header is sticky. From the tablet width it starts transparent over the hero
 * and turns solid once it reaches the top, or while a menu is open. `data-header-mode` says which.
 * Everywhere else, and on phones, it is solid white.
 */
@Component({
  selector: 'bb-site-header',
  imports: [RouterLink, AnnouncementBar, SearchPanel, MobileDrawer, CategoryTile],
  templateUrl: './site-header.html',
  styleUrl: './site-header.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    // No box of its own, so the sticky wrapper can stay for the whole page.
    class: 'contents',
    '(document:click)': 'onDocumentClick($event)',
    '(document:keydown.escape)': 'onEscape()',
  },
})
export class SiteHeader {
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly session = inject(AuthSession);

  protected readonly storefront = inject(StorefrontCategories);
  protected readonly user = this.session.user;
  protected readonly isAdmin = this.session.isAdmin;
  protected readonly cartCount = inject(CartStore).count;
  protected readonly brandName = 'Baked & Browned';
  protected readonly supportChannels = visibleSupportChannels();

  /** Logging out is handled by the application shell, which owns the session flow. */
  readonly logoutRequested = output<void>();

  protected readonly openPanel = signal<Panel | null>(null);
  protected readonly drawerOpen = signal(false);

  private readonly view = inject(StorefrontView);
  protected readonly heroView = this.view.isHeroView;
  private readonly wide = mediaQuery('(min-width: 48rem)', true);
  private readonly scrollMarker = viewChild.required<ElementRef<HTMLElement>>('scrollMarker');
  protected readonly scrolled = signal(false);

  protected readonly transparent = computed(
    () =>
      this.heroView() &&
      this.wide() &&
      !this.scrolled() &&
      this.openPanel() === null &&
      !this.drawerOpen(),
  );

  /** The control that opened the current overlay; focus returns to it when the overlay closes. */
  private restoreTarget: HTMLElement | null = null;

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );

  private readonly onMenu = computed(() => this.url().split(/[?#]/)[0] === '/menu');

  protected readonly activeCategory = computed(() => {
    const value = this.router.parseUrl(this.url()).queryParams['category'];
    return this.onMenu() && typeof value === 'string' ? value : null;
  });

  /** The whole menu, unfiltered by category: what the Menu link leads to. */
  protected readonly allActive = computed(() => this.onMenu() && !this.activeCategory());

  private readonly categoryList = computed(() => {
    const resource = this.storefront.categories;
    // Reading the value of a failed resource throws, so check the error first.
    return !resource.error() && resource.hasValue() ? resource.value() : [];
  });

  protected readonly primaryLinks = computed(() => primaryNavLinks(this.categoryList()));
  protected readonly featured = computed(() => availableTiles(this.categoryList(), FEATURED_SLUGS));

  /** A selected category that has no primary link is shown on the Collections button instead. */
  protected readonly activeInCollections = computed(() => {
    const active = this.activeCategory();
    return active !== null && !this.primaryLinks().some((link) => link.slug === active);
  });

  protected readonly cartLabel = computed(() => {
    const count = this.cartCount();
    return count > 0 ? `Cart, ${count} ${count === 1 ? 'item' : 'items'}` : 'Cart';
  });

  constructor() {
    // Any navigation (including a link inside an overlay) dismisses every overlay.
    this.router.events
      .pipe(
        filter((e) => e instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.closeAll());

    // Watching a marker avoids running change detection on every scroll.
    let observer: IntersectionObserver | undefined;
    afterNextRender(() => {
      if (!('IntersectionObserver' in window)) return;
      observer = new IntersectionObserver((entries) =>
        this.scrolled.set(!(entries.at(-1)?.isIntersecting ?? true)),
      );
      observer.observe(this.scrollMarker().nativeElement);
    });
    inject(DestroyRef).onDestroy(() => observer?.disconnect());
  }

  /** On the hero view the wordmark's link goes nowhere new, so it returns to the top instead. */
  protected onWordmark(): void {
    if (this.heroView()) {
      this.view.scrollToTop();
    }
  }

  protected toggle(panel: Panel, event: Event): void {
    if (this.openPanel() === panel) {
      this.close(true);
      return;
    }
    this.restoreTarget = event.currentTarget as HTMLElement;
    this.openPanel.set(panel);
  }

  protected close(restore: boolean): void {
    this.openPanel.set(null);
    if (restore) {
      this.restoreFocus();
    }
  }

  protected openDrawer(event: Event): void {
    this.restoreTarget = event.currentTarget as HTMLElement;
    this.openPanel.set(null);
    this.drawerOpen.set(true);
  }

  protected closeDrawer(): void {
    this.drawerOpen.set(false);
    this.restoreFocus();
  }

  protected logout(): void {
    this.openPanel.set(null);
    this.logoutRequested.emit();
  }

  protected onDocumentClick(event: Event): void {
    const panel = this.openPanel();
    const target = event.target as Node;
    // Search closes from its own controls; the menus close on a click outside them.
    if (panel === 'menu' && !this.host.nativeElement.contains(target)) {
      this.close(false);
    }
    if (panel === 'account' || panel === 'help') {
      const area = this.host.nativeElement.querySelector(`[data-overlay="${panel}"]`);
      if (area && !area.contains(target)) {
        this.close(false);
      }
    }
  }

  protected onEscape(): void {
    // The open drawer handles Escape itself.
    if (this.drawerOpen() || this.openPanel() === null) {
      return;
    }
    this.close(true);
  }

  private closeAll(): void {
    this.openPanel.set(null);
    this.drawerOpen.set(false);
    this.restoreTarget = null;
  }

  private restoreFocus(): void {
    const target = this.restoreTarget;
    this.restoreTarget = null;
    target?.focus();
  }
}
