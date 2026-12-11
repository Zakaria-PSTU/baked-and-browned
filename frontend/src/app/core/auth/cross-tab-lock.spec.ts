import { TabMutex, withCrossTabLock } from './cross-tab-lock';

const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('TabMutex (the fallback where Web Locks are unavailable)', () => {
  beforeEach(() => Reflect.deleteProperty(navigator, 'locks'));

  it('starts uncontended work synchronously, like unguarded work', () => {
    const mutex = new TabMutex();
    let started = false;
    void mutex.run(async () => {
      started = true;
    });
    expect(started).toBe(true);
  });

  it('runs contended work strictly one after another, in order', async () => {
    const mutex = new TabMutex();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const first = mutex.run(async () => {
      events.push('first:start');
      await new Promise<void>((resolve) => (releaseFirst = resolve));
      events.push('first:end');
    });
    const second = mutex.run(async () => {
      events.push('second:start');
    });
    const third = mutex.run(async () => {
      events.push('third:start');
    });
    await tick();
    expect(events).toEqual(['first:start']);

    releaseFirst();
    await Promise.all([first, second, third]);
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'third:start']);
  });

  it('is released when the work fails, and the failure reaches only its own caller', async () => {
    const mutex = new TabMutex();
    const failing = mutex.run(async () => {
      throw new Error('boom');
    });
    const next = mutex.run(async () => 'ok');
    await expect(failing).rejects.toThrow('boom');
    expect(await next).toBe('ok');
  });

  it('is released when the work throws before returning a promise', async () => {
    const mutex = new TabMutex();
    await expect(
      mutex.run((() => {
        throw new Error('sync');
      }) as () => Promise<never>),
    ).rejects.toThrow('sync');
    expect(await mutex.run(async () => 'ok')).toBe('ok');
  });

  it('withCrossTabLock uses the tab mutex when given one and Web Locks are missing', async () => {
    const mutex = new TabMutex();
    const events: string[] = [];
    let release!: () => void;
    const a = withCrossTabLock(
      'x',
      async () => {
        events.push('a');
        await new Promise<void>((resolve) => (release = resolve));
      },
      mutex,
    );
    const b = withCrossTabLock('x', async () => void events.push('b'), mutex);
    await tick();
    expect(events).toEqual(['a']);
    release();
    await Promise.all([a, b]);
    expect(events).toEqual(['a', 'b']);
  });
});
