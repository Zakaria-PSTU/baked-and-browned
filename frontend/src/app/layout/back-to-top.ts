import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { StorefrontView } from './storefront-view';

/**
 * One control for the whole storefront, shown once the page is scrolled past about 300px. A marker
 * that tall is watched, so there is no scroll listener. It stays beneath menus and the drawer.
 */
@Component({
  selector: 'bb-back-to-top',
  host: { class: 'contents' },
  template: `
    <div
      #marker
      class="pointer-events-none absolute top-0 left-0 h-[300px] w-px"
      aria-hidden="true"
    ></div>
    @if (visible()) {
      <button
        type="button"
        aria-label="Back to top"
        data-testid="back-to-top"
        class="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 inline-flex size-11 items-center justify-center rounded-md border border-ink bg-white text-ink"
        (click)="toTop()"
      >
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 18 18"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path d="M3.5 11.5L9 6l5.5 5.5" />
        </svg>
      </button>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BackToTop {
  private readonly view = inject(StorefrontView);
  private readonly marker = viewChild.required<ElementRef<HTMLElement>>('marker');

  protected readonly visible = signal(false);

  constructor() {
    let observer: IntersectionObserver | undefined;
    afterNextRender(() => {
      if (!('IntersectionObserver' in window)) return;
      observer = new IntersectionObserver((entries) =>
        this.visible.set(!(entries.at(-1)?.isIntersecting ?? true)),
      );
      observer.observe(this.marker().nativeElement);
    });
    inject(DestroyRef).onDestroy(() => observer?.disconnect());
  }

  protected toTop(): void {
    // The button goes away at the top; focus moves to the start of the page instead of being lost.
    document.querySelector<HTMLElement>('[data-wordmark]')?.focus({ preventScroll: true });
    this.view.scrollToTop();
  }
}
