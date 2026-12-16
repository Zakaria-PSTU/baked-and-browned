import { unlessHeldElsewhere, webLocksAvailable, withCrossTabLock } from './cross-tab-lock';
import { installLocks } from './refresh-transport.testing';

describe('cross-tab lock without Web Locks (ADR-0038 section 11)', () => {
  beforeEach(() => Reflect.deleteProperty(navigator, 'locks'));

  it('reports the capability missing and never runs the work unguarded', async () => {
    const work = vi.fn(async () => 'ok');
    expect(webLocksAvailable()).toBe(false);
    await expect(withCrossTabLock('x', work)).rejects.toThrow('Web Locks');
    expect(work).not.toHaveBeenCalled();
  });
});

describe('unlessHeldElsewhere', () => {
  afterEach(() => Reflect.deleteProperty(navigator, 'locks'));

  it('runs the work when the lock is free and skips it when someone holds it', async () => {
    const locks = installLocks();
    expect(await unlessHeldElsewhere('x', async () => 'ran', 'busy')).toBe('ran');
    const holder = locks.hold('x');
    const work = vi.fn(async () => 'ran');
    expect(await unlessHeldElsewhere('x', work, 'busy')).toBe('busy');
    expect(work).not.toHaveBeenCalled();
    holder.release();
  });

  it('runs it where there are no Web Locks', async () => {
    expect(await unlessHeldElsewhere('x', async () => 'ran', 'busy')).toBe('ran');
  });
});
