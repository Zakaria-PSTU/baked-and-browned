import { webLocksAvailable, withCrossTabLock } from './cross-tab-lock';

describe('cross-tab lock without Web Locks (ADR-0038 section 11)', () => {
  beforeEach(() => Reflect.deleteProperty(navigator, 'locks'));

  it('reports the capability missing and never runs the work unguarded', async () => {
    const work = vi.fn(async () => 'ok');
    expect(webLocksAvailable()).toBe(false);
    await expect(withCrossTabLock('x', work)).rejects.toThrow('Web Locks');
    expect(work).not.toHaveBeenCalled();
  });
});
