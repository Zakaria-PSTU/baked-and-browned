import { UnexpectedAuthResponseError, classifyAuthResponse } from './auth-attempt';

const customer = {
  id: 'u1',
  fullName: 'Nusrat',
  phone: '+8801712345678',
  role: 'CUSTOMER' as const,
};
const admin = { ...customer, id: 'a1', role: 'ADMIN' as const };
const sessionOf = (user: Record<string, unknown>) => ({
  accessToken: 't1',
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
  sessionId: '11111111-1111-4111-8111-111111111111',
  revokedSessionIds: [] as string[],
  sweepComplete: true,
});
const customerSession = sessionOf(customer);
const adminSession = sessionOf(admin);
const challenge = { mfaRequired: true, challengeToken: 'c-secret', expiresIn: 300 };

describe('classifyAuthResponse', () => {
  it('login: a 200 is a session only for a CUSTOMER', () => {
    expect(classifyAuthResponse(200, customerSession, 'login')).toEqual({
      kind: 'session',
      response: customerSession,
    });
    expect(() => classifyAuthResponse(200, adminSession, 'login')).toThrow(
      UnexpectedAuthResponseError,
    );
  });

  it('verify: a 200 is a session only for an ADMIN, and a challenge is never accepted', () => {
    expect(classifyAuthResponse(200, adminSession, 'verify')).toEqual({
      kind: 'session',
      response: adminSession,
    });
    expect(() => classifyAuthResponse(200, customerSession, 'verify')).toThrow(
      UnexpectedAuthResponseError,
    );
    expect(() => classifyAuthResponse(202, challenge, 'verify')).toThrow(
      UnexpectedAuthResponseError,
    );
  });

  it('login: a 202 is a challenge', () => {
    expect(classifyAuthResponse(202, challenge, 'login')).toEqual({ kind: 'challenge', challenge });
  });

  it.each([
    ['200 carrying a challenge', 200, challenge],
    ['200 marked mfaRequired', 200, { ...customerSession, mfaRequired: true }],
    ['200 with no token', 200, { ...customerSession, accessToken: '' }],
    ['200 with a non-string token', 200, { ...customerSession, accessToken: 7 }],
    ['200 with the wrong tokenType', 200, { ...customerSession, tokenType: 'Basic' }],
    ['200 with no tokenType', 200, { ...customerSession, tokenType: undefined }],
    ['200 with a zero lifetime', 200, { ...customerSession, expiresIn: 0 }],
    ['200 with a negative lifetime', 200, { ...customerSession, expiresIn: -5 }],
    ['200 with an infinite lifetime', 200, { ...customerSession, expiresIn: Infinity }],
    ['200 with a NaN lifetime', 200, { ...customerSession, expiresIn: NaN }],
    ['200 with a string lifetime', 200, { ...customerSession, expiresIn: '900' }],
    ['200 with no user', 200, { accessToken: 't', tokenType: 'Bearer', expiresIn: 900 }],
    ['200 with a user without id', 200, sessionOf({ ...customer, id: '' })],
    ['200 with a user without a name', 200, sessionOf({ ...customer, fullName: undefined })],
    ['200 with a user without a phone', 200, sessionOf({ ...customer, phone: undefined })],
    ['200 with an unknown role', 200, sessionOf({ ...customer, role: 'STAFF' })],
    ['200 with a non-string email', 200, sessionOf({ ...customer, email: 5 })],
    ['202 carrying a session', 202, customerSession],
    ['202 that also carries an access token', 202, { ...challenge, accessToken: 't1' }],
    ['202 not marked mfaRequired', 202, { ...challenge, mfaRequired: false }],
    ['202 with an empty challenge token', 202, { ...challenge, challengeToken: '' }],
    [
      '202 with a token over 128 characters',
      202,
      { ...challenge, challengeToken: 'x'.repeat(129) },
    ],
    ['202 with a non-numeric lifetime', 202, { ...challenge, expiresIn: '300' }],
    ['202 with a zero lifetime', 202, { ...challenge, expiresIn: 0 }],
    ['202 living longer than five minutes', 202, { ...challenge, expiresIn: 301 }],
    ['202 with an infinite lifetime', 202, { ...challenge, expiresIn: Infinity }],
    ['201', 201, customerSession],
    ['204', 204, null],
    ['200 with no sessionId', 200, { ...customerSession, sessionId: undefined }],
    ['200 with a non-canonical sessionId', 200, { ...customerSession, sessionId: 'S1' }],
    ['200 with no revokedSessionIds', 200, { ...customerSession, revokedSessionIds: undefined }],
    ['200 with a bad revoked id', 200, { ...customerSession, revokedSessionIds: ['x'] }],
    [
      '200 with more than ten revoked ids',
      200,
      { ...customerSession, revokedSessionIds: Array(11).fill(customerSession.sessionId) },
    ],
    ['200 with no sweepComplete', 200, { ...customerSession, sweepComplete: undefined }],
    ['200 with no body', 200, null],
    ['200 with a text body', 200, 'not json{'],
    ['200 with an array', 200, [customerSession]],
  ])('login: refuses %s', (_label, status, body) => {
    expect(() => classifyAuthResponse(status, body, 'login')).toThrow(UnexpectedAuthResponseError);
  });

  it('accepts the documented bounds exactly', () => {
    const edge = { ...challenge, challengeToken: 'x'.repeat(128), expiresIn: 300 };
    expect(classifyAuthResponse(202, edge, 'login').kind).toBe('challenge');
    const optionalEmail = sessionOf({ ...customer, email: null });
    expect(classifyAuthResponse(200, optionalEmail, 'login').kind).toBe('session');
  });

  it('reports the status and never the body', () => {
    try {
      classifyAuthResponse(202, { ...challenge, accessToken: 'leaky' }, 'login');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(UnexpectedAuthResponseError);
      expect((error as UnexpectedAuthResponseError).status).toBe(202);
      expect(String(error)).not.toContain('leaky');
      expect(String(error)).not.toContain('c-secret');
    }
  });
});
