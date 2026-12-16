import { TestBed } from '@angular/core/testing';
import {
  EPOCH_KEY,
  GENERATION_KEY,
  LOGOUT_KEY_PREFIX,
  OWNER_KEY,
  PROBE_KEY_PREFIX,
  SessionOwnerStore,
  isSessionId,
} from './session-owner';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const STAMP = '99999999-9999-4999-8999-999999999999';
const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const record = { sessionId: SID, userId: 'u1', role: 'CUSTOMER', epoch: STAMP, generation: null };
const marker = { intent: STAMP, owner: STAMP };
const blocked = (): never => {
  throw new DOMException('blocked', 'SecurityError');
};

describe('SessionOwnerStore (ADR-0038)', () => {
  let store: SessionOwnerStore;

  beforeEach(() => {
    localStorage.clear();
    store = TestBed.inject(SessionOwnerStore);
  });

  afterEach(() => vi.restoreAllMocks());

  const adopt = (sessionId = SID) => store.adopt(sessionId, user, store.beginIntent()!);
  const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null');
  /** Makes `getItem` of the keys starting with `prefix` fail. */
  const failReads = (prefix: string) => {
    const read = Storage.prototype.getItem;
    return vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      return key.startsWith(prefix) ? blocked() : read.call(this, key);
    });
  };

  it('accepts only the canonical form of a session id', () => {
    expect(isSessionId(SID)).toBe(true);
    for (const bad of [SID.toUpperCase().replace(/1/g, 'A'), ` ${SID}`, `${SID}0`, 'x', '', 7]) {
      expect(isSessionId(bad)).toBe(false);
    }
  });

  it('stores exactly the non-secret owner fields, stamped with a random id', () => {
    expect(adopt()).toBe('adopted');
    const owner = stored(OWNER_KEY);
    expect(Object.keys(owner).sort()).toEqual([
      'epoch',
      'generation',
      'role',
      'sessionId',
      'userId',
    ]);
    expect(owner.generation).toBeNull(); // no logout yet, and a sign-in records none
    expect(isSessionId(owner.epoch)).toBe(true);
    expect(stored(EPOCH_KEY)).toEqual({ intent: owner.epoch, owner: owner.epoch });
    expect(store.read()).toEqual(owner);
    expect(Object.keys(localStorage).sort()).toEqual([EPOCH_KEY, OWNER_KEY]);
  });

  it('a new intention supersedes older ones and leaves the owner valid', () => {
    adopt();
    const owner = store.read();
    const first = store.beginIntent()!;
    expect(store.intentState(first)).toBe('current');
    const second = store.beginIntent()!;
    expect(second).not.toBe(first);
    expect(store.intentState(first)).toBe('superseded');
    expect(store.read()).toEqual(owner);
  });

  it('an obsolete operation cannot make itself the owner, whatever it writes later', () => {
    const older = store.beginIntent()!;
    const newer = store.beginIntent()!;
    expect(store.adopt(OTHER, user, newer)).toBe('adopted');
    expect(store.adopt(SID, user, older)).toBe('superseded');
    expect(store.read()?.sessionId).toBe(OTHER);
  });

  it('an intention recorded between the two writes withdraws the record', () => {
    const intent = store.beginIntent()!;
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      write.call(this, key, value);
      if (key === OWNER_KEY) {
        write.call(this, EPOCH_KEY, JSON.stringify({ intent: STAMP, owner: null }));
      }
    });
    expect(store.adopt(SID, user, intent)).toBe('superseded');
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(stored(EPOCH_KEY)).toEqual({ intent: STAMP, owner: null }); // the newer one stands
  });

  it('a read-back that does not match prevents adoption', () => {
    const intent = store.beginIntent()!;
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      // The owner write silently stores something else.
      write.call(this, key, key === OWNER_KEY ? '{"sessionId":"x"}' : value);
    });
    expect(store.adopt(SID, user, intent)).toBe('failed');
    expect(store.read()).toBeNull();
  });

  it('refuses to adopt a malformed id or a session that is to be logged out', () => {
    expect(adopt('session-1')).toBe('failed');
    store.recordLogoutIntent(SID);
    expect(adopt()).toBe('failed');
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  it.each([
    ['not JSON', 'x{'],
    ['null', 'null'],
    ['a missing field', JSON.stringify({ sessionId: SID, userId: 'u1', epoch: STAMP })],
    ['an extra field', JSON.stringify({ ...record, accessToken: 'x' })],
    ['a non-canonical id', JSON.stringify({ ...record, sessionId: 'S1' })],
    ['an empty user', JSON.stringify({ ...record, userId: '' })],
    ['an unknown role', JSON.stringify({ ...record, role: 'STAFF' })],
    ['a numeric stamp', JSON.stringify({ ...record, epoch: 1 })],
    ['a numeric generation', JSON.stringify({ ...record, generation: 1 })],
    ['another stamp', JSON.stringify({ ...record, epoch: OTHER })],
  ])('rejects an owner record that is %s', (_label, raw) => {
    localStorage.setItem(EPOCH_KEY, JSON.stringify(marker));
    localStorage.setItem(OWNER_KEY, raw);
    expect(store.read()).toBeNull();
  });

  it.each(['1', 'x{', '{"intent":"a","owner":null}'])(
    'accepts no owner under the malformed marker %s, and a new intention replaces it',
    (raw) => {
      localStorage.setItem(OWNER_KEY, JSON.stringify(record));
      localStorage.setItem(EPOCH_KEY, raw);
      expect(store.read()).toBeNull();
      expect(store.intent()).toBeUndefined();
      const intent = store.beginIntent()!;
      expect(stored(EPOCH_KEY)).toEqual({ intent, owner: null });
      expect(store.read()).toBeNull();
    },
  );

  it.each([OWNER_KEY, EPOCH_KEY, LOGOUT_KEY_PREFIX])(
    'a failed read of %s is never taken as "nothing there"',
    (prefix) => {
      adopt();
      const intent = store.intent()!;
      failReads(prefix);
      expect(store.read()).toBeNull();
      if (prefix === LOGOUT_KEY_PREFIX) {
        expect(store.hasLogoutIntent(SID)).toBe(true);
        expect(store.adopt(OTHER, user, intent)).toBe('failed');
      } else {
        expect(store.isReadable()).toBe(false);
      }
      if (prefix === EPOCH_KEY) {
        expect(store.intentState(intent)).toBe('unreadable');
        expect(store.beginIntent()).toBeNull();
        expect(store.adopt(OTHER, user, intent)).toBe('failed');
      }
      if (prefix === OWNER_KEY) {
        expect(store.release(SID)).toBe(false);
      }
    },
  );

  it('a logout intention blocks the owner, whatever it holds', () => {
    adopt();
    localStorage.setItem(LOGOUT_KEY_PREFIX + SID, 'garbage');
    expect(store.read()).toBeNull();
    expect(store.hasLogoutIntent(SID)).toBe(true);
    expect(store.pendingLogouts()).toEqual([SID]);
  });

  it('records an intention once: repeating it rewrites nothing', () => {
    store.recordLogoutIntent(SID);
    const first = localStorage.getItem(LOGOUT_KEY_PREFIX + SID);
    const write = vi.spyOn(Storage.prototype, 'setItem');
    expect(store.recordLogoutIntent(SID)).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).toBe(first);
  });

  it('release() never touches another session', () => {
    adopt();
    expect(store.release(OTHER)).toBe(true);
    expect(store.read()?.sessionId).toBe(SID);
    expect(store.release(SID)).toBe(true);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(stored(EPOCH_KEY).owner).toBeNull();
  });

  it('release() succeeds with either write and reports when both fail', () => {
    adopt();
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    expect(store.release(SID)).toBe(true); // the marker no longer accepts the record
    expect(store.read()).toBeNull();
    remove.mockRestore();

    adopt(OTHER);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    expect(store.release(OTHER)).toBe(false);
  });

  it('confirming removes the owner first and cannot resurrect it, even replayed', () => {
    adopt();
    const stale = localStorage.getItem(OWNER_KEY)!;
    store.recordLogoutIntent(SID);
    store.confirmLogout(SID);
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).toBeNull();
    expect(store.read()).toBeNull();
    localStorage.setItem(OWNER_KEY, stale); // an obsolete record written back
    expect(store.read()).toBeNull();
  });

  it('keeps the intention when the owner record cannot be removed', () => {
    adopt();
    store.recordLogoutIntent(SID);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    store.confirmLogout(SID);
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toBeNull();
    expect(store.read()).toBeNull();
  });

  it('keeps the intention when the owner record cannot be read', () => {
    adopt();
    store.recordLogoutIntent(SID);
    failReads(OWNER_KEY);
    store.confirmLogout(SID);
    vi.restoreAllMocks();
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toBeNull();
  });

  it('confirming one session leaves another owner and its intentions alone', () => {
    adopt();
    store.recordLogoutIntent(OTHER);
    store.recordLogoutIntent(STAMP);
    store.confirmLogout(OTHER);
    expect(store.read()?.sessionId).toBe(SID);
    expect(store.pendingLogouts()).toEqual([STAMP]);
  });

  it('holds an intention in the tab when it cannot be written', () => {
    const intent = store.beginIntent()!;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(store.recordLogoutIntent(SID)).toBe(false);
    expect(store.hasLogoutIntent(SID)).toBe(true);
    expect(store.pendingLogouts()).toEqual([SID]);
    expect(store.isAvailable()).toBe(false);
    expect(store.adopt(OTHER, user, intent)).toBe('failed');
  });

  it('probes storage with a key of its own and removes only that one', () => {
    const foreign = PROBE_KEY_PREFIX + 'another-tab';
    localStorage.setItem(foreign, 'theirs');
    const written: string[] = [];
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      written.push(key);
      write.call(this, key, value);
    });
    expect(store.isAvailable()).toBe(true);
    expect(store.isAvailable()).toBe(true);
    expect(new Set(written).size).toBe(2);
    expect(Object.keys(localStorage)).toEqual([foreign]);
  });

  describe('logout generation (CP3-R1b.3b-R2)', () => {
    it('a sign-in never writes it, so initialization cannot overwrite a recorded logout', () => {
      const write = vi.spyOn(Storage.prototype, 'setItem');
      expect(adopt()).toBe('adopted');
      store.release(SID);
      expect(write.mock.calls.map(([key]) => key)).not.toContain(GENERATION_KEY);

      // A sign-in that started before the first logout ever.
      const generation = store.logoutGeneration()!;
      const intent = store.beginIntent()!;
      expect(store.advanceLogoutGeneration(null)).toBe(true);
      const barrier = localStorage.getItem(GENERATION_KEY);
      expect(store.adopt(SID, user, intent, generation)).toBe('superseded');
      expect(localStorage.getItem(GENERATION_KEY)).toBe(barrier);
      expect(store.read()).toBeNull();
    });

    it('rejects a record from an earlier generation even if every other check would pass', () => {
      adopt();
      const owner = localStorage.getItem(OWNER_KEY)!;
      const written = localStorage.getItem(EPOCH_KEY)!;
      store.advanceLogoutGeneration(null);
      expect(store.read()).toBeNull();
      expect(store.supersededOwner()).toBe(SID);
      localStorage.setItem(OWNER_KEY, owner); // both obsolete values written back
      localStorage.setItem(EPOCH_KEY, written);
      expect(store.read()).toBeNull();
    });

    it('is a new random value each time, and only a later sign-in can use it', () => {
      store.advanceLogoutGeneration(null);
      const first = store.logoutGeneration()!;
      store.advanceLogoutGeneration(null);
      expect(store.logoutGeneration()).not.toBe(first);
      expect(store.adopt(SID, user, store.beginIntent()!, first)).toBe('superseded');
      expect(adopt()).toBe('adopted');
      expect(store.read()?.generation).toBe(store.logoutGeneration());
      expect(store.supersededOwner()).toBeNull();
    });

    it('keeps the one already accepted session that a logout did not name', () => {
      adopt(OTHER);
      store.advanceLogoutGeneration(OTHER);
      expect(store.read()?.sessionId).toBe(OTHER);
      expect(store.supersededOwner()).toBeNull();
      store.advanceLogoutGeneration(null);
      expect(store.read()).toBeNull();
    });

    it.each(['1', 'x{', JSON.stringify({ id: 'a', keep: null }), JSON.stringify({ id: STAMP })])(
      'accepts and adopts nothing under the malformed value %s, until a logout replaces it',
      (raw) => {
        adopt();
        const intent = store.intent()!;
        localStorage.setItem(GENERATION_KEY, raw);
        expect(store.read()).toBeNull();
        expect(store.logoutGeneration()).toBeUndefined();
        expect(store.adopt(OTHER, user, intent)).toBe('failed');
        expect(store.adopt(OTHER, user, intent, null)).toBe('failed');
        expect(store.advanceLogoutGeneration(null)).toBe(true);
        expect(store.logoutGeneration()).toBeDefined();
      },
    );

    it('accepts and adopts nothing while it cannot be read', () => {
      adopt();
      const intent = store.intent()!;
      failReads(GENERATION_KEY);
      expect(store.read()).toBeNull();
      expect(store.isReadable()).toBe(false);
      expect(store.adopt(OTHER, user, intent)).toBe('failed');
    });

    it('reports a logout generation that could not be written', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
      expect(store.advanceLogoutGeneration(null)).toBe(false);
      expect(store.logoutGeneration()).toBeNull();
    });
  });

  describe('ownership changes and cleanup (CP3-R1b.3b-R2)', () => {
    it('releasing records no new intention, so it supersedes no sign-in', () => {
      adopt();
      const intent = store.beginIntent()!;
      expect(store.release(SID)).toBe(true);
      expect(store.intentState(intent)).toBe('current');
      expect(store.adopt(OTHER, user, intent)).toBe('adopted');
    });

    it('a logout during the marker write is caught by the adoption itself', () => {
      const intent = store.beginIntent()!;
      const write = Storage.prototype.setItem;
      let ran = false;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (!ran && key === EPOCH_KEY) {
          ran = true;
          store.advanceLogoutGeneration(null);
        }
        write.call(this, key, value);
      });
      expect(store.adopt(SID, user, intent, null)).toBe('superseded');
      expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    });

    it('withdrawing a refused adoption leaves a newer record in place', () => {
      const intent = store.beginIntent()!;
      const newer = JSON.stringify({ ...record, sessionId: OTHER });
      const write = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        write.call(this, key, value);
        if (key === OWNER_KEY) {
          write.call(this, OWNER_KEY, newer);
          write.call(this, EPOCH_KEY, JSON.stringify(marker));
        }
      });
      expect(store.adopt(SID, user, intent)).toBe('superseded');
      expect(localStorage.getItem(OWNER_KEY)).toBe(newer);
    });
  });
});

