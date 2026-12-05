import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UNAVAILABLE } from '../../layout/unavailable';
import { BdtPipe } from '../../shared/bdt.pipe';
import { CatalogApi, PAGE_SIZE } from './catalog-api';

/**
 * Product listing. Filter state lives in the URL (`?category=&q=&page=`), bound to inputs by the
 * router, so it survives reloads and back/forward and can be shared.
 */
@Component({
  selector: 'bb-catalog-page',
  imports: [RouterLink, ReactiveFormsModule, BdtPipe],
  templateUrl: './catalog-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CatalogPage {
  private readonly api = inject(CatalogApi);
  private readonly router = inject(Router);
  protected readonly unavailable = inject(UNAVAILABLE);

  readonly category = input<string | undefined>();
  readonly q = input<string | undefined>();
  readonly page = input<string | undefined>();

  protected readonly pageIndex = computed(() => {
    const parsed = Number.parseInt(this.page() ?? '0', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  });

  protected readonly searchForm = new FormGroup({
    q: new FormControl('', { nonNullable: true }),
  });

  protected readonly categories = rxResource({ stream: () => this.api.categories() });

  protected readonly products = rxResource({
    params: () => ({ category: this.category(), q: this.q(), page: this.pageIndex() }),
    stream: ({ params }) => this.api.products(params),
  });

  /** Whether an empty result can be widened: a category, a search or a later page is applied. */
  protected readonly filtered = computed(
    () => !!this.category() || !!this.q() || this.pageIndex() > 0,
  );

  /** Picture addresses that did not load; the neutral square is shown instead. */
  protected readonly brokenImages = signal<ReadonlySet<string>>(new Set());
  /** The first row on the widest layout loads at once; the rest wait until scrolled to. */
  protected readonly eagerImages = 4;
  protected readonly placeholders = [0, 1, 2, 3];

  private readonly categoryRow = viewChild<ElementRef<HTMLElement>>('categoryRow');

  protected readonly totalPages = computed(() => {
    const value = this.products.value();
    return value ? Math.max(1, Math.ceil(value.totalElements / PAGE_SIZE)) : 1;
  });

  constructor() {
    // Keep the selected category in view when the row is wider than the screen. Only the row
    // scrolls, never the page.
    afterRenderEffect(() => {
      this.category();
      this.categories.hasValue();
      const row = this.categoryRow()?.nativeElement;
      const active = row?.querySelector<HTMLElement>('[aria-current="page"]');
      if (row && active) {
        row.scrollLeft = active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2;
      }
    });
    // Keep the search box in step with the URL (for example after back/forward).
    effect(() => this.searchForm.controls.q.setValue(this.q() ?? '', { emitEvent: false }));
  }

  /** A browser leaves a partly visible link where it is when it takes focus; show all of it. */
  protected reveal(event: FocusEvent): void {
    const row = this.categoryRow()?.nativeElement;
    const item = event.target as HTMLElement;
    if (!row) return;
    // Room for the focus outline on both sides.
    const start = item.offsetLeft - 4;
    const end = item.offsetLeft + item.offsetWidth + 4;
    if (start < row.scrollLeft) {
      row.scrollLeft = start;
    } else if (end > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = end - row.clientWidth;
    }
  }

  protected retry(): void {
    this.products.reload();
    if (this.categories.error()) {
      this.categories.reload();
    }
  }

  protected markBroken(url: string): void {
    this.brokenImages.update((current) => new Set(current).add(url));
  }

  protected submitSearch(): void {
    const q = this.searchForm.controls.q.value.trim().slice(0, 100);
    void this.navigate({ category: this.category(), q: q || undefined, page: undefined });
  }

  protected goToPage(page: number): void {
    void this.navigate({
      category: this.category(),
      q: this.q(),
      page: page > 0 ? String(page) : undefined,
    });
  }

  private navigate(queryParams: Record<string, string | undefined>): Promise<boolean> {
    return this.router.navigate(['/menu'], { queryParams });
  }
}
