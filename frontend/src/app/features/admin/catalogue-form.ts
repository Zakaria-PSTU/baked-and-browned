import { problemOf, userMessage } from '../../core/http/problem';

/** Same pattern as the server's SLUG (CatalogDtos). */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A URL-safe suggestion from a name; the admin can change it. */
export function slugFrom(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** What a failed save means for the form. */
export type SaveFailure = { kind: 'stale'; message: string } | { kind: 'other'; message: string };

/**
 * 409 STALE_VERSION: someone saved this record after it was loaded (ADR-0033). The form keeps the
 * admin's edits and offers an explicit reload; nothing is overwritten or discarded silently. Any
 * other failure (a taken slug, validation, network) is shown as the server wrote it.
 */
export function saveFailure(error: unknown): SaveFailure {
  if (problemOf(error)?.code === 'STALE_VERSION') {
    return {
      kind: 'stale',
      message:
        'Someone else changed this record after you opened it, so your save was not applied. ' +
        'Your edits are still here. Load the latest version to see what changed, then re-apply ' +
        'your edits.',
    };
  }
  return { kind: 'other', message: userMessage(error, 'We could not save. Please try again.') };
}

/** A whole-taka or two-decimal amount, or null. */
export function parsePrice(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) {
    return null;
  }
  return Number(t);
}

/** A non-negative whole number within the bounds, or null. */
export function parseWhole(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d{1,6}$/.test(t)) {
    return null;
  }
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}
