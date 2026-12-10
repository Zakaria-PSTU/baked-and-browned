package com.bakedandbrowned.identity.mfa;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.common.value.InvalidValueException;
import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.identity.lock.IdentityLocks;

/**
 * SQL for {@code admin_totp_factors} and {@code admin_mfa_attempt_state}, used only inside a
 * transaction. Lock order for every change: {@link #lockAccount the account's advisory lock}
 * ({@link IdentityLocks}), then its {@code users} row (shared, so it cannot be disabled or changed
 * until commit), then its factor row. No refresh-token row or family lock is touched (ADR-0037,
 * D6).
 */
@Component
class AdminTotpStore {

	static final int ACCOUNT_LOCK_CLASS = IdentityLocks.ACCOUNT_LOCK_CLASS;

	record Account(boolean admin, boolean enabled, int tokenVersion, String passwordHash) {

		@Override
		public String toString() {
			return "Account[admin=" + admin + ", enabled=" + enabled + "]";
		}

	}

	record Factor(UUID generation, boolean active, SealedSecret secret, @Nullable Instant pendingExpiresAt,
			boolean deliveryFinalized, int failedConfirmations, @Nullable Long lastAcceptedStep) {
	}

	private final JdbcTemplate jdbc;

	private final IdentityLocks locks;

	AdminTotpStore(JdbcTemplate jdbc, IdentityLocks locks) {
		this.jdbc = jdbc;
		this.locks = locks;
	}

	/** The account named by phone (+880 form) or email; a lookup only, nothing is locked. */
	Optional<UUID> findUserId(String identifier) {
		if (identifier.startsWith("+")) {
			try {
				return jdbc.queryForList("SELECT id FROM users WHERE phone = ?", UUID.class,
						PhoneNumber.of(identifier).value())
					.stream()
					.findFirst();
			}
			catch (InvalidValueException ex) {
				return Optional.empty();
			}
		}
		if (!identifier.contains("@")) {
			return Optional.empty();
		}
		return jdbc.queryForList("SELECT id FROM users WHERE lower(email) = lower(?)", UUID.class, identifier)
			.stream()
			.findFirst();
	}

	void lockAccount(UUID userId) {
		locks.lockAccount(userId);
	}

	Optional<Account> readAccountForShare(UUID userId) {
		return jdbc
			.query("""
					SELECT role = 'ADMIN' AS admin, enabled, token_version, password_hash
					FROM users WHERE id = ? FOR SHARE""",
					(rs, row) -> new Account(rs.getBoolean("admin"), rs.getBoolean("enabled"),
							rs.getInt("token_version"), rs.getString("password_hash")),
					userId)
			.stream()
			.findFirst();
	}

	Optional<Factor> readFactorForUpdate(UUID userId) {
		return jdbc.query("""
				SELECT generation, state, envelope_version, key_id, nonce, ciphertext, pending_expires_at,
				       delivery_finalized_at, failed_confirmations, last_accepted_step
				FROM admin_totp_factors WHERE user_id = ? FOR UPDATE""", (rs, row) -> factor(rs), userId)
			.stream()
			.findFirst();
	}

	/**
	 * The generation of the account's ACTIVE factor, read without locking it: every change to a
	 * factor holds the account's advisory lock, which the caller holds too.
	 */
	Optional<UUID> activeGeneration(UUID userId) {
		return jdbc
			.queryForList("SELECT generation FROM admin_totp_factors WHERE user_id = ? AND state = 'ACTIVE'",
					UUID.class, userId)
			.stream()
			.findFirst();
	}

	List<UUID> userIdsWithFactor() {
		return jdbc.queryForList("SELECT user_id FROM admin_totp_factors ORDER BY user_id", UUID.class);
	}

	/**
	 * The ACTIVE factors, with the key each names, of the enabled ADMINs other than {@code excluded}: the
	 * candidates for "another usable administrator", which the caller must still open (R1, F02). A plain
	 * read under the global provisioning lock; nothing is locked or changed.
	 */
	List<StoredFactor> activeFactorsOfEnabledAdminsOtherThan(UUID excluded) {
		return jdbc.query("""
				SELECT f.user_id, f.generation, f.envelope_version, f.key_id, f.nonce, f.ciphertext
				FROM admin_totp_factors f JOIN users u ON u.id = f.user_id
				WHERE u.role = 'ADMIN' AND u.enabled AND u.id <> ? AND f.state = 'ACTIVE'
				ORDER BY f.user_id""",
				(rs, row) -> new StoredFactor(rs.getObject("user_id", UUID.class), rs.getObject("generation", UUID.class),
						new SealedSecret(rs.getInt("envelope_version"), rs.getString("key_id"), rs.getBytes("nonce"),
								rs.getBytes("ciphertext"))),
				excluded);
	}

	/** Removes the account's factor in any state; the generation removed, or empty if it had none. */
	Optional<UUID> deleteAny(UUID userId) {
		return jdbc.queryForList("DELETE FROM admin_totp_factors WHERE user_id = ? RETURNING generation", UUID.class,
				userId)
			.stream()
			.findFirst();
	}

	/** Removes the account's ACTIVE factor; the generation removed, or empty if it had none. */
	Optional<UUID> deleteActive(UUID userId) {
		return jdbc.queryForList("DELETE FROM admin_totp_factors WHERE user_id = ? AND state = 'ACTIVE' RETURNING generation",
				UUID.class, userId)
			.stream()
			.findFirst();
	}

