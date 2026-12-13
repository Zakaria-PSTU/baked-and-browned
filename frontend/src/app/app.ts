import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AdminAccess } from './core/auth/admin-access';
import { AuthService } from './core/auth/auth.service';
import { AuthSession } from './core/auth/auth-session';
import type { LogoutOutcome } from './core/auth/logout-reconciliation';
import { SessionOwnerStore } from './core/auth/session-owner';
import { CartStore } from './features/cart/cart-store';
import { BackToTop } from './layout/back-to-top';
import { HomeHero } from './layout/home-hero';
import { SiteFooter } from './layout/site-footer';
import { SiteHeader } from './layout/site-header';
import { StorefrontView } from './layout/storefront-view';

/** What the person is told after signing out; each claims only what its outcome shows. */
const LOGOUT_NOTICES: Record<Exclude<LogoutOutcome, 'nothing'>, string> = {
  confirmed: 'Signed out successfully. Your server session has been ended.',
  unconfirmed: 'You are signed out on this device. Server sign-out has not yet been confirmed.',
  unprotected:
    'You are signed out in this tab, but your browser could not save the sign-out request. ' +
    'Server sign-out may still be incomplete.',
};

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
  /** The service's latest explicit logout, until dismissed. Reconciliation never changes it. */
  private readonly logoutOutcome = linkedSignal(() => this.auth.logoutStatus());
  /** Never shown over a signed-in session. */
  private readonly shownOutcome = computed(() => {
    const outcome = this.logoutOutcome();
    return this.user() || outcome === 'nothing' ? null : outcome;
  });
  protected readonly logoutSuccess = computed(() =>
    this.shownOutcome() === 'confirmed' ? LOGOUT_NOTICES.confirmed : null,
  );
  protected readonly logoutWarning = computed(() => {
    const outcome = this.shownOutcome();
    return outcome && outcome !== 'confirmed' ? LOGOUT_NOTICES[outcome] : null;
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

  /**
   * F-2: the admin page on screen was opened before this user's admin access was removed. It stays
   * visible but read-only, under an inline message, until the user leaves it.
   */
  private readonly adminAccess = inject(AdminAccess);
  protected readonly adminAccessRemoved = computed(
    () => this.adminAccess.removed() && this.url().startsWith('/admin'),
  );

  protected dismissLogoutNotice(): void {
    this.logoutOutcome.set(null);
  }

  /**
   * Another tab signed in: "signed out on this device" is no longer true. The unprotected warning
   * speaks of this tab only, so it stays.
   */
  protected onStorage(): void {
    if (this.logoutOutcome() !== 'unprotected' && this.owners.read()) {
      this.logoutOutcome.set(null);
    }
  }

  protected logout(): void {
    // The local session is cleared even if the request fails; go home either way.
    this.auth.logout().subscribe({ complete: () => void this.router.navigateByUrl('/') });
  }
}
