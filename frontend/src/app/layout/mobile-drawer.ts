import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { StorefrontCategories } from './storefront-categories';
import { visibleSupportChannels } from './storefront-config';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The mobile navigation drawer: a modal dialog on the left. The page behind it does not scroll.
 * The header creates it when it opens and destroys it when it closes, so focus can be restored to
 * the control that opened it. Motion is not used, so reduced-motion preferences need no override.
 */
@Component({
  selector: 'bb-mobile-drawer',
  imports: [RouterLink],
  template: `
    <div class="fixed inset-0 z-50 bg-black/40" aria-hidden="true" (click)="close()"></div>
    <div
      #panel
      id="mobile-drawer"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-title"
      data-testid="mobile-drawer"
      class="fixed inset-y-0 left-0 z-50 flex w-[min(20rem,88vw)] flex-col bg-white"
      (keydown)="onKeydown($event)"
    >
      <div class="flex h-16 shrink-0 items-center justify-between border-b border-line px-4">
        <p id="drawer-title" class="text-sm font-medium tracking-[0.14em] uppercase">
          Baked &amp; Browned
        </p>
        <button
          #closeButton
          type="button"
          class="inline-flex min-h-11 min-w-11 items-center justify-center"
          aria-label="Close menu"
          (click)="close()"
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div class="flex-1 overflow-y-auto overscroll-contain px-4 py-6">
        <nav aria-labelledby="drawer-shop">
          <h2 id="drawer-shop" class="text-xs font-medium tracking-[0.14em] text-muted uppercase">
            Shop
          </h2>
          <ul class="mt-2 text-base">
            <li>
              <a
                routerLink="/menu"
                (click)="close()"
                class="flex min-h-11 items-center border-b border-line"
                [attr.aria-current]="allActive() ? 'page' : null"
                >All products</a
              >
            </li>
            @if (!categories.categories.error() && categories.categories.hasValue()) {
              @for (c of categories.categories.value(); track c.id) {
                <li>
                  @if (categories.unavailable(c.slug); as why) {
                    <span
                      class="flex min-h-11 items-center justify-between gap-3 border-b border-line"
                      >{{ c.name }}<span class="text-xs text-muted">{{ why.short }}</span></span
                    >
                  } @else {
                    <a
                      [routerLink]="['/menu']"
                      [queryParams]="{ category: c.slug }"
                      (click)="close()"
                      class="flex min-h-11 items-center border-b border-line"
                      [attr.aria-current]="activeCategory() === c.slug ? 'page' : null"
                      >{{ c.name }}</a
                    >
                  }
                </li>
              } @empty {
                <li class="py-3 text-sm text-muted">Our menu is currently unavailable.</li>
              }
            } @else if (categories.categories.error()) {
              <li role="alert" class="py-3 text-sm">
                Categories could not be loaded. Please try again.
                <button type="button" class="min-h-11 underline" (click)="categories.reload()">
                  Try again
                </button>
              </li>
            } @else {
              <li class="py-3 text-sm text-muted" aria-live="polite">Loading categories…</li>
            }
          </ul>
        </nav>

        <nav aria-labelledby="drawer-account" class="mt-8">
          <h2
            id="drawer-account"
            class="text-xs font-medium tracking-[0.14em] text-muted uppercase"
          >
            Account
          </h2>
          <ul class="mt-2 text-base">
            @if (signedIn()) {
              @if (isAdmin()) {
                <li>
                  <a
                    routerLink="/admin"
                    (click)="close()"
                    class="flex min-h-11 items-center border-b border-line"
                    >Dashboard</a
                  >
                </li>
              }
              <li>
                <a
                  routerLink="/account"
                  (click)="close()"
                  class="flex min-h-11 items-center border-b border-line"
                  >My account</a
                >
              </li>
              <li>
                <a
                  routerLink="/orders"
                  (click)="close()"
                  class="flex min-h-11 items-center border-b border-line"
                  >My orders</a
                >
              </li>
              <li>
                <button
                  type="button"
                  class="flex min-h-11 w-full items-center border-b border-line text-left"
                  (click)="logout()"
                >
                  Log out
                </button>
              </li>
            } @else {
              <li>
                <a
                  routerLink="/login"
                  (click)="close()"
                  class="flex min-h-11 items-center border-b border-line"
                  >Log in</a
                >
              </li>
              <li>
                <a
                  routerLink="/register"
                  (click)="close()"
                  class="flex min-h-11 items-center border-b border-line"
                  >Create an account</a
                >
              </li>
            }
          </ul>
        </nav>

        @if (supportChannels.length > 0) {
          <nav aria-labelledby="drawer-support" class="mt-8">
            <h2
              id="drawer-support"
              class="text-xs font-medium tracking-[0.14em] text-muted uppercase"
            >
              Support
            </h2>
            <ul class="mt-2 text-base">
              @for (channel of supportChannels; track channel.id) {
                <li>
                  @if (channel.external) {
                    <a
                      [href]="channel.href"
                      target="_blank"
                      rel="noopener noreferrer"
                      (click)="close()"
                      class="flex min-h-11 items-center border-b border-line"
                      >{{ channel.label }}</a
                    >
                  } @else {
                    <a
                      [routerLink]="channel.href"
                      (click)="close()"
                      class="flex min-h-11 items-center border-b border-line"
                      >{{ channel.label }}</a
                    >
                  }
                </li>
              }
            </ul>
          </nav>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
})
export class MobileDrawer {
  protected readonly categories = inject(StorefrontCategories);
  private readonly document = inject(DOCUMENT);
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly closeButton = viewChild.required<ElementRef<HTMLButtonElement>>('closeButton');

  readonly signedIn = input.required<boolean>();
  readonly isAdmin = input.required<boolean>();
  /** The active category slug, so its row shows the current state. */
  readonly activeCategory = input<string | null>(null);
  /** Whether the whole menu is the current page. */
  readonly allActive = input(false);
  readonly closed = output<void>();
  readonly logoutRequested = output<void>();

  protected readonly supportChannels = visibleSupportChannels();

  constructor() {
    const body = this.document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    inject(DestroyRef).onDestroy(() => {
      body.style.overflow = previousOverflow;
    });
    afterNextRender(() => this.closeButton().nativeElement.focus());
  }

  protected close(): void {
    this.closed.emit();
  }

  protected logout(): void {
    this.logoutRequested.emit();
    this.closed.emit();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    // Keep Tab and Shift+Tab inside the dialog while it is open.
    const items = Array.from(this.panel().nativeElement.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = this.document.activeElement;
    if (event.shiftKey && (active === first || !this.panel().nativeElement.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (active === last || !this.panel().nativeElement.contains(active))
    ) {
      event.preventDefault();
      first.focus();
    }
  }
}
