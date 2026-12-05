import { inject } from '@angular/core';
import { CanActivateFn, Params, Router } from '@angular/router';

/** The fragment the catalogue on the home page used before it moved to `/menu`. */
const OLD_CATALOGUE_FRAGMENT = 'catalogue';

const first = (value: unknown): string => {
  const one: unknown = Array.isArray(value) ? value[0] : value;
  return typeof one === 'string' ? one : '';
};

/**
 * Whether a root address asks for the catalogue: it lived on `/` until it moved to `/menu`. A
 * category, a search or a later page means the catalogue; a bare or empty address is the home page.
 */
export function isCatalogueAddress(params: Params, fragment?: string | null): boolean {
  return (
    first(params['category']) !== '' ||
    first(params['q']) !== '' ||
    Number.parseInt(first(params['page']) || '0', 10) > 0 ||
    fragment === OLD_CATALOGUE_FRAGMENT
  );
}

/**
 * Sends old catalogue addresses to `/menu` with every query parameter kept.
 *
 * The history is left to the router's own rule for redirects, which is what is wanted: an address
 * the browser already holds (a first load, Back or Forward) is replaced, so Back does not land on
 * it and redirect again; an in-app navigation never recorded the old address, so the page before
 * it is kept.
 */
export const redirectCatalogueAddress: CanActivateFn = (route) => {
  if (!isCatalogueAddress(route.queryParams, route.fragment)) {
    return true;
  }
  const fragment = route.fragment;
  return inject(Router).createUrlTree(['/menu'], {
    queryParams: route.queryParams,
    fragment: fragment && fragment !== OLD_CATALOGUE_FRAGMENT ? fragment : undefined,
  });
};
