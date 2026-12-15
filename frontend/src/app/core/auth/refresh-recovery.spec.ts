import { TestBed } from '@angular/core/testing';
import { IN_FLIGHT_KEY, RECOVERY_BUDGET_MS, RefreshRecovery } from './refresh-recovery';

describe('RefreshRecovery', () => {
  let recovery: RefreshRecovery;
  let xsrf: string | null;
  const readXsrf = () => xsrf;

  /** Resolves `true` if `promise` settled within `ms` of fake time. */
  async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
    let settled = false;
    void promise.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(ms);
    return settled;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T06:00:00Z'));
    localStorage.clear();
    xsrf = 'csrf-1';
    recovery = TestBed.inject(RefreshRecovery);
  });

  afterEach(() => vi.useRealTimers());

  it('does not wait without a marker', async () => {
    expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 0)).toBe(true);
  });

  it('writes and clears the marker', () => {
    recovery.markInFlight('csrf-1');
    expect(JSON.parse(localStorage.getItem(IN_FLIGHT_KEY) ?? 'null')).toEqual({
      ts: Date.now(),
      xsrf: 'csrf-1',
    });
    recovery.clearInFlight();
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBeNull();
  });

  it('waits until the CSRF cookie changes, then stops', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);

    expect(await settlesWithin(waiting, 1000)).toBe(false);
    xsrf = 'csrf-2';
    expect(await settlesWithin(waiting, 100)).toBe(true);
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull(); // the caller consumes it once still wanted
    recovery.consumeAwaited();
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBeNull();
  });

  it('keeps the marker while waiting, for a next page if this one is unloaded too', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);

    expect(await settlesWithin(waiting, 500)).toBe(false);
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull();
    // A "next page" started now waits for the same rotation, within the same budget.
    const nextPage = TestBed.inject(RefreshRecovery).awaitInterruptedRefresh(readXsrf);
    expect(await settlesWithin(nextPage, 500)).toBe(false);
    xsrf = 'csrf-2';
    expect(
      await settlesWithin(
        Promise.all([waiting, nextPage]).then(() => undefined),
        100,
      ),
    ).toBe(true);
  });

  it('reports unresolved, and keeps the marker, when the budget runs out with the cookie unchanged', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);

    expect(await settlesWithin(waiting, RECOVERY_BUDGET_MS - 1)).toBe(false);
    expect(await settlesWithin(waiting, 1)).toBe(true);
    expect(await waiting).toBe('unresolved');
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull();
  });

  it('reports clear, and removes the marker, when the cookie changes before the budget', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS - 100);
    xsrf = 'csrf-2';
    await vi.advanceTimersByTimeAsync(100);
    expect(await waiting).toBe('clear');
    recovery.consumeAwaited();
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBeNull();
  });

  it('reports unresolved at once for a marker already past the budget but younger than a request deadline', async () => {
    recovery.markInFlight('csrf-1', Date.now() - RECOVERY_BUDGET_MS - 1000);
    expect(await recovery.awaitInterruptedRefresh(readXsrf)).toBe('unresolved');
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull();
  });

  it('stays unresolved for every later page while the cookie is unchanged (no silent bypass by reload)', async () => {
    recovery.markInFlight('csrf-1', Date.now() - RECOVERY_BUDGET_MS - 1000);
    expect(await recovery.awaitInterruptedRefresh(readXsrf)).toBe('unresolved');
    expect(await TestBed.inject(RefreshRecovery).awaitInterruptedRefresh(readXsrf)).toBe(
      'unresolved',
    );
    xsrf = 'csrf-3'; // a new sign-in rotates the CSRF cookie
    expect(await recovery.awaitInterruptedRefresh(readXsrf)).toBe('clear');
  });

  it('counts the budget from when the refresh was sent', async () => {
    recovery.markInFlight('csrf-1', Date.now() - 4000);
    expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 1000)).toBe(true);
  });

  // V34. Intentional change: this test used to assert that a marker older than the request deadline is
  // ignored and removed. Elapsed time alone cannot show that the server did not rotate the token.
  it.each([5000, 5001, 14_999, 15_000, 15_001, 60_000, 86_400_000])(
    'a marker %i ms old with the cookie unchanged is unresolved at once, never cleared by age',
    async (age) => {
      recovery.markInFlight('csrf-1', Date.now() - age);
      const stored = localStorage.getItem(IN_FLIGHT_KEY);
      expect(await recovery.awaitInterruptedRefresh(readXsrf)).toBe('unresolved');
      expect(localStorage.getItem(IN_FLIGHT_KEY)).toBe(stored);
    },
  );

  it('a marker 4999 ms old waits one more millisecond, then is unresolved', async () => {
    recovery.markInFlight('csrf-1', Date.now() - 4999);
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waiting).toBe('unresolved');
  });

  it('a marker already past the budget does not wait again', async () => {
    recovery.markInFlight('csrf-1', Date.now() - 20_000);
    expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 0)).toBe(true);
  });

  it('a missing cookie is not proof of a stored rotation', async () => {
    recovery.markInFlight('csrf-1');
    xsrf = null;
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS);
    expect(await waiting).toBe('unresolved');
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull();
  });

  it('a cookie seen missing during the wait never counts as rotation, even when a new value then appears (CSRF bootstrap challenge)', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);
    await vi.advanceTimersByTimeAsync(500);
    xsrf = null; // cleared, then re-issued by an unrelated bootstrap
    await vi.advanceTimersByTimeAsync(500);
    xsrf = 'csrf-bootstrap';
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET_MS);
    expect(await waiting).toBe('unresolved');
    expect(localStorage.getItem(IN_FLIGHT_KEY)).not.toBeNull();
  });

  it('removes only the marker it read: a newer marker written meanwhile survives', async () => {
    recovery.markInFlight('csrf-1');
    const waiting = recovery.awaitInterruptedRefresh(readXsrf);
    await vi.advanceTimersByTimeAsync(300);
    recovery.markInFlight('csrf-9', Date.now() + 1);
    const newer = localStorage.getItem(IN_FLIGHT_KEY);
    xsrf = 'csrf-2';
    await vi.advanceTimersByTimeAsync(100);
    expect(await waiting).toBe('clear');
    recovery.consumeAwaited();
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBe(newer);
  });

  it('does not wait when the cookie already changed', async () => {
    recovery.markInFlight('csrf-1');
    xsrf = 'csrf-2';
    expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 0)).toBe(true);
  });

  it('waits at most one budget for a marker from the future', async () => {
    recovery.markInFlight('csrf-1', Date.now() + 3_600_000);
    expect(
      await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), RECOVERY_BUDGET_MS),
    ).toBe(true);
  });

  it('isPending() tells whether an interrupted refresh is still recorded, without waiting', () => {
    expect(recovery.isPending()).toBe(false);
    recovery.markInFlight('csrf-1');
    expect(recovery.isPending()).toBe(true);
    recovery.clearInFlight();
    expect(recovery.isPending()).toBe(false);
  });

  it('isPending() is false for a malformed marker, which it also discards', () => {
    localStorage.setItem(IN_FLIGHT_KEY, '{"ts":"soon"}');
    expect(recovery.isPending()).toBe(false);
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBeNull();
  });

  it('discards a malformed marker', async () => {
    localStorage.setItem(IN_FLIGHT_KEY, '{"ts":"soon"}');
    expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 0)).toBe(true);
    expect(localStorage.getItem(IN_FLIGHT_KEY)).toBeNull();
  });

  it('never throws when storage is unavailable', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      expect(() => recovery.markInFlight('csrf-1')).not.toThrow();
      expect(() => recovery.clearInFlight()).not.toThrow();
      expect(await settlesWithin(recovery.awaitInterruptedRefresh(readXsrf), 0)).toBe(true);
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});
