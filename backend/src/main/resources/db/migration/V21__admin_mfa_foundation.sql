-- Administrator TOTP foundation (ADR-0037, slice 8A). Nothing here changes sign-in: login, tokens
-- and sessions do not read these tables. No data is seeded; no row means the account is unenrolled.
--
-- admin_totp_factors: at most one factor per account, PENDING (enrollment begun, not yet proven) or
-- ACTIVE. The secret is stored only as AES-256-GCM output (ciphertext followed by its 16-byte tag)
-- under the key named by key_id, from a keyring held outside the database. The account id, the
-- generation and the envelope version are authenticated with it, so a row copied to another account
-- does not decrypt. Whether the account is an enabled ADMIN is checked by the service.
--
-- delivery_finalized_at is set, in its own transaction, only after the new secret has been written
-- out and flushed. Without it a pending factor cannot be confirmed or become ACTIVE.
CREATE TABLE admin_totp_factors (
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 generation UUID NOT NULL,
 state VARCHAR(10) NOT NULL,
 envelope_version SMALLINT NOT NULL,
 key_id VARCHAR(64) NOT NULL,
 nonce BYTEA NOT NULL,
 ciphertext BYTEA NOT NULL,
 pending_expires_at TIMESTAMPTZ,
 delivery_finalized_at TIMESTAMPTZ,
 failed_confirmations SMALLINT NOT NULL DEFAULT 0,
 confirmed_at TIMESTAMPTZ,
 last_accepted_step BIGINT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT ck_admin_totp_state CHECK (state IN ('PENDING','ACTIVE')),
 CONSTRAINT ck_admin_totp_envelope CHECK (envelope_version = 1),
 CONSTRAINT ck_admin_totp_key_id CHECK (key_id ~ '^[A-Za-z0-9._-]{1,64}$'),
 CONSTRAINT ck_admin_totp_nonce CHECK (octet_length(nonce) = 12),
 -- A 20-byte secret plus the 16-byte tag.
 CONSTRAINT ck_admin_totp_ciphertext CHECK (octet_length(ciphertext) = 36),
 CONSTRAINT ck_admin_totp_confirmations CHECK (failed_confirmations BETWEEN 0 AND 5),
 CONSTRAINT ck_admin_totp_step CHECK (last_accepted_step >= 0),
 CONSTRAINT ck_admin_totp_pending CHECK (state <> 'PENDING'
   OR (pending_expires_at IS NOT NULL AND confirmed_at IS NULL AND last_accepted_step IS NULL)),
 CONSTRAINT ck_admin_totp_active CHECK (state <> 'ACTIVE'
   OR (pending_expires_at IS NULL AND delivery_finalized_at IS NOT NULL AND confirmed_at IS NOT NULL
       AND last_accepted_step IS NOT NULL))
);
CREATE TRIGGER trg_admin_totp_factors_updated_at BEFORE UPDATE ON admin_totp_factors
 FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Failed one-time-code attempts of an account since its last accepted code, across every path and
-- every factor generation, and the pause they earned. Kept apart from the factor so that cancelling
-- or replacing an enrollment does not reset it. It survives a restart, unlike the in-memory limits.
CREATE TABLE admin_mfa_attempt_state (
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 consecutive_failures INT NOT NULL,
 cooldown_until TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT ck_admin_mfa_failures CHECK (consecutive_failures >= 1)
);
CREATE TRIGGER trg_admin_mfa_attempt_state_updated_at BEFORE UPDATE ON admin_mfa_attempt_state
 FOR EACH ROW EXECUTE FUNCTION set_updated_at();
