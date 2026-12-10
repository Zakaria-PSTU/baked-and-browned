package com.bakedandbrowned.identity.mfa;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * SQL for {@code admin_mfa_challenges}. A challenge is live until it is consumed or invalidated;
 * every change below applies only to a live one. Apart from {@link #findUserId} and the purge, used
 * only inside a transaction holding the account's lock.
 */
@Component
class AdminMfaChallengeStore {

	/** @param ended consumed or invalidated */
	record Challenge(UUID id, UUID userId, UUID factorGeneration, int tokenVersion, Instant expiresAt, boolean ended) {
	}

	private final JdbcTemplate jdbc;

	AdminMfaChallengeStore(JdbcTemplate jdbc) {
		this.jdbc = jdbc;
	}

	/** Whose challenge has this hash; a lookup only, so that the account can be locked first. */
	Optional<UUID> findUserId(String tokenHash) {
		return jdbc.queryForList("SELECT user_id FROM admin_mfa_challenges WHERE token_hash = ?", UUID.class, tokenHash)
			.stream()
			.findFirst();
	}

	Optional<Challenge> readForUpdate(String tokenHash) {
		return jdbc.query("""
				SELECT id, user_id, factor_generation, token_version, expires_at,
				       consumed_at IS NOT NULL OR invalidated_at IS NOT NULL AS ended
				FROM admin_mfa_challenges WHERE token_hash = ? FOR UPDATE""",
				(rs, row) -> new Challenge(rs.getObject("id", UUID.class), rs.getObject("user_id", UUID.class),
						rs.getObject("factor_generation", UUID.class), rs.getInt("token_version"),
						rs.getObject("expires_at", OffsetDateTime.class).toInstant(), rs.getBoolean("ended")),
				tokenHash)
			.stream()
			.findFirst();
	}

	void insert(String tokenHash, UUID userId, UUID factorGeneration, int tokenVersion, Instant issuedAt,
			Instant expiresAt) {
		jdbc.update("""
				INSERT INTO admin_mfa_challenges (token_hash, user_id, factor_generation, token_version, issued_at,
				                                  expires_at)
				VALUES (?, ?, ?, ?, ?, ?)""", tokenHash, userId, factorGeneration, tokenVersion, timestamp(issuedAt),
				timestamp(expiresAt));
	}

	/** Ends the account's live challenge, expired or not, so that a new one can take its place. */
	void invalidateLive(UUID userId, Instant at) {
		jdbc.update("""
				UPDATE admin_mfa_challenges SET invalidated_at = ?
				WHERE user_id = ? AND consumed_at IS NULL AND invalidated_at IS NULL""", timestamp(at), userId);
	}

	int invalidate(UUID id, Instant at) {
		return jdbc.update("""
				UPDATE admin_mfa_challenges SET invalidated_at = ?
				WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL""", timestamp(at), id);
	}

	/** Marks a live, unexpired challenge as answered; 1 only for the one caller that does. */
	int consume(UUID id, Instant at) {
		return jdbc.update("""
				UPDATE admin_mfa_challenges SET consumed_at = ?
				WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > ?""", timestamp(at),
				id, timestamp(at));
	}

	/** Counts one wrong code; the last one a challenge survives ends it in the same statement. */
	int countFailure(UUID id, Instant at) {
		return jdbc.update("""
				UPDATE admin_mfa_challenges
				SET failed_attempts = failed_attempts + 1,
				    invalidated_at = CASE WHEN failed_attempts + 1 >= ? THEN ?::timestamptz END
				WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL""", MfaPolicy.CHALLENGE_FAILURE_LIMIT,
				timestamp(at), id);
	}

	/**
	 * Deletes at most {@code limit} challenges that expired before {@code cutoff}, oldest first. It
	 * never waits for a row someone holds, so it cannot deadlock with a redemption.
	 */
	int purgeExpiredBefore(Instant cutoff, int limit) {
		return jdbc.update("""
				DELETE FROM admin_mfa_challenges WHERE id IN (
				    SELECT id FROM admin_mfa_challenges WHERE expires_at < ?
				    ORDER BY expires_at LIMIT ? FOR UPDATE SKIP LOCKED)""", timestamp(cutoff), limit);
	}

	private static OffsetDateTime timestamp(Instant instant) {
		return instant.atOffset(ZoneOffset.UTC);
	}

}
