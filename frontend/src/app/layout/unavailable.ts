import { InjectionToken } from '@angular/core';

/** Why a listed product or category cannot be followed. */
export interface Unavailable {
  /** Shown beside a name where space is tight. */
  readonly short: string;
  /** A one-word marker for the desktop navigation row. */
  readonly badge: string;
  /** The full explanation. */
  readonly long: string;
}

/**
 * Asks whether this very object, as it was loaded, cannot be followed. Everything the API returns
 * can be, so the default answer is always `null`. Only the local preview build overrides it.
 */
export const UNAVAILABLE = new InjectionToken<(item: object) => Unavailable | null>(
  'bb.unavailable',
  { providedIn: 'root', factory: () => () => null },
);
