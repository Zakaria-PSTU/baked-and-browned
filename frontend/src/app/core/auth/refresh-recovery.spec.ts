import { TestBed } from '@angular/core/testing';
import { IN_FLIGHT_KEY_PREFIX, RefreshRecovery, inFlightKey } from './refresh-recovery';

describe('RefreshRecovery (fail-closed, V36)', () => {
  let recovery: RefreshRecovery;

  beforeEach(() => {
    localStorage.clear();
    recovery = TestBed.inject(RefreshRecovery);
  });
  afterEach(() => localStorage.clear());

  it('has no marker by default', () => {
    expect(recovery.isInterrupted('s1')).toBe(false);
  });

  it('a marker is per session and uses the v3 key', () => {
    recovery.markInFlight('s1');
    expect(localStorage.getItem(IN_FLIGHT_KEY_PREFIX + 's1')).not.toBeNull();
    expect(recovery.isInterrupted('s1')).toBe(true);
    expect(recovery.isInterrupted('s2')).toBe(false);
  });

  it('clearInFlight removes only that session marker', () => {
    recovery.markInFlight('s1');
    recovery.markInFlight('s2');
    recovery.clearInFlight('s1');
    expect(recovery.isInterrupted('s1')).toBe(false);
    expect(recovery.isInterrupted('s2')).toBe(true);
  });

  it('elapsed time never clears a marker, and a next page sees it', () => {
    recovery.markInFlight('s1', Date.now() - 3_600_000);
    expect(recovery.isInterrupted('s1')).toBe(true);
    expect(TestBed.inject(RefreshRecovery).isInterrupted('s1')).toBe(true);
  });

  it('ignores and removes a malformed marker', () => {
    localStorage.setItem(inFlightKey('s1'), '{"ts":"soon"}');
    expect(recovery.isInterrupted('s1')).toBe(false);
    expect(localStorage.getItem(inFlightKey('s1'))).toBeNull();
  });

  it('ignores the superseded v2 marker', () => {
    localStorage.setItem(
      'bb.auth.refresh-in-flight.v2',
      JSON.stringify({ ts: Date.now(), xsrf: 'x' }),
    );
    expect(recovery.isInterrupted('s1')).toBe(false);
  });

  it('storage failures never throw', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => recovery.markInFlight('s1')).not.toThrow();
    vi.restoreAllMocks();
  });
});
