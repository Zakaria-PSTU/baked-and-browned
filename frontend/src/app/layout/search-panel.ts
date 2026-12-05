import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';

/** The same search as the catalogue page: `?q=`, trimmed, at most 100 characters. No suggestions. */
export const SEARCH_MAX_LENGTH = 100;

@Component({
  selector: 'bb-search-panel',
  imports: [ReactiveFormsModule],
  template: `
    <section id="site-search" aria-label="Search the menu" class="border-b border-line bg-white">
      <form
        role="search"
        class="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-4 py-4"
        [formGroup]="form"
        (ngSubmit)="submit()"
      >
        <label
          for="site-search-input"
          class="basis-full text-xs font-medium tracking-[0.14em] text-muted uppercase"
          >Search our creations</label
        >
        <input
          #input
          id="site-search-input"
          type="search"
          formControlName="q"
          autocomplete="off"
          [attr.maxlength]="maxLength"
          (keydown.escape)="close()"
          [attr.aria-describedby]="message() ? 'site-search-message' : null"
          class="bb-field order-1 min-w-0 basis-full md:order-none md:basis-auto md:flex-1"
        />
        <button type="button" class="order-2 min-h-11 px-2 text-sm underline" (click)="clear()">
          Clear
        </button>
        <button type="submit" class="bb-btn bb-btn-solid order-3 min-h-11">Search</button>
        <button
          type="button"
          class="order-4 ml-auto inline-flex min-h-11 min-w-11 items-center justify-center md:ml-0"
          aria-label="Close search"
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
      </form>
      @if (message(); as text) {
        <p
          id="site-search-message"
          role="status"
          class="mx-auto max-w-3xl px-4 pb-3 text-sm text-muted"
        >
          {{ text }}
        </p>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchPanel {
  private readonly router = inject(Router);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');

  readonly closed = output<void>();

  protected readonly maxLength = SEARCH_MAX_LENGTH;
  protected readonly form = new FormGroup({
    q: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(SEARCH_MAX_LENGTH)],
    }),
  });
  protected readonly message = signal<string | null>(null);

  constructor() {
    afterNextRender(() => this.input().nativeElement.focus());
  }

  protected submit(): void {
    const q = this.form.controls.q.value.trim().slice(0, SEARCH_MAX_LENGTH);
    if (!q) {
      this.message.set('Search by product name.');
      return;
    }
    this.message.set(null);
    void this.router.navigate(['/menu'], { queryParams: { q } });
    this.closed.emit();
  }

  protected clear(): void {
    this.form.controls.q.setValue('');
    this.message.set(null);
    this.input().nativeElement.focus();
  }

  protected close(): void {
    this.closed.emit();
  }
}
