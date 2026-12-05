import { ChangeDetectionStrategy, Component, afterNextRender, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { COLLECTIONS_ID, StorefrontView } from '../../layout/storefront-view';
import { CollectionGrid } from './collection-grid';
import { EditorialBanner } from './editorial-banner';
import { ServiceStrip } from './service-strip';
import { SignatureSlider } from './signature-slider';

/** The editorial home page, below the hero that the application shell shows on `/`. */
@Component({
  selector: 'bb-home-page',
  imports: [CollectionGrid, SignatureSlider, EditorialBanner, ServiceStrip],
  host: { class: 'block' },
  template: `
    <bb-collection-grid />
    <bb-signature-slider />
    <bb-editorial-banner />
    <bb-service-strip />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  constructor() {
    const view = inject(StorefrontView);
    const route = inject(ActivatedRoute);
    // A direct `/#collections` address: the browser looked for the section before it existed.
    afterNextRender(() => {
      if (route.snapshot.fragment === COLLECTIONS_ID) {
        view.scrollToCollections();
      }
    });
  }
}
