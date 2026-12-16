import { HttpClient } from '@angular/common/http';
import { Provider, inject } from '@angular/core';
import { firstValueFrom, fromEvent, takeUntil } from 'rxjs';
import { ApiConfiguration } from '../api/generated/api-configuration';
import { refresh } from '../api/generated/functions';
import { REFRESH_TRANSPORT, RefreshTransport } from './refresh-transport';

/**
 * Tests only: sends the refresh through `HttpClient`, so `HttpTestingController` can answer it
 * (`expectOne('/api/v1/auth/refresh')`). The app uses the keepalive `fetch` transport.
 */
export function provideHttpClientRefreshTransport(): Provider {
  return {
    provide: REFRESH_TRANSPORT,
    useFactory: (): RefreshTransport => {
      const http = inject(HttpClient);
      const rootUrl = inject(ApiConfiguration).rootUrl;
      return async (csrfToken, sessionId, signal) => {
        const params = { 'X-CSRF-Token': csrfToken, 'X-Session-Id': sessionId };
        const sent = refresh(http, rootUrl, params);
        const request = signal ? sent.pipe(takeUntil(fromEvent(signal, 'abort'))) : sent;
        return (await firstValueFrom(request)).body;
      };
    },
  };
}

/** Tests only: canonical session ids. */
export const SID = '11111111-1111-4111-8111-111111111111';
export const OTHER_SID = '22222222-2222-4222-8222-222222222222';
export const THIRD_SID = '33333333-3333-4333-8333-333333333333';

/**
 * Tests only: a stand-in for `navigator.locks`, which jsdom lacks. One holder per name, in request
 * order; uncontended work starts synchronously. `ifAvailable` and `signal` are honoured: aborting
 * withdraws a waiter and does nothing to a holder.
 */
export function installLocks() {
  type Callback = (lock: { name: string } | null) => Promise<unknown>;
  const queues = new Map<string, (() => Promise<unknown>)[]>();
  const holding = new Set<string>();
  const pump = async (name: string): Promise<void> => {
    if (holding.has(name)) return;
    const next = queues.get(name)?.shift();
    if (!next) return;
    holding.add(name);
    try {
      await next();
    } catch {
      // The caller's promise carries the failure.
    }
    holding.delete(name);
    void pump(name);
  };
  const request = (name: string, second: Callback | LockOptions, third?: Callback) => {
    const callback = typeof second === 'function' ? second : third!;
    const ifAvailable = typeof second !== 'function' && second.ifAvailable === true;
    if (ifAvailable && (holding.has(name) || queues.get(name)?.length)) {
      return callback(null);
    }
    const signal = typeof second !== 'function' ? second.signal : undefined;
    return new Promise((resolve, reject) => {
      const aborted = () => new DOMException('The lock request was aborted.', 'AbortError');
      if (signal?.aborted) {
        reject(aborted());
        return;
      }
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      const run = () => {
        signal?.removeEventListener('abort', withdraw);
        return callback({ name }).then(resolve, reject);
      };
      const withdraw = () => {
        queue.splice(queue.indexOf(run), 1);
        reject(aborted());
      };
      signal?.addEventListener('abort', withdraw);
      queue.push(run);
      void pump(name);
    });
  };
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: { request },
    configurable: true,
  });
  return {
    /** Another tab takes the lock (by default the authentication lock) until `release()`. */
    hold(name = 'bb-auth-refresh') {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      void request(name, () => released);
      return { release };
    },
    held: (name = 'bb-auth-refresh') => holding.has(name),
    uninstall() {
      Reflect.deleteProperty(globalThis.navigator, 'locks');
    },
  };
}
