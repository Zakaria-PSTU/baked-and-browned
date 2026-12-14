import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthSession, SessionUser } from '../../core/auth/auth-session';
import { SessionOwnerStore } from '../../core/auth/session-owner';
import { CartPage } from './cart-page';
import { type CartItem, CartStore } from './cart-store';

const SID_A = '11111111-1111-1111-1111-111111111111';
const SID_A2 = '33333333-3333-3333-3333-333333333333';
const SID_B = '22222222-2222-2222-2222-222222222222';
const SECRET = 'SYNTHETIC-PRIVATE';

const user = (id: string): SessionUser => ({
  id,
  fullName: id,
  phone: '+8801712345678',
  role: 'CUSTOMER',
});

const cake: Omit<CartItem, 'id'> = {
  slug: 'cake',
  productName: 'Cake',
  choices: ['Size: 2 kg', `Message on the cake: ${SECRET}`],
  line: {
    productId: 'cake',
    quantity: 3,
    selectedOptionIds: ['two'],
    customTexts: { message: SECRET },
  },
};
const cookies: Omit<CartItem, 'id'> = {
  slug: 'cookies',
  productName: 'Cookies',
  choices: ['Box: 6'],
  line: { productId: 'c', quantity: 2, selectedOptionIds: ['six'], customTexts: {} },
};

