import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from './core/auth/auth.service';
import { AuthSession } from './core/auth/auth-session';
import { LOGOUT_MESSAGES } from './core/auth/logout-reconciliation';
import { ProtectedContent } from './core/auth/protected-content';
import { safeReturnUrl } from './core/auth/safe-return-url';
import { SessionOwnerStore } from './core/auth/session-owner';
import { CartStore } from './features/cart/cart-store';
import { BackToTop } from './layout/back-to-top';
import { HomeHero } from './layout/home-hero';
import { SiteFooter } from './layout/site-footer';
import { SiteHeader } from './layout/site-header';
import { StorefrontView } from './layout/storefront-view';
import { ExternalNavigation } from './shared/external-navigation';

function hasFooter(router: Router): boolean {
  let route = router.routerState.snapshot.root;
  while (route.firstChild) {
    route = route.firstChild;
  }
  return route.data['footer'] === true;
}

@Component({
  selector: 'bb-root',
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    SiteHeader,
    HomeHero,
    SiteFooter,
    BackToTop,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:storage)': 'onStorage()' },
})
export class App {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly brandName = 'Baked & Browned';
  private readonly session = inject(AuthSession);

  protected readonly user = this.session.user;
  protected readonly isAdmin = this.session.isAdmin;
  protected readonly cartCount = inject(CartStore).count;

  private readonly owners = inject(SessionOwnerStore);
  /** What the service can say about signing out, until dismissed. */
  private readonly logoutOutcome = linkedSignal(() => this.auth.logoutStatus());
  /** Never shown over a signed-in session. */
  private readonly shownOutcome = computed(() => {
    const outcome = this.logoutOutcome();
    return this.user() || outcome === 'nothing' ? null : outcome;
  });
  /** Announced politely: confirmed, or still waiting for the server. */
  protected readonly logoutSuccess = computed(() => {
    const outcome = this.shownOutcome();
    return outcome === 'confirmed' || outcome === 'pending' ? LOGOUT_MESSAGES[outcome] : null;
  });
  protected readonly logoutWarning = computed(() => {
    const outcome = this.shownOutcome();
    return outcome && outcome !== 'confirmed' && outcome !== 'pending'
      ? LOGOUT_MESSAGES[outcome]
      : null;
  });

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );

  /** Display only: admin screens keep their own look, so storefront styling is left off them. */
  protected readonly isAdminRoute = computed(() => this.url().startsWith('/admin'));

  private readonly storefrontView = inject(StorefrontView);
  protected readonly showHero = computed(
    () => !this.isAdminRoute() && this.storefrontView.isHeroView(),
  );

  /** Which pages carry the footer is set on their routes. */
  private readonly footerRoute = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => hasFooter(this.router)),
    ),
    { initialValue: hasFooter(this.router) },
  );
  protected readonly showFooter = computed(() => !this.isAdminRoute() && this.footerRoute());

  /** Whether the routed page and the signed-in identity may be in the DOM at all. */
  protected readonly privacy = inject(ProtectedContent);

  /** The address of a page that could not be opened (usually its code did not download). */
  protected readonly failedAddress = signal<string | null>(null);
  private readonly fullNavigation = inject(ExternalNavigation);

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationError) {
        this.failedAddress.set(event.url);
      } else if (event instanceof NavigationStart || event instanceof NavigationEnd) {
        this.failedAddress.set(null);
      }
    });
  }

  /**
   * Loads the address afresh: a browser does not fetch a failed module again in the same document.
   * Only on request, so it cannot loop, and nothing typed or sent before is sent again.
   */
  protected reloadFailedPage(): void {
    const path = safeReturnUrl(this.failedAddress());
    this.fullNavigation.go(new URL(path, document.baseURI).href);
  }

  protected dismissLogoutNotice(): void {
    this.auth.acknowledgeEarlierLogouts();
    this.logoutOutcome.set(null);
  }

  /**
   * Another tab signed in: a notice about signing out is out of date. The unprotected warning
   * speaks of this tab only, so it stays.
   */
  protected onStorage(): void {
    if (this.logoutOutcome() !== 'unprotected' && this.owners.read()) {
      this.logoutOutcome.set(null);
    }
  }

  protected logout(): void {
    // Subscribing ends the local session at once; the server's answer is not waited for.
    this.auth.logout().subscribe();
    void this.router.navigateByUrl('/');
  }
}
