-- Run after restoring a backup into an environment people will sign in to (docs/operations.md).
-- A restore brings back sessions that were revoked after the backup was taken: end them all.
-- Everyone signs in again. Access tokens are bound to a live session, so they stop working too.
BEGIN;
UPDATE refresh_tokens SET revoked_at = now(), revoke_reason = 'SECURITY_CHANGE' WHERE revoked_at IS NULL;
DELETE FROM admin_mfa_challenges;
COMMIT;