describe('SessionOwnerStore, confirmations (CP3-R1c-R1)', () => {
  let store: SessionOwnerStore;
  const key = 'bb.auth.logout.' + SID;

  beforeEach(() => {
    localStorage.clear();
    store = TestBed.inject(SessionOwnerStore);
  });
  afterEach(() => vi.restoreAllMocks());

  it('says whether the clean-up is complete, and keeps the confirmation when it is not', () => {
    store.recordLogoutIntent(SID);
    const removal = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(store.confirmLogout(SID)).toBe(false);
    expect(store.hasLogoutIntent(SID)).toBe(true);
    expect(store.isLogoutConfirmed(SID)).toBe(true);
    removal.mockRestore();
    expect(store.confirmLogout(SID)).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
    expect(store.isLogoutConfirmed(SID)).toBe(false);
  });

  it('believes a stored confirmation only for the session it names', () => {
    localStorage.setItem(key, JSON.stringify({ sessionId: OTHER, confirmed: true }));
    expect(store.isLogoutConfirmed(SID)).toBe(false);
    localStorage.setItem(key, JSON.stringify({ confirmed: true }));
    expect(store.isLogoutConfirmed(SID)).toBe(false);
    localStorage.setItem(key, JSON.stringify({ sessionId: SID, confirmed: true }));
    expect(store.isLogoutConfirmed(SID)).toBe(true);
  });
});
