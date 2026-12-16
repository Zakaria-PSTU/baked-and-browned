import { DestroyRef, inject } from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';

/**
 * Ties asynchronous checkout and payment work to the component and sign-in that started it (V25).
 *
 * Call in an injection context. Calling the result when an operation starts captures the current
 * {@link AuthSession.generation}; the check it returns is false once the component is destroyed,
 * nobody was signed in, or that sign-in ended or was replaced, here or in another tab. Ask it before
 * every side effect of an answer. A false answer says nothing about what the server did.
 */
export function injectOperationGuard(): () => () => boolean {
  const auth = inject(AuthService);
  const session = inject(AuthSession);
  const destroyRef = inject(DestroyRef);
  return () => {
    const generation = session.generation();
    return () =>
      !destroyRef.destroyed &&
      generation !== null &&
      auth.confirmOwnership() &&
      session.generation() === generation;
  };
}
