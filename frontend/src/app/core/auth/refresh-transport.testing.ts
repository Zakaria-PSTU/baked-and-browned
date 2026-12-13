import { HttpClient } from '@angular/common/http';
import { Provider, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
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
      return async (csrfToken, sessionId) => {
        const params = { 'X-CSRF-Token': csrfToken, 'X-Session-Id': sessionId };
        return (await firstValueFrom(refresh(http, rootUrl, params))).body;
      };
    },
  };
}

/** Tests only: canonical session ids. */
export const SID = '11111111-1111-4111-8111-111111111111';
export const OTHER_SID = '22222222-2222-4222-8222-222222222222';
export const THIRD_SID = '33333333-3333-4333-8333-333333333333';

/**
 * Tests only: a FIFO stand-in for `navigator.locks`, which jsdom lacks. One holder at a time, in
 * request order; uncontended work starts synchronously.
 */
export function installLocks() {
  const queue: { run: () => Promise<unknown> }[] = [];
  let holding = false;
  const pump = async (): Promise<void> => {
    if (holding) return;
    const next = queue.shift();
    if (!next) return;
    holding = true;
    try {
      await next.run();
    } catch {
      // The caller's promise carries the failure.
    }
    holding = false;
    void pump();
  };
  const request = (_name: string, callback: () => Promise<unknown>) =>
    new Promise((resolve, reject) => {
      queue.push({ run: () => callback().then(resolve, reject) });
      void pump();
    });
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: { request },
    configurable: true,
  });
  return {
    /** Another tab takes the lock until `release()`. */
    hold() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      void request('bb-auth-refresh', () => released);
      return { release };
    },
    held: () => holding,
    uninstall() {
      Reflect.deleteProperty(globalThis.navigator, 'locks');
    },
  };
}
