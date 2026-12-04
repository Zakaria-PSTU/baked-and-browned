import { DestroyRef, type Signal, inject, signal } from '@angular/core';

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.(REDUCED_MOTION).matches ?? false;
}

/**
 * A media query as a signal, with its listener removed with the caller. Call it in an injection
 * context. `fallback` applies where `matchMedia` does not exist.
 */
export function mediaQuery(
  query: string,
  fallback: boolean,
  changed?: () => void,
): Signal<boolean> {
  const list = window.matchMedia?.(query);
  const matches = signal(list ? list.matches : fallback);
  if (list) {
    const onChange = (event: MediaQueryListEvent) => {
      matches.set(event.matches);
      changed?.();
    };
    list.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => list.removeEventListener('change', onChange));
  }
  return matches.asReadonly();
}
