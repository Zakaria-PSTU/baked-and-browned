import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'bb-not-found-page',
  imports: [RouterLink],
  template: `
    <section class="py-12 text-center">
      <h1 class="bb-heading">Page not found</h1>
      <p class="mt-3 text-muted">
        <a routerLink="/" class="bb-link font-medium">Back to the home page</a>
      </p>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotFoundPage {}
