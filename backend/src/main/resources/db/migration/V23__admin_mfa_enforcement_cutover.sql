-- Administrator MFA enforcement cutover (ADR-0037, slice 8B.2). The application from this release
-- gives an administrator a session only after an accepted one-time code, and refuses every
-- administrator session that has no such assurance. The sessions that exist now were opened with
-- the password alone: end them, with the reason that already means "sign in again because the
-- account's security state changed". Nothing is marked as verified and no customer row is touched.
UPDATE refresh_tokens
 SET revoked_at = now(), revoke_reason = 'SECURITY_CHANGE'
 WHERE revoked_at IS NULL
   AND user_id IN (SELECT id FROM users WHERE role = 'ADMIN');

-- An administrator's access token is checked against the session's current refresh token: the one
-- not yet spent and not revoked. This index holds exactly one entry per live session, so the check
-- is a single probe however many tokens the session has already spent (V17 covers the customer check).
CREATE INDEX idx_refresh_family_head ON refresh_tokens (family_id)
 WHERE revoked_at IS NULL AND used_at IS NULL;
