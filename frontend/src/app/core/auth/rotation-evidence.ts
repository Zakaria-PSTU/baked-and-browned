/** Prefix of the readable, non-secret per-session rotation cookie the API sets with every sign-in or refresh. */
export const ROTATION_COOKIE_PREFIX = 'bb_rot_';

/**
 * The `bb_rot_<sessionId>` value, or `null` if it is missing or ambiguous (ADR-0023). Only that session's
 * sign-in or refresh response writes it, so a change shows its rotation was stored; the shared
 * `XSRF-TOKEN` cookie cannot, because the CSRF bootstrap also writes it.
 */
export function readRotationEvidence(
  sessionId: string,
  cookies: string = globalThis.document?.cookie ?? '',
): string | null {
  const name = ROTATION_COOKIE_PREFIX + sessionId;
  const values = cookies
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  return values.length === 1 && values[0] !== '' ? values[0] : null;
}