/** V28: customer-written text never outlives the ownership it was written under. */
describe('cart privacy', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  const session = () => TestBed.inject(AuthSession);
  const owners = () => TestBed.inject(SessionOwnerStore);
  const cart = () => TestBed.inject(CartStore);
  const stored = () => localStorage.getItem('bb.cart.v1') ?? '';
  const shown = () => JSON.stringify(cart().items());

  const signIn = (id: string, sessionId: string) => {
    expect(owners().adopt(sessionId, user(id), owners().beginIntent()!)).toBe('adopted');
    session().start('t', 900, user(id), Date.now(), sessionId);
    TestBed.tick();
  };
  const signOut = () => {
    session().clear();
    owners().advanceLogoutGeneration(null);
    owners().beginIntent();
    TestBed.tick();
  };
  const reload = () => {
    TestBed.resetTestingModule();
  };
  /** Another tab rewrote the ownership records and this one hears of it. */
  const heard = () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'bb.auth.owner' }));
    TestBed.tick();
  };

  const expectScrubbed = () => {
    expect(shown()).not.toContain(SECRET);
    expect(stored()).not.toContain(SECRET);
    // Public choices and quantities survive, and the line says what is missing.
    expect(cart().items()[0]).toMatchObject({
      choices: ['Size: 2 kg'],
      needsText: true,
      line: { productId: 'cake', quantity: 3, selectedOptionIds: ['two'], customTexts: {} },
    });
  };

  const writeAsA = () => {
    signIn('a', SID_A);
    cart().add(cake);
    cart().add(cookies);
    expect(shown()).toContain(SECRET);
  };

  const ordinaryKept = () =>
    expect(cart().items()[1]).toMatchObject({ choices: ['Box: 6'], line: { quantity: 2 } });

  it('customer A logs out and customer B signs in', () => {
    writeAsA();
    signOut();
    expectScrubbed();
    signIn('b', SID_B);
    expectScrubbed();
    ordinaryKept();
  });

  it('the same customer in a different session family', () => {
    writeAsA();
    signOut();
    signIn('a', SID_A2);
    expectScrubbed();
  });

  it('a session replaced without a logout', () => {
    writeAsA();
    signIn('b', SID_B);
    expectScrubbed();
  });

  it('a token rotation keeps the text', () => {
    writeAsA();
    session().rotate('t2', 900, user('a'), session().generation()!);
    TestBed.tick();
    expect(shown()).toContain(SECRET);
  });

  it('guest text does not move to the customer who signs in', () => {
    cart().add(cake);
    expect(shown()).toContain(SECRET);
    signIn('b', SID_B);
    expectScrubbed();
  });

  it('a guest keeps their own text over a reload', () => {
    cart().add(cake);
    reload();
    expect(shown()).toContain(SECRET);
  });

  it('legacy unowned text is dropped', () => {
    localStorage.setItem('bb.cart.v1', JSON.stringify([{ ...cake, id: 'old' }]));
    expectScrubbed();
  });

  it('a reload after logout', () => {
    writeAsA();
    session().clear();
    owners().advanceLogoutGeneration(null);
    reload();
    expectScrubbed();
  });

  it('a reload of the same session hides the text until restored, then shows it', () => {
    writeAsA();
    reload();
    expect(shown()).not.toContain(SECRET);
    session().start('t', 900, user('a'), Date.now(), SID_A);
    TestBed.tick();
    expect(shown()).toContain(SECRET);
  });

  it('another tab replaces the owner', () => {
    writeAsA();
    owners().adopt(SID_B, user('b'), owners().beginIntent()!);
    heard();
    expectScrubbed();
  });

  it('a stale tab that has not heard of the change cannot write the text back', () => {
    writeAsA();
    owners().adopt(SID_B, user('b'), owners().beginIntent()!);
    cart().setQuantity(cart().items()[1].id, 5);
    expect(stored()).not.toContain(SECRET);
  });

  it('a failed write does not expose the text to the next owner', () => {
    writeAsA();
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (k === 'bb.cart.v1') {
        throw new Error('full');
      }
      write.call(this, k, v);
    });
    signOut();
    signIn('b', SID_B);
    expect(shown()).not.toContain(SECRET);
    reload();
    session().start('t', 900, user('b'), Date.now(), SID_B);
    expect(shown()).not.toContain(SECRET);
  });

  it('writes the text under no other key', () => {
    writeAsA();
    signOut();
    const everything = Object.keys(localStorage).map((k) => localStorage.getItem(k));
    expect(JSON.stringify([everything, { ...sessionStorage }])).not.toContain(SECRET);
  });

  it('a new message is a new line, not merged into the one missing it', () => {
    writeAsA();
    signOut();
    cart().add({ ...cake, line: { ...cake.line, customTexts: {} }, choices: ['Size: 2 kg'] });
    expect(cart().items().length).toBe(3);
  });

  /** Failures of the cart's own key only, as with a full or locked-down store. */
  describe('when storage fails', () => {
    const fail = (...methods: ('setItem' | 'removeItem')[]) => {
      const spies = methods.map((method) => {
        const real = Storage.prototype[method] as (...args: string[]) => void;
        return vi.spyOn(Storage.prototype, method).mockImplementation(function (
          this: Storage,
          ...args: string[]
        ) {
          if (args[0] === 'bb.cart.v1') {
            throw new Error('storage failure');
          }
          real.apply(this, args);
        });
      });
      return () => spies.forEach((spy) => spy.mockRestore());
    };

    const warning = async () => {
      const fixture = TestBed.createComponent(CartPage);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      return root.querySelector('[data-testid="cleanup-warning"]')?.textContent ?? null;
    };

    beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

    const reloadPage = () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideRouter([])] });
    };

    const changeOwner = () => {
      signOut();
      signIn('b', SID_B);
    };

    const expectSafeInMemory = () => {
      expect(shown()).not.toContain(SECRET);
      expect(cart().needsText()).toBe(true);
      expect(cart().items()[0].line).toMatchObject({ quantity: 3, selectedOptionIds: ['two'] });
      ordinaryKept();
    };

    it('writes the sanitized cart, without a warning', async () => {
      writeAsA();
      changeOwner();
      expectScrubbed();
      expect(await warning()).toBeNull();
    });

    it('removes the cart key, and only it, when the write fails', async () => {
      writeAsA();
      localStorage.setItem('unrelated', 'kept');
      fail('setItem');
      changeOwner();
      expect(localStorage.getItem('bb.cart.v1')).toBeNull();
      expect(localStorage.getItem('unrelated')).toBe('kept');
      expectSafeInMemory();
      expect(await warning()).toBeNull();
    });

    it('warns, without claiming removal, when neither works', async () => {
      writeAsA();
      fail('setItem', 'removeItem');
      changeOwner();
      expectSafeInMemory();
      expect(stored()).toContain(SECRET);
      expect(await warning()).toContain('may still be saved');
      expect(await warning()).not.toContain(SECRET);
    });

    it('never restores the leftover text, even when its old owner tag matches again', () => {
      cart().add(cake);
      cart().add(cookies);
      const recover = fail('setItem', 'removeItem');
      signIn('b', SID_B);
      // The session ends without a logout: the guest tag on the leftover matches once more.
      owners().release(SID_B);
      session().clear();
      TestBed.tick();
      window.dispatchEvent(new StorageEvent('storage', { key: 'bb.cart.v1' }));
      TestBed.tick();
      expectSafeInMemory();
      recover();
      cart().setQuantity(cart().items()[1].id, 2);
      expect(stored()).not.toContain(SECRET);
    });

    it('keeps residual text hidden after a reload, and cleans it once storage works', async () => {
      writeAsA();
      const recover = fail('setItem', 'removeItem');
      changeOwner();
      reloadPage();
      session().start('t', 900, user('b'), Date.now(), SID_B);
      expect(shown()).not.toContain(SECRET);
      expect(await warning()).toContain('may still be saved');
      recover();
      reloadPage();
      session().start('t', 900, user('b'), Date.now(), SID_B);
      expectScrubbed();
      expect(stored()).not.toContain(SECRET);
      expect(await warning()).toBeNull();
    });

    it('a later change from a stale view writes no private text and ends the warning', async () => {
      writeAsA();
      const recover = fail('setItem', 'removeItem');
      changeOwner();
      recover();
      cart().setQuantity(cart().items()[1].id, 5);
      expect(stored()).not.toContain(SECRET);
      expect(await warning()).toBeNull();
    });

    it('cleans a leftover that is no longer in memory when ownership changes', () => {
      writeAsA();
      const recover = fail('setItem');
      // The customer removes their own line, but the removal cannot be written.
      cart().remove(cart().items()[0].id);
      expect(stored()).toContain(SECRET);
      recover();
      changeOwner();
      expect(stored()).not.toContain(SECRET);
      ordinaryKept0();
    });

    const ordinaryKept0 = () =>
      expect(cart().items()).toMatchObject([{ productName: 'Cookies', line: { quantity: 2 } }]);

    it('keeps the saved cart when an ordinary write fails', async () => {
      signIn('a', SID_A);
      cart().add(cookies);
      const saved = stored();
      fail('setItem');
      cart().setQuantity(cart().items()[0].id, 4);
      expect(stored()).toBe(saved);
      expect(await warning()).toBeNull();
    });
  });
});
