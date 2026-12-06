import { daysBetween, dhakaInstant } from './dhaka-input';

describe('dhakaInstant', () => {
  it('reads a date and time as Dhaka (UTC+6)', () => {
    expect(dhakaInstant('2026-12-01', '10:00')?.toISOString()).toBe('2026-12-01T04:00:00.000Z');
  });

  it('crosses the UTC date line at the Dhaka day boundary', () => {
    // Dhaka midnight is 18:00 UTC the day before.
    expect(dhakaInstant('2026-12-01', '00:00')?.toISOString()).toBe('2026-11-30T18:00:00.000Z');
    expect(dhakaInstant('2026-12-01', '23:59')?.toISOString()).toBe('2026-12-01T17:59:00.000Z');
  });

  it('refuses dates and times that are not real', () => {
    expect(dhakaInstant('2026-02-31', '10:00')).toBeNull();
    expect(dhakaInstant('2026-13-01', '10:00')).toBeNull();
    expect(dhakaInstant('2026-12-01', '24:00')).toBeNull();
    expect(dhakaInstant('2026-12-01', '9:00')).toBeNull();
    expect(dhakaInstant('', '10:00')).toBeNull();
  });
});

describe('daysBetween', () => {
  it('counts whole Dhaka days, inclusive range ends included', () => {
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(0);
    expect(daysBetween('2026-12-01', '2027-02-01')).toBe(62);
    expect(daysBetween('2026-12-02', '2026-12-01')).toBe(-1);
    expect(daysBetween('2026-12-01', 'nope')).toBeNull();
  });
});
