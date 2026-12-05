import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Injectable,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { StorefrontView } from './storefront-view';

/** Where the floating button sits: this far from the bottom and right edges, and this big. */
const INSET = 16;
const SIZE = 44;

@Injectable({ providedIn: 'root' })
class ControlsInTheWay {
  readonly all = signal<ReadonlySet<Element>>(new Set());

  set(control: Element, inTheWay: boolean): void {
    this.all.update((all) => {
      const next = new Set(all);
      if (inTheWay) next.add(control);
      else next.delete(control);
      return next;
    });
  }
}

/**
 * Marks a control the floating button must not cover. Only the button's own square of the viewport
 * is watched, so the control is reported exactly while the button would overlap it, at any width,
 * whether or not the button is there at the moment.
 */
@Directive({ selector: '[bbKeepClear]' })
export class KeepClear {
  constructor() {
    const control = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const inTheWay = inject(ControlsInTheWay);
    let observer: IntersectionObserver | undefined;
    const watch = () => {
      observer?.disconnect();
      const { clientWidth, clientHeight } = document.documentElement;
      // The viewport shrunk to the button's square: top, right, bottom, left.
      const square = [clientHeight - INSET - SIZE, INSET, INSET, clientWidth - INSET - SIZE];
      observer = new IntersectionObserver(
        (entries) => inTheWay.set(control, entries.at(-1)?.isIntersecting ?? false),
        { rootMargin: square.map((edge) => `${-Math.max(0, edge)}px`).join(' ') },
      );
      observer.observe(control);
    };
    afterNextRender(() => {
      if (!('IntersectionObserver' in window)) return;
      watch();
      window.addEventListener('resize', watch);
    });
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('resize', watch);
      observer?.disconnect();
      inTheWay.set(control, false);
    });
  }
}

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
    <!-- Kept while it has keyboard focus, which would otherwise be lost with it. -->
    @if (visible() && (focused() || controls.all().size === 0)) {
      <button
        type="button"
        aria-label="Back to top"
        data-testid="back-to-top"
        class="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 inline-flex size-11 items-center justify-center rounded-md border border-ink bg-white text-ink"
        (click)="toTop()"
        (focus)="focused.set(true)"
        (blur)="focused.set(false)"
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
  protected readonly controls = inject(ControlsInTheWay);
  protected readonly focused = signal(false);

  constructor() {
    let observer: IntersectionObserver | undefined;
    afterNextRender(() => {
      if (!('IntersectionObserver' in window)) return;
      observer = new IntersectionObserver((entries) => {
        this.visible.set(!(entries.at(-1)?.isIntersecting ?? true));
        // Removing a focused button fires no dependable blur.
        if (!this.visible()) this.focused.set(false);
      });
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
