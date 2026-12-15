import { TestBed } from '@angular/core/testing';
import { RECOVERY_BUDGET_MS } from './uncertain-session-marker';
import {
  UNCERTAIN_SESSION_KEY,
  UncertainRecord,
  UncertainSessionMarker,
  decideRecovery,
} from './uncertain-session-marker';

const stored = (): unknown => JSON.parse(localStorage.getItem(UNCERTAIN_SESSION_KEY) ?? 'null');

/** 8C.1 R2 (F01): the record that says "a request that creates or ends a session is in doubt". */
describe('UncertainSessionMarker', () => {
  let marker: UncertainSessionMarker;
  let xsrf: string | null;
  const readXsrf = () => xsrf;

  /** Resolves `true` if `promise` settled within `ms` of fake time. */
  async function settlesWithin(promise: Promise<void>, ms: number): Promise<boolean> {
    let settled = false;
    void promise.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(ms);
    return settled;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T06:00:00Z'));
    localStorage.clear();
    xsrf = null;
    marker = TestBed.inject(UncertainSessionMarker);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('what is stored', () => {
    it('is exactly {id, ts, kind, xsrf, phase}: no token, password, code or user', () => {
      const id = marker.begin('login', 'csrf-1');
      const record = stored() as Record<string, unknown>;
      expect(Object.keys(record).sort()).toEqual(['id', 'kind', 'phase', 'ts', 'xsrf']);
      expect(record).toEqual({
        id,
        ts: Date.now(),
        kind: 'login',
        xsrf: 'csrf-1',
        phase: 'sent',
      });
    });

    it('stores a null cookie as null (nothing was in the jar)', () => {
      marker.begin('verify', null);
      expect(stored()).toMatchObject({ kind: 'verify', xsrf: null });
    });

    it('gives every record its own id', () => {
      const first = marker.begin('login', null);
      const second = marker.begin('login', null);
      expect(second).not.toBe(first);
    });
  });

  describe('ownership: a writer only ever touches its own record', () => {
    it('resolve() removes the record of the id it was given', () => {
      const id = marker.begin('login', null);
      marker.resolve(id);
      expect(marker.isSet()).toBe(false);
      expect(localStorage.getItem(UNCERTAIN_SESSION_KEY)).toBeNull();
    });

    it("resolve() leaves a newer writer's record alone", () => {
      const older = marker.begin('login', null);
      const newer = marker.begin('cleanup', 'csrf-1');
      marker.resolve(older);
      expect(marker.read()?.id).toBe(newer);
    });

    it('fail() marks only its own record as answered; a newer record is left alone', () => {
      const older = marker.begin('login', null);
      const newer = marker.begin('logout', 'csrf-1');
      marker.fail(older);
      expect(marker.read()).toMatchObject({ id: newer, phase: 'sent' });
      marker.fail(newer);
      expect(marker.read()).toMatchObject({ id: newer, phase: 'failed', kind: 'logout' });
    });
  });

  describe('reading what an earlier page (or release) wrote', () => {
    it('a record from R1, {"ts": n}, is unresolved: any cookie it left must be ended', () => {
      localStorage.setItem(UNCERTAIN_SESSION_KEY, '{"ts":1}');
      const record = marker.read();
      expect(record).toMatchObject({ id: 'legacy', ts: 1, kind: 'cleanup', phase: 'failed' });
      expect(record?.xsrf).toBeUndefined();
      expect(decideRecovery(record as UncertainRecord, 'any-cookie')).toBe('end');
    });

    it.each(['not json', '"a string"', 'null', '[]', '{"ts":"x"}', '{}'])(
      'an unreadable value (%s) still counts as set: it fails closed, not open',
      (raw) => {
        localStorage.setItem(UNCERTAIN_SESSION_KEY, raw);
        expect(marker.isSet()).toBe(true);
        expect(decideRecovery(marker.read() as UncertainRecord, 'cookie')).toBe('end');
      },
    );

    it('an unknown kind or phase is read as the safe reading, never as resolved', () => {
      localStorage.setItem(
        UNCERTAIN_SESSION_KEY,
        JSON.stringify({ id: 'x', ts: 5, kind: 'login', xsrf: null, phase: 'bogus' }),
      );
      expect(marker.read()).toMatchObject({ kind: 'login', phase: 'failed' });
    });

    it('with storage blocked the record lives in memory for this tab only', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      const id = marker.begin('login', 'csrf-1');
      expect(marker.isSet()).toBe(true);
      expect(localStorage.getItem(UNCERTAIN_SESSION_KEY)).toBeNull();
      marker.resolve(id);
      expect(marker.isSet()).toBe(false);
    });
  });

  describe('decideRecovery: judged by the CSRF cookie alone', () => {
    const record = (kind: UncertainRecord['kind'], xsrf: string | null): UncertainRecord => ({
      id: 'r',
      ts: 0,
      kind,
      xsrf,
      phase: 'sent',
    });

    it('no cookie: nothing is left to end, whatever the record says', () => {
      for (const kind of ['login', 'verify', 'logout', 'cleanup'] as const) {
        expect(decideRecovery(record(kind, 'c1'), null)).toBe('resolve');
      }
    });

    it.each(['login', 'verify'] as const)(
      'a creating request (%s): the cookie it started from means nothing landed',
      (kind) => {
        expect(decideRecovery(record(kind, 'c1'), 'c1')).toBe('resolve');
      },
    );

    it.each(['login', 'verify'] as const)(
      'a creating request (%s): a different cookie is a session nobody owns',
      (kind) => {
        expect(decideRecovery(record(kind, null), 'landed')).toBe('end');
        expect(decideRecovery(record(kind, 'c1'), 'landed')).toBe('end');
      },
    );

    it.each(['logout', 'cleanup'] as const)(
      'an ending request (%s): the cookie it targeted is still live, so end it',
      (kind) => {
        expect(decideRecovery(record(kind, 'c1'), 'c1')).toBe('end');
      },
    );

    it.each(['logout', 'cleanup'] as const)(
      "an ending request (%s): a different cookie is a newer writer's session and is never ended",
      (kind) => {
        expect(decideRecovery(record(kind, 'c1'), 'c2')).toBe('resolve');
      },
    );
  });

  describe('awaitLanding: a bounded wait that never decides anything', () => {
    it('does not wait for a request that was already answered', async () => {
      const id = marker.begin('cleanup', 'c1');
      marker.fail(id);
      xsrf = 'c1';
      expect(await settlesWithin(marker.awaitLanding(marker.read()!, readXsrf), 0)).toBe(true);
    });

    it('does not wait for a record from R1 (no cookie to compare with)', async () => {
      localStorage.setItem(UNCERTAIN_SESSION_KEY, '{"ts":1}');
      expect(await settlesWithin(marker.awaitLanding(marker.read()!, readXsrf), 0)).toBe(true);
    });

    it('waits while the cookie is the one at the time of sending, then stops when it changes', async () => {
      marker.begin('login', null);
      const waiting = marker.awaitLanding(marker.read()!, readXsrf);
      expect(await settlesWithin(waiting, 1000)).toBe(false);
      xsrf = 'landed';
      expect(await settlesWithin(waiting, 100)).toBe(true);
    });

    it('waits at most the recovery budget, counted from when the request was sent', async () => {
      marker.begin('login', null);
      await vi.advanceTimersByTimeAsync(3000); // the page took 3 s to come back
      const waiting = marker.awaitLanding(marker.read()!, readXsrf);
      expect(await settlesWithin(waiting, RECOVERY_BUDGET_MS - 3000 - 100)).toBe(false);
      expect(await settlesWithin(waiting, 100)).toBe(true);
    });

    it('a record already older than the budget is not waited for at all', async () => {
      marker.begin('login', null, Date.now() - RECOVERY_BUDGET_MS - 1);
      expect(await settlesWithin(marker.awaitLanding(marker.read()!, readXsrf), 0)).toBe(true);
    });

    it('a timestamp from the future still waits at most one budget', async () => {
      marker.begin('login', null, Date.now() + 3_600_000);
      const waiting = marker.awaitLanding(marker.read()!, readXsrf);
      expect(await settlesWithin(waiting, RECOVERY_BUDGET_MS - 100)).toBe(false);
      expect(await settlesWithin(waiting, 100)).toBe(true);
    });

    it('stops early when the record is resolved or replaced by someone else', async () => {
      const id = marker.begin('login', null);
      const waiting = marker.awaitLanding(marker.read()!, readXsrf);
      expect(await settlesWithin(waiting, 500)).toBe(false);
      marker.resolve(id);
      expect(await settlesWithin(waiting, 100)).toBe(true);
    });

    it('running out of budget resolves nothing: the record stays for the caller to judge', async () => {
      marker.begin('login', null);
      await settlesWithin(marker.awaitLanding(marker.read()!, readXsrf), RECOVERY_BUDGET_MS + 100);
      expect(marker.isSet()).toBe(true);
    });
  });
});
