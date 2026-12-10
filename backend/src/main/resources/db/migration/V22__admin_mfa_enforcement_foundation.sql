-- Administrator MFA enforcement foundation (ADR-0037, slice 8B.1). Nothing here makes sign-in ask
-- for a code: the application issues no challenge yet, gives no session MFA assurance, and revokes
-- or marks as verified no existing session. No data is seeded.
--
-- users.security_generation: a counter the application will move to invalidate an account's tokens
-- for an MFA reason, such as a factor reset. It only moves forward. The token version (V16) now
-- moves on whenever enabled, role, password_hash or security_generation changes, by any path, and
-- still cannot be set directly. Changing several of them in one statement moves it once.
ALTER TABLE users
 ADD COLUMN security_generation INT NOT NULL DEFAULT 0,
 ADD CONSTRAINT ck_users_security_generation CHECK (security_generation >= 0);

CREATE OR REPLACE FUNCTION users_token_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A lower or null value is ignored, so an earlier state cannot be restored.
  NEW.security_generation = GREATEST(OLD.security_generation, NEW.security_generation);
  IF NEW.enabled IS DISTINCT FROM OLD.enabled
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
     OR NEW.security_generation IS DISTINCT FROM OLD.security_generation THEN
    NEW.token_version = OLD.token_version + 1;
  ELSE
    NEW.token_version = OLD.token_version;
  END IF;
  RETURN NEW;
END $$;

-- A session's MFA assurance: when its one-time code was verified, and by which factor generation.
-- Both or neither. Existing rows stay NULL, which means not verified: nothing is backfilled.
ALTER TABLE refresh_tokens
 ADD COLUMN mfa_verified_at TIMESTAMPTZ,
 ADD COLUMN mfa_factor_generation UUID,
 ADD CONSTRAINT ck_refresh_mfa_assurance
   CHECK ((mfa_verified_at IS NULL) = (mfa_factor_generation IS NULL));

-- A verified password awaiting a one-time code. Only the SHA-256 hash of the opaque token is kept.
-- The challenge is bound to the factor generation and the account's token version at issue. It is
-- live until consumed (answered) or invalidated (replaced, out of attempts, or stale); expiry ends
-- it too, but is not written. An account has at most one row that is neither.
CREATE TABLE admin_mfa_challenges (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash CHAR(64) NOT NULL,
 factor_generation UUID NOT NULL,
 token_version INT NOT NULL,
 issued_at TIMESTAMPTZ NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL,
 failed_attempts SMALLINT NOT NULL DEFAULT 0,
 consumed_at TIMESTAMPTZ,
 invalidated_at TIMESTAMPTZ,
 CONSTRAINT uq_admin_mfa_challenge_hash UNIQUE (token_hash),
 CONSTRAINT ck_admin_mfa_challenge_hash CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 CONSTRAINT ck_admin_mfa_challenge_version CHECK (token_version >= 0),
 CONSTRAINT ck_admin_mfa_challenge_lifetime
   CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes'),
 CONSTRAINT ck_admin_mfa_challenge_failures CHECK (failed_attempts BETWEEN 0 AND 5),
 CONSTRAINT ck_admin_mfa_challenge_exhausted CHECK (failed_attempts < 5 OR invalidated_at IS NOT NULL),
 CONSTRAINT ck_admin_mfa_challenge_end CHECK (consumed_at IS NULL OR invalidated_at IS NULL)
);
CREATE UNIQUE INDEX uq_admin_mfa_challenge_live ON admin_mfa_challenges (user_id)
 WHERE consumed_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX idx_admin_mfa_challenge_user ON admin_mfa_challenges (user_id);
CREATE INDEX idx_admin_mfa_challenge_expiry ON admin_mfa_challenges (expires_at);
