import { HttpErrorResponse } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import { Observable, catchError, from, map, mergeMap, of, toArray } from 'rxjs';
import type { Product } from '../../core/api/generated/models';

export const MAX_SIGNATURE = 10;

/** How one signature product is read. Only the local preview build overrides this. */
export const SIGNATURE_READER = new InjectionToken<
  (slug: string, read: (slug: string) => Observable<Product>) => Observable<Product>
>('bb.signatureReader', { providedIn: 'root', factory: () => (slug, read) => read(slug) });
/** The public API reads one product per request, so only a few are asked for at a time. */
export const SIGNATURE_CONCURRENCY = 3;

export interface SignatureResult {
  /** Found products by the slug that was asked for. */
  readonly found: ReadonlyMap<string, Product>;
  /** Slugs that could not be read for a reason that may pass, so can be tried again. */
  readonly failed: readonly string[];
}

/** The configured slugs, without blanks or repeats, ten at most, in their configured order. */
export function signatureSlugs(configured: readonly string[]): string[] {
  return [...new Set(configured.map((slug) => slug.trim()).filter(Boolean))].slice(
    0,
    MAX_SIGNATURE,
  );
}

/**
 * Reads each product by slug. "Not found" means it was removed, renamed or deactivated and it is
 * simply left out; any other error is reported as failed.
 */
export function readSignature(
  slugs: readonly string[],
  read: (slug: string) => Observable<Product>,
): Observable<SignatureResult> {
  return from(slugs).pipe(
    mergeMap(
      (slug) =>
        read(slug).pipe(
          map((product) => ({ slug, product, retry: false })),
          catchError((error: unknown) =>
            of({
              slug,
              product: null,
              retry: !(error instanceof HttpErrorResponse && error.status === 404),
            }),
          ),
        ),
      SIGNATURE_CONCURRENCY,
    ),
    toArray(),
    map((results) => ({
      found: new Map(results.flatMap((r) => (r.product ? [[r.slug, r.product] as const] : []))),
      failed: results.filter((r) => r.retry).map((r) => r.slug),
    })),
  );
}
