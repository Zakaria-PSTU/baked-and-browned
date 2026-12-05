import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'bb-not-found-page',
  imports: [RouterLink],
  template: `
    <section class="py-12 text-center">
      <h1 class="bb-heading">Page not found</h1>
      <a routerLink="/" class="mt-6 bb-btn bb-btn-outline">Back to the home page</a>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotFoundPage {}
