import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type { CartLine, CustomizationGroup } from '../../core/api/generated/models';
import { KeepClear } from '../../layout/back-to-top';
import { BdtPipe } from '../../shared/bdt.pipe';
import { CartStore, MAX_QUANTITY } from '../cart/cart-store';
import { CatalogApi } from './catalog-api';
import {
  EMPTY_SELECTION,
  type Selection,
  atLimit,
  blockedBy,
  choose,
  describe,
  problems,
  setText,
  textLength,
  toCartLine,
} from './customization-selection';

/**
 * Product detail where the customer chooses the customizations it offers (a cake's size, flavor,
 * frosting, toppings and message) and adds them to the cart. Prices and
 * the final validation always come from the server, at checkout.
 */
@Component({
  selector: 'bb-product-page',
  imports: [RouterLink, BdtPipe, KeepClear],
  templateUrl: './product-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProductPage {
  private readonly api = inject(CatalogApi);

  /** Route parameter `:slug`. */
  readonly slug = input.required<string>();

  protected readonly product = rxResource({
    params: () => this.slug(),
    stream: ({ params }) => this.api.product(params),
  });

  private readonly cart = inject(CartStore);

  protected readonly selection = signal<Selection>(EMPTY_SELECTION);

  /** Who the typed messages belong to (V28); null while nothing is typed. */
  private textOwner: string | null = null;
  protected readonly textDropped = signal(false);

  protected readonly quantity = signal(1);

  protected readonly maxQuantity = MAX_QUANTITY;

  /** A picture address that did not load; the neutral square is shown instead. */
  protected readonly brokenImage = signal<string | null | undefined>(undefined);

  /** Shown after adding, until the choices change. */
  protected readonly added = signal(false);

  /** A distinct new line would not fit (adding an identical one only raises its quantity). */
  protected readonly cartFull = this.cart.full;

  /** Groups the customer has interacted with; only their problems are shown inline. */
  private readonly touched = signal<ReadonlySet<string>>(new Set());

  /** What still stops the choices from being ordered, by group id. */
  private readonly allProblems = computed(() => {
    const p = this.product.value();
    return new Map((p ? problems(p, this.selection()) : []).map((x) => [x.groupId, x.message]));
  });

  /** Problems to show next to their group. */
  protected readonly problems = computed(() => {
    const touched = this.touched();
    return new Map([...this.allProblems()].filter(([groupId]) => touched.has(groupId)));
  });

  /** Names of groups still to complete, for the status line. */
  protected readonly missing = computed(() => {
    const p = this.product.value();
    const open = this.allProblems();
    return (p?.customizationGroups ?? [])
      .filter((g) => open.has(g.id))
      .map((g) => g.name || g.code);
  });

  /** The line the cart will send, once every group is satisfied. */
  protected readonly cartLine = computed<CartLine | undefined>(() => {
    const p = this.product.value();
    return p && this.allProblems().size === 0 ? toCartLine(p, this.selection(), 1) : undefined;
  });

  /** Disallowed combinations as option-name pairs, for a short note under the options. */
  protected readonly clashes = computed(() => {
    const p = this.product.value();
    if (!p) {
      return [];
    }
    const names = new Map<string, string>();
    p.customizationGroups.forEach((g) => g.options.forEach((o) => names.set(o.id, o.name)));
    return p.disallowedCombinations
      .map((c) => c.optionIds.map((id) => names.get(id)))
      .filter((pair): pair is string[] => pair.every((name) => name !== undefined))
      .map((pair) => pair.join(' + '));
  });

  protected readonly notFound = computed(() => {
    const error = this.product.error();
    const cause = error && 'cause' in error ? error.cause : error;
    return cause instanceof HttpErrorResponse && cause.status === 404;
  });

  constructor() {
    // A different product starts from a clean slate.
    effect(() => {
      this.slug();
      this.selection.set(EMPTY_SELECTION);
      this.touched.set(new Set());
      this.quantity.set(1);
      this.added.set(false);
      this.textOwner = null;
      this.textDropped.set(false);
    });
    // This page is public and stays open when the sign-in changes: unsent messages do not.
    effect(() => {
      this.cart.owner();
      untracked(() => this.dropForeignText());
    });
  }

  /** True when messages typed under another owner were just removed. */
  private dropForeignText(): boolean {
    if (this.textOwner === null || this.textOwner === this.cart.currentOwner()) {
      return false;
    }
    this.textOwner = null;
    this.selection.update((s) => ({ ...s, texts: new Map() }));
    this.textDropped.set(true);
    return true;
  }

  protected chosen(optionId: string): boolean {
    return this.selection().optionIds.has(optionId);
  }

  protected noneChosen(group: CustomizationGroup): boolean {
    return !group.options.some((o) => this.chosen(o.id));
  }

  /** Why an option cannot be picked right now, or undefined when it can. */
  protected unavailable(group: CustomizationGroup, optionId: string): string | undefined {
    const p = this.product.value();
    if (!p || this.chosen(optionId)) {
      return undefined;
    }
    const clash = blockedBy(p, this.selection(), optionId);
    if (clash) {
      return `not with ${clash}`;
    }
    return atLimit(group, this.selection()) ? `up to ${group.maxSelections}` : undefined;
  }

  protected pick(group: CustomizationGroup, optionId: string | null): void {
    this.selection.update((s) => choose(group, s, optionId));
    this.added.set(false);
    this.touch(group);
  }

  protected type(group: CustomizationGroup, event: Event): void {
    const box = event.target as HTMLTextAreaElement;
    if (this.dropForeignText()) {
      // What is in the box still contains the previous owner's words.
      box.value = '';
    }
    const value = box.value;
    this.textOwner = this.cart.currentOwner();
    this.textDropped.set(false);
    this.selection.update((s) => setText(s, group.id, value));
    this.added.set(false);
    this.touch(group);
  }

  private touch(group: CustomizationGroup): void {
    if (!this.touched().has(group.id)) {
      this.touched.update((t) => new Set(t).add(group.id));
    }
  }

  protected length(group: CustomizationGroup): number {
    return textLength(this.selection().texts.get(group.id) ?? '');
  }

  protected setQuantity(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.quantity.set(Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(value) || 1)));
  }

  protected step(by: 1 | -1): void {
    this.quantity.update((q) => Math.min(MAX_QUANTITY, Math.max(1, q + by)));
  }

  protected addToCart(event: Event): void {
    event.preventDefault();
    if (this.dropForeignText()) {
      return;
    }
    const p = this.product.value();
    const line = this.cartLine();
    if (!p || !line || this.cart.full()) {
      return;
    }
    this.cart.add({
      slug: p.slug,
      productName: p.name,
      choices: describe(p, this.selection()),
      line: { ...line, quantity: this.quantity() },
    });
    this.added.set(true);
  }
}
