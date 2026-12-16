import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import type { CartLine } from '../../core/api/generated/models';
import { AuthSession } from '../../core/auth/auth-session';
import { SessionOwnerStore } from '../../core/auth/session-owner';

/** The server's limits (CheckoutDtos): lines per order and quantity per line. */
export const MAX_LINES = 50;
export const MAX_QUANTITY = 50;

/**
 * One line in the cart: what the server needs (`line`) plus labels to show it with. No prices:
 * the server prices every line at checkout, so nothing here can go stale or be trusted.
 */
export interface CartItem {
  /** Local id for editing this line. */
  readonly id: string;
  readonly slug: string;
  readonly productName: string;
  /** "Size: 2 kg", "Message on the cake: Happy 30th", in display order. */
  readonly choices: readonly string[];
  readonly line: CartLine;
  /** Who wrote this line's texts (see {@link CartStore.owner}); only on lines that have any. */
  readonly textOwner?: string;
  /** Its texts were removed: it cannot be ordered until the customer adds it again. */
  readonly needsText?: boolean;
}

const STORAGE_KEY = 'bb.cart.v1';

function isCartItem(value: unknown): value is CartItem {
  const item = value as CartItem;
  return (
    typeof item === 'object' &&
    item !== null &&
    typeof item.id === 'string' &&
    typeof item.slug === 'string' &&
    typeof item.productName === 'string' &&
    Array.isArray(item.choices) &&
    item.choices.every((c) => typeof c === 'string') &&
    typeof item.line === 'object' &&
    item.line !== null &&
    typeof item.line.productId === 'string' &&
    Number.isInteger(item.line.quantity) &&
    item.line.quantity >= 1 &&
    item.line.quantity <= MAX_QUANTITY &&
    Array.isArray(item.line.selectedOptionIds) &&
    item.line.selectedOptionIds.every((o) => typeof o === 'string') &&
    typeof item.line.customTexts === 'object' &&
    item.line.customTexts !== null &&
    Object.values(item.line.customTexts).every((t) => typeof t === 'string')
  );
}

const hasText = (item: Omit<CartItem, 'id'>) => Object.keys(item.line.customTexts).length > 0;

/** The line without anything the customer wrote; product, options and quantity stay. */
function withoutText(item: CartItem): CartItem {
  const texts = Object.values(item.line.customTexts);
  const { id, slug, productName, choices, line } = item;
  return {
    id,
    slug,
    productName,
    // A written choice is shown as "Group: text".
    choices: choices.filter((c) => !texts.some((t) => c.endsWith(`: ${t}`))),
    line: { ...line, customTexts: {} },
    needsText: true,
  };
}

/** Same product with the same choices: adding it again raises the quantity instead. */
function sameChoices(a: CartLine, b: CartLine): boolean {
  const texts = (l: CartLine) => JSON.stringify(Object.entries(l.customTexts).sort());
  return (
    a.productId === b.productId &&
    [...a.selectedOptionIds].sort().join() === [...b.selectedOptionIds].sort().join() &&
    texts(a) === texts(b)
  );
}

/**
 * The customer's cart, kept in this browser only (localStorage) so it survives a reload or a
 * detour through login. Storage can be missing or full (private windows); the cart then simply
 * lasts for the visit. Anything unreadable in storage is dropped, never trusted.
 *
 * What the customer wrote (V28) belongs to one owner: a session family, or the guest before the next
 * sign-in. When ownership changes it is deleted, here and in storage, and the line is marked
 * {@link CartItem.needsText}. Every read and write checks, so a tab that missed the change can
 * neither show the text nor save it again.
 *
 * If the text cannot be overwritten, the cart's key is removed. If that fails too, this page load
 * stops reading the stored cart and reports {@link CartStore.cleanupUnconfirmed}. Nothing can be
 * promised about the stored copy then.
 */
@Injectable({ providedIn: 'root' })
export class CartStore {
  private readonly session = inject(AuthSession);
  private readonly owners = inject(SessionOwnerStore);
  /** Tells this page load's sessions without a server id apart from any other's. */
  private readonly tab = crypto.randomUUID();
  private readonly state = signal<readonly CartItem[]>(this.load());
  private readonly unconfirmed = signal(false);
  /** Text that had to be deleted may still be in storage: neither write nor removal worked. */
  readonly cleanupUnconfirmed = this.unconfirmed.asReadonly();
  /** Bumped when another tab changes ownership: those records are not signals. */
  private readonly revision = signal(0);

  /** Who text written now belongs to; changes when ownership does. */
  readonly owner = computed(() => {
    this.revision();
    this.session.generation();
    return this.currentOwner();
  });

