import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { routes } from '../app.routes';
import { isCatalogueAddress } from './catalogue-address';

@Component({ template: '' })
class Stub {}

/** The real home and menu routes (guard included) with stand-in pages. */
const testRoutes = routes
  .filter((route) => ['', 'menu', 'cart'].includes(route.path!))
  .map((route) => ({ ...route, loadComponent: undefined, component: Stub }));

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('isCatalogueAddress', () => {
  it('is true for a category, a search, a later page or the old catalogue fragment', () => {
    expect(isCatalogueAddress({ category: 'brownies' })).toBe(true);
    expect(isCatalogueAddress({ q: 'fudge' })).toBe(true);
    expect(isCatalogueAddress({ page: '2' })).toBe(true);
    expect(isCatalogueAddress({ category: ['brownies', 'cheesecakes'] })).toBe(true);
    expect(isCatalogueAddress({}, 'catalogue')).toBe(true);
  });

  it('is false for the home page itself', () => {
    expect(isCatalogueAddress({})).toBe(false);
    expect(isCatalogueAddress({ page: '0' })).toBe(false);
    expect(isCatalogueAddress({ q: '', category: '', page: 'x' })).toBe(false);
    expect(isCatalogueAddress({ utm_source: 'facebook' }, 'collections')).toBe(false);
  });
});

describe('old catalogue addresses', () => {
  let router: Router;
  let location: Location;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter(testRoutes), provideLocationMocks()],
    });
    router = TestBed.inject(Router);
    location = TestBed.inject(Location);
    router.setUpLocationChangeListener();
  });

  for (const [from, to] of [
    ['/?category=brownies', '/menu?category=brownies'],
    ['/?q=fudge%20box', '/menu?q=fudge%20box'],
    ['/?page=2', '/menu?page=2'],
    ['/?category=brownies&q=x&page=1&utm=a', '/menu?category=brownies&q=x&page=1&utm=a'],
    ['/#catalogue', '/menu'],
    ['/?q=fudge#top', '/menu?q=fudge#top'],
    ['/', '/'],
    ['/?page=0', '/?page=0'],
    ['/#collections', '/#collections'],
    ['/menu?category=brownies', '/menu?category=brownies'],
  ] as const) {
    it(`takes ${from} to ${to}`, async () => {
      await router.navigateByUrl(from);
      expect(router.url).toBe(to);
    });
  }

  it('redirects again when only the query changes on the home page', async () => {
    await router.navigateByUrl('/');
    await router.navigateByUrl('/?category=brownies');
    expect(router.url).toBe('/menu?category=brownies');
  });

  it('keeps the page before it in the history, without a stop on the old address', async () => {
    await router.navigateByUrl('/cart');
    await router.navigateByUrl('/?q=fudge');
    expect(location.path()).toBe('/menu?q=fudge');

    location.back();
    await settle();
    await settle();
    expect(router.url).toBe('/cart');

    location.forward();
    await settle();
    await settle();
    expect(router.url).toBe('/menu?q=fudge');
  });

  it('replaces an old address the browser already holds', async () => {
    await router.navigateByUrl('/cart');
    // As Back or Forward onto an old address would: the entry exists before the router sees it.
    location.go('/?category=brownies');
    location.go('/menu');
    await router.navigateByUrl('/menu');
    location.back();
    await settle();
    await settle();
    expect(router.url).toBe('/menu?category=brownies');
    expect(location.path()).toBe('/menu?category=brownies');

    location.back();
    await settle();
    await settle();
    expect(router.url).toBe('/cart');
  });
});
