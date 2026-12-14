import {
  ApplicationRef,
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { requireAdmin, requireSignedIn } from './auth.guards';
import { AuthService } from './auth.service';
import { AuthSession } from './auth-session';

/** What the route on screen needs, read from the guards its routes declare. */
type Requirement = 'none' | 'user' | 'admin';

/**
 * `open`: what the session allows is shown. `sealed`: the page is hidden or has just come back.
 * `checking`: a restored session is being revalidated. `failed`: it could not be confirmed.
 */
type Phase = 'open' | 'sealed' | 'checking' | 'failed';

function requirementOf(router: Router): Requirement {
  let route: ActivatedRouteSnapshot | null = router.routerState.snapshot.root;
  let requirement: Requirement = 'none';
  while (route) {
    const guards: readonly unknown[] = [
      ...(route.routeConfig?.canMatch ?? []),
      ...(route.routeConfig?.canActivate ?? []),
    ];
    if (guards.includes(requireAdmin)) {
      return 'admin';
    }
    if (guards.includes(requireSignedIn)) {
      requirement = 'user';
    }
    route = route.firstChild;
  }
  return requirement;
}

/**
 * The one boundary deciding whether authorization-sensitive presentation is in the DOM. Guards only
 * run when a route is entered; this also covers a page that is already open, or restored from the
 * back/forward cache, when the session behind it ended, changed or lost its role.
 *
 * Content is **removed**, not styled away, so a component that held another owner's data is gone
 * and a late response has nothing to fill. Nothing is stored to make a restore possible.
 *
 * - A protected page is shown only to a session that satisfies its route; losing that leaves it.
 * - `pagehide` removes protected content and identity synchronously, before the page can be cached.
 * - `pageshow` of a cached page shows neither until a refresh **sent since then** confirms the
 *   session and its role; neither what this tab remembers nor an answer to an earlier question is
 *   trusted on its own.
 *
 * This is presentation only: the API authorizes every request.
 */
@Injectable({ providedIn: 'root' })
export class ProtectedContent {
  private readonly auth = inject(AuthService);
  private readonly session = inject(AuthSession);
  private readonly router = inject(Router);
  private readonly app = inject(ApplicationRef);

  private readonly phase = signal<Phase>('open');
  private readonly requirement = signal<Requirement>(requirementOf(this.router));
  private readonly demotedId = signal<string | null>(null);
  /** The revalidation that may still open the page, or null. */
  private check: number | null = null;
  private checks = 0;

  /** True while a signed-in tab may show neither protected content nor who is signed in. */
  readonly concealed = computed(() => this.phase() !== 'open' && this.session.isAuthenticated());

  /** What to say in place of concealed content; null when nothing is concealed. */
  readonly barrier = computed<'checking' | 'failed' | null>(() => {
    if (!this.concealed()) {
      return null;
    }
    return this.phase() === 'failed' ? 'failed' : 'checking';
  });

  /** Whether the routed page may be in the DOM. Public pages always may. */
  readonly showPage = computed(() => {
    const requirement = this.requirement();
    if (requirement === 'none') {
      return true;
    }
    const user = this.session.user();
    return !this.concealed() && !!user && (requirement === 'user' || user.role === 'ADMIN');
  });

  /** Changes when the sign-in behind a protected page is replaced, so the page is built anew. */
  readonly contentKey = linkedSignal<number | null, number>({
    source: () => this.session.generation(),
    computation: (_generation, previous) => {
      if (!previous) {
        return 0;
      }
      // Untracked: only a change of sign-in may rebuild, never a change of route.
      return untracked(this.requirement) === 'none' ? previous.value : previous.value + 1;
    },
  });

  /** An admin page was closed because this user is no longer an administrator. */
  readonly adminAccessRemoved = computed(() => {
    const user = this.session.user();
    return !!user && user.id === this.demotedId() && user.role !== 'ADMIN';
  });

  constructor() {
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((event) => {
        this.requirement.set(requirementOf(this.router));
        if (event.urlAfterRedirects !== '/') {
          this.demotedId.set(null);
        }
      });

    effect(() => this.leaveWhatIsNoLongerAllowed());

    const view = globalThis.window;
    if (!view) {
      return;
    }
    const onPageHide = (): void => this.seal();
    const onPageShow = (event: PageTransitionEvent): void => {
      // An ordinary load has nothing preserved: the app initializer has just restored it.
      if ((!event.persisted && this.phase() === 'open') || this.check !== null) {
        return;
      }
      if (this.phase() === 'open') {
        this.seal();
      }
      this.revalidate();
    };
    view.addEventListener('pagehide', onPageHide);
    view.addEventListener('pageshow', onPageShow);
    inject(DestroyRef).onDestroy(() => {
      view.removeEventListener('pagehide', onPageHide);
      view.removeEventListener('pageshow', onPageShow);
    });
  }

  /** A route component was just created: its route decides, and its owner must still stand. */
  activated(): void {
    const requirement = requirementOf(this.router);
    this.requirement.set(requirement);
    if (requirement !== 'none') {
      this.auth.confirmOwnership();
    }
  }

  retry(): void {
    if (this.check === null) {
      this.revalidate();
    }
  }

  /** Conceals now: the DOM is updated before this returns, not on the next scheduled render. */
  private seal(): void {
    this.check = null;
    this.phase.set('sealed');
    this.app.tick();
  }

  private revalidate(): void {
    // Owner record, logout intention and logout generation, before anything is sent.
    if (!this.auth.confirmOwnership()) {
      this.phase.set('open');
      return;
    }
    this.phase.set('checking');
    const generation = this.session.generation();
    const check = ++this.checks;
    this.check = check;
    /** Applies only while no later hide or check has replaced this one. */
    const settle = (refreshed: boolean): void => {
      if (this.check !== check) {
        return;
      }
      this.check = null;
      // Asked again: another tab may have signed out or in while the answer was on its way.
      const signedIn = this.auth.confirmOwnership();
      this.phase.set(refreshed || !signedIn ? 'open' : 'failed');
    };
    /** False once hidden again, signed out or signed in anew: nothing further is sent. */
    const stillWanted = (): boolean =>
      this.check === check &&
      this.auth.confirmOwnership() &&
      this.session.generation() === generation;
    this.auth
      .refreshAfterCurrent(stillWanted)
      .subscribe({ next: () => settle(true), error: () => settle(false) });
  }

  private leaveWhatIsNoLongerAllowed(): void {
    const requirement = this.requirement();
    const user = this.session.user();
    const phase = this.phase();
    // A navigation under way (a sign-out, say) already chose where to go.
    if (this.router.currentNavigation()) {
      return;
    }
    untracked(() => {
      if (!user) {
        // Nothing left to confirm.
        if (phase === 'failed') {
          this.phase.set('open');
        }
        if (requirement !== 'none') {
          void this.router.navigate(['/login'], { queryParams: { returnUrl: this.router.url } });
        }
      } else if (phase === 'open' && requirement === 'admin' && user.role !== 'ADMIN') {
        this.demotedId.set(user.id);
        void this.router.navigateByUrl('/');
      }
    });
  }
}
