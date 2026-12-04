import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthSession } from '../core/auth/auth-session';
import { CartStore } from '../features/cart/cart-store';
import { AnnouncementBar } from './announcement-bar';
import { MobileDrawer } from './mobile-drawer';
import { SearchPanel } from './search-panel';
import { StorefrontCategories } from './storefront-categories';
import { primaryNavLinks, visibleSupportChannels } from './storefront-config';

/** The one disclosure that can be open at a time (the mobile drawer is separate). */
type Panel = 'menu' | 'search' | 'account' | 'help';

/**
 * The storefront header, used on every page outside `/admin`. Two tiers from the tablet width up
 * (utilities and wordmark, then a single-line category row); one compact row below it, with the
 * drawer. The account and help actions are disclosures: a button that shows a short list.
 *
 * The header is solid white in F2. `data-header-mode` marks the presentation boundary that F3 will
 * use for the transparent hero header and the scrolled state.
 */
@Component({
  selector: 'bb-site-header',
  imports: [RouterLink, AnnouncementBar, SearchPanel, MobileDrawer],
  templateUrl: './site-header.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative block',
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

  /** The control that opened the current overlay; focus returns to it when the overlay closes. */
  private restoreTarget: HTMLElement | null = null;

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );

  protected readonly activeCategory = computed(() => {
    const value = this.router.parseUrl(this.url()).queryParams['category'];
    return typeof value === 'string' ? value : null;
  });

  protected readonly onHome = computed(() => this.url().split('?')[0] === '/');
  protected readonly allActive = computed(() => this.onHome() && !this.activeCategory());

  private readonly categoryList = computed(() => {
    const resource = this.storefront.categories;
    // Reading the value of a failed resource throws, so check the error first.
    return !resource.error() && resource.hasValue() ? resource.value() : [];
  });

  protected readonly primaryLinks = computed(() => primaryNavLinks(this.categoryList()));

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