	/** Every stored factor with the key it names, for the readiness check. No lock; nothing is changed. */
	List<StoredFactor> allFactors() {
		return jdbc.query("""
				SELECT user_id, generation, envelope_version, key_id, nonce, ciphertext
				FROM admin_totp_factors ORDER BY user_id""",
				(rs, row) -> new StoredFactor(rs.getObject("user_id", UUID.class), rs.getObject("generation", UUID.class),
						new SealedSecret(rs.getInt("envelope_version"), rs.getString("key_id"), rs.getBytes("nonce"),
								rs.getBytes("ciphertext"))));
	}

	record StoredFactor(UUID userId, UUID generation, SealedSecret secret) {
	}

	void insertPending(UUID userId, UUID generation, SealedSecret secret, Instant expiresAt) {
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at)
				VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?)""", userId, generation, secret.envelopeVersion(), secret.keyId(),
				secret.nonce(), secret.ciphertext(), timestamp(expiresAt));
	}

	/** Removes this pending generation; an active factor is never removed. */
	int deletePending(UUID userId, UUID generation) {
		return jdbc.update("DELETE FROM admin_totp_factors WHERE user_id = ? AND generation = ? AND state = 'PENDING'",
				userId, generation);
	}

	/** Records that this pending generation's secret reached its destination. */
	int markDelivered(UUID userId, UUID generation, Instant at) {
		return jdbc.update("""
				UPDATE admin_totp_factors SET delivery_finalized_at = ?
				WHERE user_id = ? AND generation = ? AND state = 'PENDING' AND delivery_finalized_at IS NULL""", timestamp(at),
				userId, generation);
	}

	/** Only a pending factor whose delivery was finalized becomes active. */
	int activate(UUID userId, UUID generation, Instant confirmedAt, long step) {
		return jdbc.update("""
				UPDATE admin_totp_factors
				SET state = 'ACTIVE', pending_expires_at = NULL, failed_confirmations = 0, confirmed_at = ?,
				    last_accepted_step = ?
				WHERE user_id = ? AND generation = ? AND state = 'PENDING' AND delivery_finalized_at IS NOT NULL""",
				timestamp(confirmedAt), step, userId, generation);
	}

	/** Moves the replay counter forward only; 0 means the step is already used up. */
	int advanceStep(UUID userId, UUID generation, long step) {
		return jdbc.update("""
				UPDATE admin_totp_factors SET last_accepted_step = ?
				WHERE user_id = ? AND generation = ? AND state = 'ACTIVE' AND last_accepted_step < ?""", step, userId,
				generation, step);
	}

	void countFailedConfirmation(UUID userId, UUID generation) {
		jdbc.update("""
				UPDATE admin_totp_factors SET failed_confirmations = failed_confirmations + 1
				WHERE user_id = ? AND generation = ? AND state = 'PENDING'""", userId, generation);
	}

	/** Replaces the stored encryption only: generation, state and replay counter stay. */
	int replaceSecret(UUID userId, UUID generation, SealedSecret secret) {
		return jdbc.update("""
				UPDATE admin_totp_factors SET envelope_version = ?, key_id = ?, nonce = ?, ciphertext = ?
				WHERE user_id = ? AND generation = ?""", secret.envelopeVersion(), secret.keyId(), secret.nonce(),
				secret.ciphertext(), userId, generation);
	}

	/** When the account's pause ends, if it is paused at {@code now}. */
	Optional<Instant> pausedUntil(UUID userId, Instant now) {
		return jdbc
			.query("SELECT cooldown_until FROM admin_mfa_attempt_state WHERE user_id = ? AND cooldown_until > ?",
					(rs, row) -> rs.getObject("cooldown_until", OffsetDateTime.class).toInstant(), userId,
					timestamp(now))
			.stream()
			.findFirst();
	}

	/**
	 * Counts one failed code. From the limit on, each failure starts a pause: only an accepted code
	 * ends the run of consecutive failures. Callers do not count attempts made during a pause, so a
	 * pause is never extended by them.
	 */
	void countFailure(UUID userId, Instant now) {
		jdbc.update("""
				INSERT INTO admin_mfa_attempt_state AS s (user_id, consecutive_failures) VALUES (?, 1)
				ON CONFLICT (user_id) DO UPDATE
				SET consecutive_failures = s.consecutive_failures + 1,
				    cooldown_until = CASE WHEN s.consecutive_failures + 1 >= ? THEN ?::timestamptz END""", userId,
				MfaPolicy.ACCOUNT_FAILURE_LIMIT, timestamp(now.plus(MfaPolicy.COOLDOWN)));
	}

	void clearFailures(UUID userId) {
		jdbc.update("DELETE FROM admin_mfa_attempt_state WHERE user_id = ?", userId);
	}

	private static Factor factor(ResultSet rs) throws SQLException {
		@Nullable OffsetDateTime expires = rs.getObject("pending_expires_at", OffsetDateTime.class);
		return new Factor(rs.getObject("generation", UUID.class), "ACTIVE".equals(rs.getString("state")),
				new SealedSecret(rs.getInt("envelope_version"), rs.getString("key_id"), rs.getBytes("nonce"),
						rs.getBytes("ciphertext")),
				expires == null ? null : expires.toInstant(),
				rs.getObject("delivery_finalized_at", OffsetDateTime.class) != null, rs.getInt("failed_confirmations"),
				rs.getObject("last_accepted_step", Long.class));
	}

	private static OffsetDateTime timestamp(Instant instant) {
		return instant.atOffset(ZoneOffset.UTC);
	}

}
