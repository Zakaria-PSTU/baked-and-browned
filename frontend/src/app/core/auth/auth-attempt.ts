import type { MfaChallengeResponse, SignInResponse } from '../api/generated/models';
import { isSessionId } from './session-owner';

/**
 * What a completed `POST /auth/login` means for the caller (ADR-0037 D4, 8C.1).
 *
 * The challenge token is deliberately not part of it: it stays inside `AuthService`, in memory,
 * and no component, route, URL or storage ever sees it.
 */
export type LoginOutcome =
  | { readonly kind: 'signed-in' }
  | { readonly kind: 'mfa-required'; readonly expiresInSeconds: number };

/** The server's answer to login/verify, after the HTTP status has been checked against the body. */
export type ClassifiedAuthResponse =
  | { readonly kind: 'session'; readonly response: SignInResponse }
  | { readonly kind: 'challenge'; readonly challenge: MfaChallengeResponse };

/**
 * The attempt no longer owns this tab: a newer login, a cancel or a logout replaced it, or its
 * caller stopped listening. Its response (if any) was not applied.
 */
export class AuthAttemptSupersededError extends Error {
  constructor() {
    super('This sign-in attempt was replaced or cancelled.');
    this.name = 'AuthAttemptSupersededError';
  }
}

/** A response whose status and body do not agree with the contract. Nothing from it is applied. */
export class UnexpectedAuthResponseError extends Error {
  constructor(readonly status: number) {
    super('The server sent an unexpected sign-in response.');
    this.name = 'UnexpectedAuthResponseError';
  }
}

/** `verifyMfa` was called with no challenge pending (never issued, answered, expired or dropped). */
export class NoPendingMfaChallengeError extends Error {
  constructor() {
    super('There is no sign-in verification pending.');
    this.name = 'NoPendingMfaChallengeError';
  }
}

/** The pending challenge's lifetime ran out locally; nothing was sent. Sign in again. */
export class MfaChallengeExpiredError extends Error {
  constructor() {
    super('The sign-in verification expired.');
    this.name = 'MfaChallengeExpiredError';
  }
}

/**
 * The shared cookie state changed after the challenge was issued (another tab signed in, or left an
 * unresolved session behind), so the challenge no longer belongs to this browser's sign-in. It was
 * discarded **without sending the code** and without touching the cookies of whoever changed them.
 * Sign in again.
 */
export class MfaChallengeObsoleteError extends Error {
  constructor() {
    super('The sign-in verification is no longer valid. Sign in again.');
    this.name = 'MfaChallengeObsoleteError';
  }
}

/**
 * The browser lacks what session coordination needs (Web Locks and working storage, ADR-0038
 * section 11). Nothing was sent. A client-side requirement, not server authorization.
 */
export class UnsupportedBrowserError extends Error {
  constructor() {
    super(
      'This browser cannot keep you signed in safely. Update it, or allow site storage, then try again.',
    );
    this.name = 'UnsupportedBrowserError';
  }
}

/** No CSRF cookie and the server's bootstrap did not supply one. The protected request was not sent. */
export class CsrfUnavailableError extends Error {
  constructor() {
    super('The security check could not be prepared. Try again shortly.');
    this.name = 'CsrfUnavailableError';
  }
}

/** A session or challenge would have coexisted with another authenticated session in this tab. */
export class AuthStateConflictError extends Error {
  constructor() {
    super('Another session is active in this tab.');
    this.name = 'AuthStateConflictError';
  }
}

/** A verification is already in flight; the same challenge is never sent twice at once. */
export class MfaVerificationInProgressError extends Error {
  constructor() {
    super('A verification is already being checked.');
    this.name = 'MfaVerificationInProgressError';
  }
}

/** Which request a response answers; the roles and statuses it may carry differ (ADR-0037 D4). */
export type AuthOperation = 'login' | 'verify';

/** Documented bounds: the challenge lives at most five minutes and its token is 1-128 characters. */
export const MAX_CHALLENGE_SECONDS = 300;
export const MAX_CHALLENGE_TOKEN_LENGTH = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isUser(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value['id']) &&
    typeof value['fullName'] === 'string' &&
    typeof value['phone'] === 'string' &&
    (value['role'] === 'CUSTOMER' || value['role'] === 'ADMIN') &&
    (value['email'] === undefined || value['email'] === null || typeof value['email'] === 'string')
  );
}

/** At most ten candidates are swept per sign-in (ADR-0038 section 6). */
const MAX_REVOKED_SESSIONS = 10;

/** A well-formed SignInResponse whose user has exactly the role this operation may produce. */
function isSessionFor(body: unknown, role: 'CUSTOMER' | 'ADMIN'): body is SignInResponse {
  return (
    isRecord(body) &&
    isNonEmptyString(body['accessToken']) &&
    body['tokenType'] === 'Bearer' &&
    isPositiveFinite(body['expiresIn']) &&
    isUser(body['user']) &&
    (body['user'] as { role: string }).role === role &&
    isSessionId(body['sessionId']) &&
    Array.isArray(body['revokedSessionIds']) &&
    body['revokedSessionIds'].length <= MAX_REVOKED_SESSIONS &&
    body['revokedSessionIds'].every(isSessionId) &&
    typeof body['sweepComplete'] === 'boolean' &&
    !('mfaRequired' in body)
  );
}

function isChallenge(body: unknown): body is MfaChallengeResponse {
  return (
    isRecord(body) &&
    body['mfaRequired'] === true &&
    isNonEmptyString(body['challengeToken']) &&
    body['challengeToken'].length <= MAX_CHALLENGE_TOKEN_LENGTH &&
    isPositiveFinite(body['expiresIn']) &&
    body['expiresIn'] <= MAX_CHALLENGE_SECONDS &&
    !('accessToken' in body)
  );
}

/**
 * Dispatches on the HTTP status, then checks the body against it **and against the operation**.
 * The generated client types every success of `login` as `AuthResponse`, so the status is the only
 * reliable discriminator:
 *
 * - `login`: 200 must be a well-formed session of a **CUSTOMER** (an administrator's password alone
 *   never opens a session, so an ADMIN 200 here is refused as a pre-MFA bypass); 202 must be a
 *   challenge within its documented bounds and carry no access token.
 * - `verify`: only 200, and only an **ADMIN** session; a challenge or a customer is refused.
 * - anything else, or a body that disagrees with its status, is rejected whole.
 */
export function classifyAuthResponse(
  status: number,
  body: unknown,
  operation: AuthOperation,
): ClassifiedAuthResponse {
  const role = operation === 'login' ? 'CUSTOMER' : 'ADMIN';
  if (status === 200 && isSessionFor(body, role)) {
    return { kind: 'session', response: body };
  }
  if (status === 202 && operation === 'login' && isChallenge(body)) {
    return { kind: 'challenge', challenge: body };
  }
  throw new UnexpectedAuthResponseError(status);
}

/**
 * An earlier page's refresh may have rotated the refresh cookie, and the rotation was not seen
 * within the recovery budget. The cookie this page holds may be spent, so it is not sent (F-R3-02,
 * ADR-0023 amendment). Local authentication ends; nothing says the server session was revoked.
 */
export class RefreshRecoveryUnresolvedError extends Error {
  constructor() {
    super('Your sign-in could not be confirmed. Please sign in again.');
    this.name = 'RefreshRecoveryUnresolvedError';
  }
}
