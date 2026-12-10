package com.bakedandbrowned;

import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;

import com.bakedandbrowned.common.security.JwtConfig;
import com.bakedandbrowned.identity.service.OpaqueTokens;

/**
 * Explicit, isolated fixtures for tests that need an administrator who has already signed in with a
 * one-time code (ADR-0037, D4, D5): an active factor row, and a session whose current refresh token
 * carries that factor's generation. They write the rows directly, as an accepted code would have left
 * them, so the many tests that only need an admin bearer need no keyring and no code.
 * <p>
 * There is no switch in the application for this: production code refuses an administrator token
 * without these rows. The secret in the fixture's factor is random bytes that nothing can decrypt, so
 * it can never verify a code; tests of the real sign-in flow enroll through the operator services
 * instead.
 */
public final class AdminSessions {

	private AdminSessions() {
	}

	/** The generation of the user's active factor, creating a synthetic one if it has none. */
	public static UUID activeFactor(JdbcTemplate jdbc, UUID userId) {
		List<UUID> existing = jdbc.queryForList(
				"SELECT generation FROM admin_totp_factors WHERE user_id = ? AND state = 'ACTIVE'", UUID.class, userId);
		if (!existing.isEmpty()) {
			return existing.get(0);
		}
		UUID generation = UUID.randomUUID();
		jdbc.update("DELETE FROM admin_totp_factors WHERE user_id = ?", userId);
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                delivery_finalized_at, confirmed_at, last_accepted_step)
				VALUES (?, ?, 'ACTIVE', 1, 'fixture', decode('000000000000000000000000', 'hex'),
				        decode(repeat('ab', 36), 'hex'), now(), now(), 0)""", userId, generation);
		return generation;
	}

	/**
	 * A live session (refresh family) as a sign-in would leave behind. With {@code generation} it is an
	 * MFA session (an administrator's); without, a password-only one (a customer's).
	 */
	public static UUID session(JdbcTemplate jdbc, UUID userId, int tokenVersion, UUID generation) {
		UUID family = UUID.randomUUID();
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version,
				                            mfa_verified_at, mfa_factor_generation)
				VALUES (?, ?, now() + interval '1 day', ?, now() + interval '1 day', ?,
				        CASE WHEN ?::uuid IS NULL THEN NULL ELSE now() END, ?::uuid)""", userId,
				(UUID.randomUUID().toString() + UUID.randomUUID()).replace("-", ""), family, tokenVersion, generation,
				generation);
		return family;
	}

	/** An administrator signed in by an accepted code, as the tests that need a refresh cookie see it. */
	public record SignedIn(String accessToken, String refreshToken, UUID familyId) {

		public String bearer() {
			return "Bearer " + accessToken;
		}

	}

	/**
	 * Leaves behind what an accepted code does for this ADMIN at {@code now}: an active factor, a session
	 * with the assurance, its refresh token (known to the caller) and a matching access token. The
	 * session's lifetimes are the arguments, so a test with its own clock gets the rows that clock implies.
	 */
	public static SignedIn signedIn(JdbcTemplate jdbc, JwtEncoder encoder, UUID userId, Instant now, Duration idle,
			Duration absolute) {
		UUID generation = activeFactor(jdbc, userId);
		int version = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, userId);
		UUID family = UUID.randomUUID();
		String refresh = OpaqueTokens.generate();
		Instant familyEnd = now.plus(absolute);
		Instant expires = now.plus(idle).isBefore(familyEnd) ? now.plus(idle) : familyEnd;
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version,
				                            mfa_verified_at, mfa_factor_generation)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)""", userId, OpaqueTokens.sha256Hex(refresh),
				expires.atOffset(ZoneOffset.UTC), family, familyEnd.atOffset(ZoneOffset.UTC), version,
				now.atOffset(ZoneOffset.UTC), generation);
		// The access token is checked against the real clock by the decoder, whatever clock the test has.
		Instant real = Instant.now();
		JwtClaimsSet.Builder claims = JwtClaimsSet.builder()
			.issuer("https://api.bakedandbrowned.com.bd")
			.audience(List.of("baked-and-browned-web"))
			.subject(userId.toString())
			.issuedAt(real)
			.expiresAt(real.plus(Duration.ofMinutes(15)))
			.claim("roles", List.of("ADMIN"))
			.claim("ver", version)
			.claim("sid", family.toString());
		withAssurance(claims, generation);
		JwsHeader header = JwsHeader.with(SignatureAlgorithm.RS256).keyId("bb-access-1").build();
		String access = encoder.encode(JwtEncoderParameters.from(header, claims.build())).getTokenValue();
		return new SignedIn(access, refresh, family);
	}

	/** Adds the claims an administrator's access token carries. */
	public static JwtClaimsSet.Builder withAssurance(JwtClaimsSet.Builder claims, UUID generation) {
		return claims.claim(JwtConfig.AMR_CLAIM, JwtConfig.MFA_METHODS)
			.claim(JwtConfig.MFA_GENERATION_CLAIM, generation.toString());
	}

}
