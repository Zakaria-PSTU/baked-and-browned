import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, of, switchMap, throwError } from 'rxjs';
import { ApiConfiguration } from '../api/generated/api-configuration';
import { AuthAttemptSupersededError } from './auth-attempt';
import { AuthLockTimeoutError, AuthQueueExpiredError } from './auth-deadlines';
import { AuthService } from './auth.service';
import { AuthSession } from './auth-session';

/**
 * Public auth operations: never send a bearer token, never refresh-and-retry them. `mfa/verify`
 * is one (ADR-0037 8C.1): its 401 means "wrong code", not "expired token", and refreshing and
 * replaying a one-time code would spend it twice. `csrf` is one too (ADR-0038): a refresh asks for
 * it, so making it wait for a refresh would deadlock.
 */
const PUBLIC_AUTH = /\/auth\/(login|register|refresh|logout|csrf|mfa\/verify)$/;

/**
 * Adds `Authorization: Bearer` to our own API calls (never to other origins) and recovers from
 * an expired access token:
 * - a token known to be expired is refreshed before the request is sent;
 * - a 401 for a request that carried a token triggers one refresh (shared by all concurrent
 *   requests, see {@link AuthService.refresh}) and one retry;
 * - if the refresh fails, the session is over: the user is sent to /login and comes back after.
 *
 * 8C.1 R1 (F03): a request belongs to the account that sent it. If, by the time its 401 arrives,
 * that session is gone or another account is signed in, the 401 is passed on as it is: it is never
 * replayed with someone else's token, and it neither clears the newer state nor redirects. The
 * same holds when the refresh it asked for is obsolete ({@link AuthAttemptSupersededError}).
 *
 * 8C.1 R2 (F02): "the same account" is not enough, because a user can sign out and back in as the
 * same account while a request is out. A request also belongs to the authentication lifecycle that
 * sent it ({@link AuthSession.generation}): a 401 that outlives it is passed on as it is, never
 * replayed with the newer session's token, and never clears the newer session or redirects.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const rootUrl = inject(ApiConfiguration).rootUrl;
  if (req.url === rootUrl + '/auth/logout') {
    // Lets the browser finish a logout if the page goes away. It does not guarantee delivery.
    return next(req.clone({ keepalive: true }));
  }
  if (!req.url.startsWith(rootUrl + '/') || PUBLIC_AUTH.test(req.url)) {
    return next(req);
  }
  const session = inject(AuthSession);
  const auth = inject(AuthService);
  const router = inject(Router);

  const withToken = (token: string | null): HttpRequest<unknown> =>
    token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;

  const sentBy = session.user()?.id ?? null;
  const sentGeneration = session.generation();
  /** Still the sign-in (and account) that sent this request. */
  const sameSession = (): boolean =>
    session.generation() === sentGeneration && session.user()?.id === sentBy;
  /**
   * A newer sign-in is now in place. (A refresh that fails with 401/403 clears the session itself
   * before this is asked, so "nobody is signed in" is not a replacement: it is the failure.)
   */
  const replaced = (): boolean => {
    const generation = session.generation();
    return generation !== null && generation !== sentGeneration;
  };
  const initialToken = session.needsRefresh()
    ? auth.refresh().pipe(catchError(() => of(null)))
    : of(session.accessToken());

  return initialToken.pipe(
    switchMap((token) =>
      next(withToken(token)).pipe(
        catchError((error: unknown) => {
          if (!(error instanceof HttpErrorResponse) || error.status !== 401 || token === null) {
            return throwError(() => error);
          }
          const current = session.accessToken();
          if (current === null || !sameSession()) {
            return throwError(() => error); // a stale request: not this session's any more
          }
          // Another request may already have refreshed while this one was in flight.
          const fresh = current !== token ? of(current) : auth.refresh();
          return fresh.pipe(
            catchError((refreshError: unknown) => {
              // A refresh that was never sent says nothing about the session.
              const unsent =
                refreshError instanceof AuthLockTimeoutError ||
                refreshError instanceof AuthQueueExpiredError;
              if (!unsent && !(refreshError instanceof AuthAttemptSupersededError) && !replaced()) {
                session.clear();
                void router.navigate(['/login'], { queryParams: { returnUrl: router.url } });
              }
              return throwError(() => error);
            }),
            switchMap((newToken) =>
              sameSession() ? next(withToken(newToken)) : throwError(() => error),
            ),
          );
        }),
      ),
    ),
  );
};