  /**
   * The lines as this tab may show and order them. Text is also held back while this tab has not
   * (yet) restored the session that wrote it.
   */
  readonly items = computed<readonly CartItem[]>(() => {
    this.revision();
    this.session.generation();
    const state = this.state();
    const owner = this.currentOwner();
    const holdsSession = this.session.sessionId() === (this.owners.read()?.sessionId ?? null);
    const shown = state.map((i) =>
      !hasText(i) || (holdsSession && i.textOwner === owner) ? i : withoutText(i),
    );
    return shown.every((item, index) => item === state[index]) ? state : shown;
  });

  /** Some line lost its text, so the cart cannot be ordered as it is. */
  readonly needsText = computed(() => this.items().some((i) => i.needsText));

  /** Total pieces, for the header badge. */
  readonly count = computed(() => this.state().reduce((n, i) => n + i.line.quantity, 0));

  /** Whether another distinct line fits in one order. */
  readonly full = computed(() => this.state().length >= MAX_LINES);

  constructor() {
    // Another tab changed the cart: follow it.
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        // Never read back a cart that may still hold text this page failed to delete.
        if (event.key === STORAGE_KEY && !this.unconfirmed()) {
          this.state.set(this.load());
        }
        if (event.key === null || event.key === STORAGE_KEY || event.key.startsWith('bb.auth.')) {
          this.revision.update((n) => n + 1);
          this.discardForeignText();
        }
      });
    }
    this.discardForeignText();
    // A sign-in or sign-out in this tab.
    effect(() => {
      this.session.generation();
      untracked(() => this.discardForeignText());
    });
  }

  /** The current owner of written text, read afresh from the session and the shared records. */
  currentOwner(): string {
    const record = this.owners.read();
    if (record) {
      return record.sessionId;
    }
    if (this.session.isAuthenticated() && this.session.sessionId() === null) {
      return `local:${this.tab}:${this.session.generation()}`;
    }
    // A logout since the text was written ends the guest's claim to it too.
    return `guest:${this.owners.logoutGeneration() ?? ''}`;
  }

  private discardForeignText(): void {
    const items = this.state();
    const owner = this.currentOwner();
    if (this.hasForeignText(items, owner) || this.hasForeignText(this.load(), owner)) {
      this.save(items);
    }
  }

  private hasForeignText(items: readonly CartItem[], owner: string): boolean {
    return items.some((i) => hasText(i) && i.textOwner !== owner);
  }

  /** Adds a line, or raises the quantity of an identical one (capped at the server's limit). */
  add(item: Omit<CartItem, 'id' | 'textOwner' | 'needsText'>): void {
    this.discardForeignText();
    const items = [...this.state()];
    const existing = items.findIndex((i) => !i.needsText && sameChoices(i.line, item.line));
    if (existing >= 0) {
      const current = items[existing];
      const quantity = Math.min(MAX_QUANTITY, current.line.quantity + item.line.quantity);
      items[existing] = { ...current, line: { ...current.line, quantity } };
    } else if (items.length < MAX_LINES) {
      const textOwner = hasText(item) ? { textOwner: this.currentOwner() } : {};
      items.push({ ...item, ...textOwner, id: crypto.randomUUID() });
    } else {
      return;
    }
    this.save(items);
  }

  setQuantity(id: string, quantity: number): void {
    const q = Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(quantity) || 1));
    this.save(
      this.state().map((i) => (i.id === id ? { ...i, line: { ...i.line, quantity: q } } : i)),
    );
  }

  remove(id: string): void {
    this.save(this.state().filter((i) => i.id !== id));
  }

  clear(): void {
    this.save([]);
  }

  private save(lines: readonly CartItem[]): void {
    const owner = this.currentOwner();
    // Whether the stored copy may hold text that must not stay there.
    const cleaning =
      this.unconfirmed() ||
      this.hasForeignText(lines, owner) ||
      this.hasForeignText(this.load(), owner);
    const items = lines.map((i) => (hasText(i) && i.textOwner !== owner ? withoutText(i) : i));
    this.state.set(items);
    try {
      if (items.length === 0) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      }
      this.unconfirmed.set(false);
    } catch {
      // No storage: the cart lasts for this visit only. An older copy is left alone unless it
      // has to go; one attempt, no retry loop.
      if (cleaning) {
        this.removeStored();
      }
    }
  }

  private removeStored(): void {
    try {
      localStorage.removeItem(STORAGE_KEY);
      this.unconfirmed.set(false);
    } catch {
      this.unconfirmed.set(true);
    }
  }

  private load(): readonly CartItem[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(isCartItem).slice(0, MAX_LINES) : [];
    } catch {
      return [];
    }
  }
}
