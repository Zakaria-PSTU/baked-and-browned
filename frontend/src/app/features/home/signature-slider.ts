import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type { Product } from '../../core/api/generated/models';
import { mediaQuery, prefersReducedMotion } from '../../layout/media-query';
import { UNAVAILABLE } from '../../layout/unavailable';
import { CatalogApi } from '../catalog/catalog-api';
import { HOME_CONTENT } from './home-content';
import { SIGNATURE_READER, readSignature, signatureSlugs } from './signature-products';

/**
 * "Signature creations": a curated row of real products that scrolls by itself (native scroll
 * snapping), five across on a desktop, three on a tablet and two on a phone. No autoplay. ORDER
 * opens the product's own page, where it is customised and added to the cart.
 */
@Component({
  selector: 'bb-signature-slider',
  imports: [RouterLink],
  templateUrl: './signature-slider.html',
  styleUrl: './signature-slider.css',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SignatureSlider {
  private readonly api = inject(CatalogApi);
  private readonly read = inject(SIGNATURE_READER);
  protected readonly unavailable = inject(UNAVAILABLE);
  private readonly destroyRef = inject(DestroyRef);
  private readonly slugs = signatureSlugs(inject(HOME_CONTENT).signatureSlugs);
  private readonly track = viewChild<ElementRef<HTMLElement>>('track');

  private readonly found = signal<ReadonlyMap<string, Product>>(new Map());
  protected readonly failed = signal<readonly string[]>([]);
  protected readonly loading = signal(this.slugs.length > 0);
  /** Images that did not load show the neutral square instead. */
  protected readonly brokenImages = signal<ReadonlySet<string>>(new Set());

  protected readonly products = computed(() => {
    const found = this.found();
    const seen = new Set<string>();
    return this.slugs.flatMap((slug) => {
      const product = found.get(slug);
      if (!product || seen.has(product.id)) return [];
      seen.add(product.id);
      return [product];
    });
  });
  protected readonly visible = computed(
    () => this.loading() || this.products().length > 0 || this.failed().length > 0,
  );
  protected readonly placeholders = Array.from({ length: Math.min(this.slugs.length, 5) });

  private readonly desktop = mediaQuery('(min-width: 64rem)', true, () => this.rewind());
  private readonly tablet = mediaQuery('(min-width: 48rem)', true, () => this.rewind());
  private readonly perView = computed(() => (this.desktop() ? 5 : this.tablet() ? 3 : 2));

  protected readonly pages = computed(() =>
    Array.from(
      { length: Math.max(1, Math.ceil(this.products().length / this.perView())) },
      (_, index) => index,
    ),
  );
  protected readonly page = linkedSignal({ source: this.pages, computation: () => 0 });
  protected readonly paged = computed(() => this.products().length > this.perView());

  constructor() {
    if (this.slugs.length > 0) {
      this.load(this.slugs);
    }
  }

  /** Only what failed is asked for again. */
  protected retry(): void {
    this.load(this.failed());
  }

  protected goTo(index: number): void {
    const target = Math.min(Math.max(index, 0), this.pages().length - 1);
    this.page.set(target);
    const track = this.track()?.nativeElement;
    track?.scrollTo?.({
      left: target * this.step(track),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }

  /** Keeps the dots in step with swiping and keyboard scrolling. */
  protected onScroll(track: HTMLElement): void {
    const end = track.scrollWidth - track.clientWidth;
    const last = this.pages().length - 1;
    const page =
      end > 0 && track.scrollLeft >= end - 2
        ? last
        : Math.round(track.scrollLeft / (this.step(track) || 1));
    this.page.set(Math.min(Math.max(page, 0), last));
  }

  protected markBroken(id: string): void {
    this.brokenImages.update((current) => new Set(current).add(id));
  }

  private step(track: HTMLElement): number {
    return track.clientWidth + (Number.parseFloat(getComputedStyle(track).columnGap) || 0);
  }

  private rewind(): void {
    const track = this.track()?.nativeElement;
    if (track) {
      track.scrollLeft = 0;
    }
  }

  private load(slugs: readonly string[]): void {
    this.loading.set(true);
    this.failed.set([]);
    readSignature(slugs, (slug) => this.read(slug, (s) => this.api.product(s)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        this.found.update((current) => new Map([...current, ...result.found]));
        this.failed.set(result.failed);
        this.loading.set(false);
      });
  }
}
