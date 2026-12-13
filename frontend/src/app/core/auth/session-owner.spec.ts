import { TestBed } from '@angular/core/testing';
import {
  EPOCH_KEY,
  LOGOUT_KEY_PREFIX,
  OWNER_KEY,
  SessionOwnerStore,
  isSessionId,
} from './session-owner';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const user = { id: 'u1', fullName: 'Nusrat', phone: '+8801712345678', role: 'CUSTOMER' as const };
const record = { sessionId: SID, userId: 'u1', role: 'CUSTOMER', epoch: 1 };

describe('SessionOwnerStore (ADR-0038)', () => {
  let store: SessionOwnerStore;

  beforeEach(() => {
    localStorage.clear();
    store = TestBed.inject(SessionOwnerStore);
  });

  afterEach(() => vi.restoreAllMocks());

  it('accepts only the canonical form of a session id', () => {
    expect(isSessionId(SID)).toBe(true);
    for (const bad of [SID.toUpperCase().replace(/1/g, 'A'), ` ${SID}`, `${SID}0`, 'x', '', 7]) {
      expect(isSessionId(bad)).toBe(false);
    }
  });

  it('stores exactly the non-secret owner fields, moving the epoch on', () => {
    expect(store.adopt(SID, user)).toBe(true);
    expect(JSON.parse(localStorage.getItem(OWNER_KEY)!)).toEqual(record);
    expect(localStorage.getItem(EPOCH_KEY)).toBe('1');
    expect(store.read()).toEqual(record);
    expect(Object.keys(localStorage).sort()).toEqual([EPOCH_KEY, OWNER_KEY]);
  });

  it('refuses to adopt a malformed id or a session that is to be logged out', () => {
    expect(store.adopt('session-1', user)).toBe(false);
    store.recordLogoutIntent(SID);
    expect(store.adopt(SID, user)).toBe(false);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  it.each([
    ['not JSON', 'x{'],
    ['null', 'null'],
    ['a missing field', JSON.stringify({ sessionId: SID, userId: 'u1', epoch: 1 })],
    ['an extra field', JSON.stringify({ ...record, accessToken: 'x' })],
    ['a non-canonical id', JSON.stringify({ ...record, sessionId: 'S1' })],
    ['an empty user', JSON.stringify({ ...record, userId: '' })],
    ['an unknown role', JSON.stringify({ ...record, role: 'STAFF' })],
    ['an earlier epoch', JSON.stringify({ ...record, epoch: 0 })],
    ['a later epoch', JSON.stringify({ ...record, epoch: 2 })],
  ])('rejects an owner record that is %s', (_label, raw) => {
    localStorage.setItem(EPOCH_KEY, '1');
    localStorage.setItem(OWNER_KEY, raw);
    expect(store.read()).toBeNull();
  });

  it('a logout intention blocks the owner, whatever it holds', () => {
    store.adopt(SID, user);
    localStorage.setItem(LOGOUT_KEY_PREFIX + SID, 'garbage');
    expect(store.read()).toBeNull();
    expect(store.hasLogoutIntent(SID)).toBe(true);
  });

  it('release() never touches another session', () => {
    store.adopt(SID, user);
    store.release(OTHER);
    expect(store.read()?.sessionId).toBe(SID);
    store.release(SID);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(localStorage.getItem(EPOCH_KEY)).toBe('2');
  });

  it('confirming removes the owner first and cannot resurrect it, even replayed', () => {
    store.adopt(SID, user);
    const stale = localStorage.getItem(OWNER_KEY)!;
    store.recordLogoutIntent(SID);
    store.confirmLogout(SID);
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).toBeNull();
    expect(store.read()).toBeNull();
    localStorage.setItem(OWNER_KEY, stale); // an obsolete record written back
    expect(store.read()).toBeNull();
  });

  it('keeps the intention when the owner record cannot be removed', () => {
    store.adopt(SID, user);
    store.recordLogoutIntent(SID);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    store.confirmLogout(SID);
    expect(localStorage.getItem(LOGOUT_KEY_PREFIX + SID)).not.toBeNull();
    expect(store.read()).toBeNull();
  });

  it('confirming one session leaves another owner and its intentions alone', () => {
    store.adopt(SID, user);
    store.recordLogoutIntent(OTHER);
    store.confirmLogout(OTHER);
    expect(store.read()?.sessionId).toBe(SID);
  });

  it('holds an intention in the tab when it cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(store.recordLogoutIntent(SID)).toBe(false);
    expect(store.hasLogoutIntent(SID)).toBe(true);
    expect(store.isAvailable()).toBe(false);
    expect(store.adopt(OTHER, user)).toBe(false);
  });
});
