import { vi } from 'vitest';

/** Browser APIs that jsdom does not provide, faked so tests can drive them. */

export class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  target: Element | null = null;
  disconnected = false;

  constructor(
    private readonly callback: (entries: { isIntersecting: boolean }[]) => void,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  /** The observer watching an element matching `selector`. */
  static watching(selector: string): FakeIntersectionObserver {
    const found = FakeIntersectionObserver.instances.find((o) => o.target?.matches(selector));
    if (!found) throw new Error(`Nothing observes ${selector}`);
    return found;
  }

  observe(target: Element): void {
    this.target = target;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(isIntersecting: boolean): void {
    this.callback([{ isIntersecting }]);
  }
}

export interface FakeMedia {
  set(query: string, matches: boolean): void;
}

export function fakeBrowser(initial: Record<string, boolean> = {}): FakeMedia {
  const matches = new Map(Object.entries(initial));
  const listeners = new Map<string, Set<(event: { matches: boolean }) => void>>();
  const listenersFor = (query: string) => {
    const set = listeners.get(query) ?? new Set();
    listeners.set(query, set);
    return set;
  };

  FakeIntersectionObserver.instances = [];
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches.get(query) ?? query === '(min-width: 48rem)';
    },
    addEventListener: (_: string, fn: (event: { matches: boolean }) => void) =>
      listenersFor(query).add(fn),
    removeEventListener: (_: string, fn: (event: { matches: boolean }) => void) =>
      listenersFor(query).delete(fn),
  }));

  return {
    set(query, value) {
      matches.set(query, value);
      listenersFor(query).forEach((fn) => fn({ matches: value }));
    },
  };
}
