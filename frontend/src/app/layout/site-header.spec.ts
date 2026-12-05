import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthSession } from '../core/auth/auth-session';
import { CartStore, type CartItem } from '../features/cart/cart-store';
import { SiteHeader } from './site-header';

const settle = () => new Promise((resolve) => setTimeout(resolve));

@Component({ template: '<p>Stub page</p>' })
class StubPage {}

const CATEGORIES = [
  { id: 'c1', slug: 'brownies', name: 'Brownies' },
  { id: 'c2', slug: 'swiss-roll', name: 'Swiss Roll' },
];

const cartItem = (): Omit<CartItem, 'id'> => ({
  slug: 'fudge-box',
  productName: 'Fudge Brownie Box',
  choices: [],
  line: { productId: 'p1', quantity: 1, selectedOptionIds: [], customTexts: {} },
});

describe('SiteHeader', () => {
  let fixture: ComponentFixture<SiteHeader>;
  let root: HTMLElement;
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SiteHeader],
      providers: [
        provideRouter([
          { path: '', component: StubPage },
          { path: 'menu', component: StubPage },
          { path: 'cart', component: StubPage },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  function create(): void {
    fixture = TestBed.createComponent(SiteHeader);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  }

  /** Flushes the categories request the header makes on start. */
  async function loadCategories(body: object[] = CATEGORIES): Promise<void> {
    http.expectOne('/api/v1/categories').flush(body);
    await settle();
    fixture.detectChanges();
  }

  const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector);

  const button = (label: string) =>
    $<HTMLButtonElement>(`button[aria-label="${label}"]`) ??
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === label,
    )!;

  function press(element: HTMLElement): void {
    element.click();
    fixture.detectChanges();
  }

  function escape(): void {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
  }

  const signIn = (role: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER') =>
    TestBed.inject(AuthSession).start('token', 900, {
      id: 'u1',
      fullName: 'Rafiq',
      phone: '+8801712345678',
      role,
    });

  const rowLinks = () => [
    ...root.querySelectorAll<HTMLAnchorElement>('[data-testid="category-nav"] a'),
  ];

  it('shows the wordmark and a single announcement call to action to the menu', async () => {
    create();
    await loadCategories();
    expect($('header')?.textContent).toContain('Baked & Browned');
    const cta = [...root.querySelectorAll('section[aria-label="Announcement"] a')];
    expect(cta.map((a) => a.textContent?.trim())).toEqual(['Explore the menu']);
    expect(cta[0]?.getAttribute('href')).toBe('/menu');
    expect(root.textContent).toContain('Discover our signature creations');
  });

  describe('account menu', () => {
    it('offers log in and registration only after the account control is used, signed out', async () => {
      create();
      await loadCategories();
      expect($('nav[aria-label="Account"]')).toBeNull();
      expect(root.textContent).not.toContain('Log in');

      const trigger = button('Account menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      press(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const nav = $('nav');
      expect(nav?.getAttribute('aria-label')).toBe('Account');
      expect(nav?.textContent).toContain('Log in');
      expect(nav?.textContent).toContain('Register');
      expect(nav?.querySelector('a[href="/login"]')).not.toBeNull();
      expect(nav?.querySelector('a[href="/register"]')).not.toBeNull();
    });

    it('shows account, orders and log out when signed in, and emits logout', async () => {
      signIn();
      create();
      await loadCategories();
      press(button('Account menu'));
      const nav = $('nav')!;
      expect(nav.querySelector('a[href="/account"]')?.textContent?.trim()).toBe('My Account');
      expect(nav.querySelector('a[href="/orders"]')?.textContent?.trim()).toBe('My Orders');
      expect(nav.textContent).toContain('Rafiq');
      expect(nav.textContent).not.toContain('Dashboard');

      const emitted = vi.fn();
      fixture.componentInstance.logoutRequested.subscribe(emitted);
      press(button('Log out'));
      expect(emitted).toHaveBeenCalledTimes(1);
      expect($('nav[aria-label="Account"]')).toBeNull();
    });

    it('offers the dashboard to an administrator', async () => {
      signIn('ADMIN');
      create();
      await loadCategories();
      press(button('Account menu'));
      expect($('nav a[href="/admin"]')?.textContent?.trim()).toBe('Dashboard');
    });

    it('closes on Escape with focus back on the control, and on an outside click', async () => {
      create();
      await loadCategories();
      const trigger = button('Account menu');
      press(trigger);
      escape();
      expect($('nav[aria-label="Account"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      press(trigger);
      press($<HTMLElement>('[data-testid="site-header"]')!);
      expect($('nav[aria-label="Account"]')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('closes when the page changes', async () => {
      create();
      await loadCategories();
      press(button('Account menu'));
      await TestBed.inject(Router).navigateByUrl('/cart');
      await settle();
      fixture.detectChanges();
      expect($('nav[aria-label="Account"]')).toBeNull();
    });
  });

  describe('help', () => {
    it('lists only the support channels that have a destination, and closes on Escape', async () => {
      create();
      await loadCategories();
      const trigger = button('Help');
      press(trigger);
      const menu = $('#help-menu')!;
      expect([...menu.querySelectorAll('a')].map((a) => a.textContent?.trim())).toEqual([
        'Facebook',
        'My Account',
        'My Orders',
      ]);
      const facebook = menu.querySelector('a');
      expect(facebook?.getAttribute('href')).toBe('https://www.facebook.com/baked.browned');
      expect(facebook?.getAttribute('rel')).toContain('noopener');
      escape();
      expect($('#help-menu')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  describe('category row', () => {
    const ALL = [
      { id: 'c9', slug: 'swiss-roll', name: 'Swiss Roll' },
      { id: 'c7', slug: 'cookies-and-treats', name: 'Cookies & Treats' },
      { id: 'c1', slug: 'brownies', name: 'Brownies' },
      { id: 'c2', slug: 'signature-cakes', name: 'Signature Cakes' },
      { id: 'c3', slug: 'bomboloni', name: 'Bomboloni' },
    ];

    it('shows the short primary labels, then Collections and Menu, in that order', async () => {
      create();
      await loadCategories(ALL);
      const row = [...root.querySelectorAll('[data-testid="category-nav"] > ul > li')].map((li) =>
        li.textContent?.trim(),
      );
      expect(row).toEqual(['Brownies', 'Cakes', 'Bomboloni', 'Cookies', 'Collections', 'Menu']);
      expect(rowLinks().map((a) => a.getAttribute('href'))).toEqual([
        '/menu?category=brownies',
        '/menu?category=signature-cakes',
        '/menu?category=bomboloni',
        '/menu?category=cookies-and-treats',
        '/menu',
      ]);
    });

    it('links only to categories the API returns', async () => {
      create();
      await loadCategories([{ id: 'c9', slug: 'swiss-roll', name: 'Swiss Roll' }]);
      expect(rowLinks().map((a) => a.textContent?.trim())).toEqual(['Menu']);
    });

    it('keeps every category discoverable in the collections menu, in approved order', async () => {
      create();
      await loadCategories(ALL);
      press(button('Collections'));
      const links = [
        ...root.querySelectorAll<HTMLAnchorElement>('[data-testid="mega-menu"] ul:first-of-type a'),
      ].map((a) => a.getAttribute('href'));
      expect(links.slice(0, 6)).toEqual([
        '/menu',
        '/menu?category=brownies',
        '/menu?category=signature-cakes',
        '/menu?category=bomboloni',
        '/menu?category=cookies-and-treats',
        '/menu?category=swiss-roll',
      ]);
    });

    it('says the menu is unavailable for an empty catalogue, with no broken links', async () => {
      create();
      await loadCategories([]);
      expect(rowLinks().map((a) => a.textContent?.trim())).toEqual(['Menu']);
      expect($('[data-testid="category-nav"]')?.textContent).toContain(
        'Our menu is currently unavailable.',
      );
    });
  });

  it('shows an error state with a retry control when categories cannot be loaded', async () => {
    // Reading the value of a failed resource throws; the header must check the error first.
    const logged = vi.spyOn(console, 'error');
    create();
    http.expectOne('/api/v1/categories').flush('down', { status: 500, statusText: 'Error' });
    await settle();
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="category-nav"] [role="alert"]')?.textContent,
    ).toContain('Categories could not be loaded. Please try again.');
    press(button('Try again'));
    http.expectOne('/api/v1/categories').flush(CATEGORIES);
    await settle();
    fixture.detectChanges();
    expect($('[data-testid="category-nav"]')?.textContent).toContain('Brownies');
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('shows the live cart count on the cart link', async () => {
    create();
    await loadCategories();
    expect($('[data-testid="cart-link"]')?.getAttribute('aria-label')).toBe('Cart');
    TestBed.inject(CartStore).add(cartItem());
    TestBed.inject(CartStore).add(cartItem());
    fixture.detectChanges();
    // Identical lines merge, so two adds are one line of quantity 2.
    expect($('[data-testid="cart-link"] .bb-badge')?.textContent?.trim()).toBe('2');
    expect($('[data-testid="cart-link"]')?.getAttribute('aria-label')).toBe('Cart, 2 items');
  });

  describe('featured squares', () => {
    const squares = () => [
      ...root.querySelectorAll<HTMLAnchorElement>('[data-testid="mega-menu"] bb-category-tile a'),
    ];

    it('shows the four featured categories the API returns, beside the complete list', async () => {
      create();
      await loadCategories(
        ['brownies', 'signature-cakes', 'bomboloni', 'cookies-and-treats', 'artisan-breads'].map(
          (slug) => ({ id: slug, slug, name: slug }),
        ),
      );
      press(button('Collections'));
      expect(squares().map((a) => a.textContent?.trim())).toEqual([
        'Brownies',
        'Cakes',
        'Bomboloni',
        'Cookies',
      ]);
      expect(squares()[0]?.getAttribute('href')).toBe('/menu?category=brownies');
      expect($('[data-testid="mega-menu"] a[href="/menu?category=artisan-breads"]')).not.toBeNull();
    });

    it('leaves out a featured category that does not exist, and closes when one is used', async () => {
      create();
      await loadCategories();
      press(button('Collections'));
      expect(squares().map((a) => a.textContent?.trim())).toEqual(['Brownies']);
      press(squares()[0]!);
      expect($('[data-testid="mega-menu"]')).toBeNull();
    });
  });

  describe('collections menu', () => {
    it('opens the photographic panel, exposes its state, and closes on Escape with focus restored', async () => {
      create();
      await loadCategories();
      const trigger = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Collections',
      )!;
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      trigger.click();
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect($('[data-testid="mega-menu"]')).not.toBeNull();
      expect($('[data-testid="mega-menu"]')?.textContent).toContain('EXPLORE OUR COLLECTIONS');

      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect($('[data-testid="mega-menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });

    it('closes on an outside click, and stays open for a click inside the header', async () => {
      create();
      await loadCategories();
      const trigger = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Collections',
      )!;
      trigger.click();
      fixture.detectChanges();
      root.querySelector<HTMLElement>('[data-testid="site-header"]')?.click();
      fixture.detectChanges();
      expect($('[data-testid="mega-menu"]')).not.toBeNull();

      document.body.click();
      fixture.detectChanges();
      expect($('[data-testid="mega-menu"]')).toBeNull();
    });
  });

  describe('search', () => {
    it('does not navigate for an empty search, and says what is needed', async () => {
      create();
      await loadCategories();
      const router = TestBed.inject(Router);
      const navigate = vi.spyOn(router, 'navigate');
      $<HTMLButtonElement>('button[aria-label="Search"]')!.click();
      fixture.detectChanges();
      expect($('#site-search')).not.toBeNull();

      $<HTMLFormElement>('form[role="search"]')!.dispatchEvent(new Event('submit'));
      fixture.detectChanges();
      expect(navigate).not.toHaveBeenCalled();
      expect($('#site-search-message')?.textContent).toContain('Search by product name.');
    });

    it('submits a trimmed query to the catalogue and closes the panel', async () => {
      create();
      await loadCategories();
      const router = TestBed.inject(Router);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      $<HTMLButtonElement>('button[aria-label="Search"]')!.click();
      fixture.detectChanges();

      const input = $<HTMLInputElement>('#site-search-input')!;
      expect(input.maxLength).toBe(100);
      input.value = '  chocolate  ';
      input.dispatchEvent(new Event('input'));
      $<HTMLFormElement>('form[role="search"]')!.dispatchEvent(new Event('submit'));
      fixture.detectChanges();

      expect(navigate).toHaveBeenCalledWith(['/menu'], { queryParams: { q: 'chocolate' } });
      expect($('#site-search')).toBeNull();
    });

    it('closes on Escape from the search field', async () => {
      create();
      await loadCategories();
      $<HTMLButtonElement>('button[aria-label="Search"]')!.click();
      fixture.detectChanges();
      $<HTMLInputElement>('#site-search-input')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      expect($('#site-search')).toBeNull();
    });
  });

  describe('mobile drawer', () => {
    it('opens as a modal dialog, locks the page behind it, and closes on Escape', async () => {
      create();
      await loadCategories();
      const opener = $<HTMLButtonElement>('button[aria-label="Open menu"]')!;
      opener.click();
      fixture.detectChanges();

      const dialog = $('[role="dialog"]');
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(document.body.style.overflow).toBe('hidden');
      expect(opener.getAttribute('aria-expanded')).toBe('true');

      dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect($('[role="dialog"]')).toBeNull();
      expect(document.body.style.overflow).toBe('');
      expect(document.activeElement).toBe(opener);
    });

    it('lists categories and only the support channels that have a destination', async () => {
      create();
      await loadCategories();
      $<HTMLButtonElement>('button[aria-label="Open menu"]')!.click();
      fixture.detectChanges();
      const drawer = $('[role="dialog"]')!;
      const text = drawer.textContent ?? '';
      expect(text).toContain('Brownies');
      expect(text).toContain('Facebook');
      expect(text).toContain('My Account');
      expect(text).not.toContain('Messenger');
      expect(text).not.toContain('WhatsApp');
      expect(text).not.toContain('FAQ');
      expect(text).not.toContain('Delivery Information');
      const facebook = [...drawer.querySelectorAll('a')].find(
        (a) => a.textContent?.trim() === 'Facebook',
      );
      expect(facebook?.getAttribute('target')).toBe('_blank');
      expect(facebook?.getAttribute('rel')).toContain('noopener');
    });

    it('marks "All products" as the current page on the whole menu only', async () => {
      create();
      await loadCategories();
      $<HTMLButtonElement>('button[aria-label="Open menu"]')!.click();
      fixture.detectChanges();
      const all = () => $('[role="dialog"] a[href="/menu"]')!;
      expect(all().getAttribute('aria-current')).toBeNull();

      $<HTMLButtonElement>('button[aria-label="Close menu"]')!.click();
      await TestBed.inject(Router).navigateByUrl('/menu');
      await settle();
      fixture.detectChanges();
      $<HTMLButtonElement>('button[aria-label="Open menu"]')!.click();
      fixture.detectChanges();
      expect(all().getAttribute('aria-current')).toBe('page');
    });

    it('closes when the close control is used', async () => {
      create();
      await loadCategories();
      $<HTMLButtonElement>('button[aria-label="Open menu"]')!.click();
      fixture.detectChanges();
      $<HTMLButtonElement>('button[aria-label="Close menu"]')!.click();
      fixture.detectChanges();
      expect($('[role="dialog"]')).toBeNull();
    });

    it('closes after navigation to another page', async () => {
      create();
      await loadCategories();
      $<HTMLButtonElement>('button[aria-label="Open menu"]')!.click();
      fixture.detectChanges();
      await TestBed.inject(Router).navigateByUrl('/cart');
      await settle();
      fixture.detectChanges();
      expect($('[role="dialog"]')).toBeNull();
    });
  });
  describe('active underline', () => {
    const underlined = (element: HTMLElement | undefined) => ({
      ink: element?.classList.contains('border-ink') ?? false,
      transparent: element?.classList.contains('border-transparent') ?? false,
    });
    const collections = () =>
      root.querySelector<HTMLButtonElement>('button[aria-controls="collections-panel"]')!;
    const menu = () => rowLinks().find((a) => a.textContent?.trim() === 'Menu')!;
    const brownies = () => rowLinks().find((a) => a.textContent?.trim() === 'Brownies')!;

    it('marks only the active category, and never both states at once', async () => {
      create();
      await loadCategories();
      await TestBed.inject(Router).navigateByUrl('/menu?category=brownies');
      await settle();
      fixture.detectChanges();
      expect(underlined(brownies())).toEqual({ ink: true, transparent: false });
      expect(underlined(menu())).toEqual({ ink: false, transparent: true });
      expect(underlined(collections())).toEqual({ ink: false, transparent: true });
    });

    it('marks Menu on the whole menu only, not on the home page or under a category', async () => {
      create();
      await loadCategories();
      expect(underlined(menu())).toEqual({ ink: false, transparent: true });
      await TestBed.inject(Router).navigateByUrl('/menu');
      await settle();
      fixture.detectChanges();
      expect(underlined(menu())).toEqual({ ink: true, transparent: false });
      await TestBed.inject(Router).navigateByUrl('/menu?category=swiss-roll');
      await settle();
      fixture.detectChanges();
      expect(underlined(menu())).toEqual({ ink: false, transparent: true });
      expect(underlined(collections())).toEqual({ ink: true, transparent: false });
    });

    it('shows Collections as expanded while its panel is open', async () => {
      create();
      await loadCategories();
      press(collections());
      expect(underlined(collections())).toEqual({ ink: true, transparent: false });
      press(collections());
      expect(underlined(collections())).toEqual({ ink: false, transparent: true });
    });
  });
});
