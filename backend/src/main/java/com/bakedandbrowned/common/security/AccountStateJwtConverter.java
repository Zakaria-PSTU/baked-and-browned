package com.bakedandbrowned.common.security;

import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.core.convert.converter.Converter;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.InvalidBearerTokenException;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;

/**
 * Turns a verified access token into an authentication from the account as it is now (ADR-0028):
 * the token names the user, the database decides whether they may act and with which role.
 * <p>
 * A token whose account no longer exists or is disabled is refused as an invalid token (401
 * {@code INVALID_TOKEN}), so the web app tries to refresh, which is refused for a disabled account
 * as well, and signs the user out. The role comes from {@code users.role}, not from the token's
 * {@code roles} claim. One primary-key lookup per request that presents a token; requests without
 * one are not looked up.
 * <p>
 * The token's {@code ver} must equal the account's {@code token_version} (ADR-0031), which moves on
 * whenever the account is disabled or re-enabled, or its role, password or MFA security generation
 * changes (ADR-0037, D5). So a token issued before a disable stays refused after a re-enable, and a
 * promoted or demoted account signs in again. A token without {@code ver}, or with anything but a
 * non-negative whole number, is refused the same way (fail closed).
 * <p>
 * The token's {@code sid} names the session (refresh family) it was issued for, and the session must
 * still be live (ADR-0032): at least one of its refresh tokens is not revoked. Logout, reuse
 * detection, a disable and the purge of an expired session all leave a family with none, so they
 * stop its access tokens on the next request. The check is part of the same single statement. A
 * token without a canonical-UUID {@code sid}, or naming a session of another account, is refused.
 * <p>
 * For an account that is an ADMIN now (ADR-0037, D4, D5) the session must also carry MFA
 * assurance, whatever the endpoint: the token has {@code amr} = ["pwd","otp"] and a canonical
 * {@code mfa_gen}; the session's current refresh token (the one not yet spent) is unrevoked,
 * unexpired, of this token version and of an unexpired family, and was opened by an accepted code
 * of exactly that generation; and that generation is the account's ACTIVE factor now. A legacy
 * token, a password-only session or a replaced factor is refused as an invalid token. The whole
 * check is one statement; the current token is found by one probe of
 * {@code idx_refresh_family_head} (V23), not by reading the session's history.
 * <p>
 * An administrator's token must also expire strictly after the injected clock's current time. The
 * decoder's 60-second tolerance for a token past its {@code exp} applies to customers only.
 */
final class AccountStateJwtConverter implements Converter<Jwt, AbstractAuthenticationToken> {

	/**
	 * The one statement behind every authenticated request; parameters in order: the session (twice),
	 * the current time (twice), the user. Package-private so that its plan can be measured as it is.
	 * <p>
	 * The live token is found by session alone (LIMIT 1) and its owner compared afterwards. Putting
	 * "r.user_id = users.id" into the subquery makes the planner AND two indexes and read the
	 * whole of a long session's entries; this form is a single probe of idx_refresh_family_active
	 * (V17), measured at about 0.1 ms warm even for a 2,900-token session (ADR-0032, amendment).
	 * The same holds for the administrator's current token (head): idx_refresh_family_head (V23)
	 * holds one entry per session, so the probe never reads spent tokens, and only an ADMIN pays it.
	 */
	static final String STATE_QUERY = """
				SELECT users.role::text AS role, users.enabled, users.token_version,
				       COALESCE((SELECT r.user_id = users.id FROM refresh_tokens r
				                 WHERE r.family_id = ? AND r.revoked_at IS NULL LIMIT 1), false) AS session_live,
				       head.user_id AS head_user, head.token_version AS head_version,
				       head.mfa_factor_generation AS head_generation,
				       CASE WHEN users.role = 'ADMIN' THEN
				            (SELECT f.generation FROM admin_totp_factors f
				             WHERE f.user_id = users.id AND f.state = 'ACTIVE') END AS factor_generation
				FROM users
				LEFT JOIN LATERAL (
				    SELECT r.user_id, r.token_version, r.mfa_factor_generation FROM refresh_tokens r
				    WHERE users.role = 'ADMIN' AND r.family_id = ? AND r.revoked_at IS NULL AND r.used_at IS NULL
				      AND r.expires_at > ? AND r.family_expires_at > ? AND r.mfa_verified_at IS NOT NULL
				    LIMIT 1) head ON true
				WHERE users.id = ?""";

	private final JdbcTemplate jdbc;

	private final Clock clock;

	AccountStateJwtConverter(JdbcTemplate jdbc, Clock clock) {
		this.jdbc = jdbc;
		this.clock = clock;
	}

	@Override
	public AbstractAuthenticationToken convert(Jwt jwt) {
		UUID userId = userId(jwt);
		long tokenVersion = tokenVersion(jwt);
		UUID sessionId = sessionId(jwt);
		Instant at = clock.instant();
		OffsetDateTime now = at.atOffset(ZoneOffset.UTC);
		List<Map<String, Object>> found = jdbc.queryForList(STATE_QUERY, sessionId, sessionId, now, now, userId);
		if (found.isEmpty() || !Boolean.TRUE.equals(found.get(0).get("enabled"))
				|| !(found.get(0).get("token_version") instanceof Integer current) || current != tokenVersion
				|| !Boolean.TRUE.equals(found.get(0).get("session_live"))) {
			throw refused();
		}
		Map<String, Object> account = found.get(0);
		String role = (String) account.get("role");
		if ("ADMIN".equals(role)) {
			requireUnexpired(jwt, at);
			requireMfaAssurance(jwt, account, userId, tokenVersion);
		}
		return new JwtAuthenticationToken(jwt, List.of(new SimpleGrantedAuthority("ROLE_" + role)), jwt.getSubject());
	}

	/**
	 * An administrator's token must expire strictly after the current time, with no clock skew. The
	 * decoder lets any token through for 60 seconds past its {@code exp} (a customer's keeps that
	 * tolerance); an administrator's session and token end exactly when they say, so the converter,
	 * which sees the account's role and the injected clock, closes that gap.
	 */
	private static void requireUnexpired(Jwt jwt, Instant current) {
		Instant expiresAt = jwt.getExpiresAt();
		if (expiresAt == null || !expiresAt.isAfter(current)) {
			throw refused();
		}
	}

	/** Every part of an administrator's assurance must agree: claims, session row and active factor. */
	private static void requireMfaAssurance(Jwt jwt, Map<String, Object> account, UUID userId, long tokenVersion) {
		UUID claimed = factorGeneration(jwt);
		if (!JwtConfig.MFA_METHODS.equals(jwt.getClaims().get(JwtConfig.AMR_CLAIM))
				|| !userId.equals(account.get("head_user"))
				|| !(account.get("head_version") instanceof Integer headVersion) || headVersion != tokenVersion
				|| !claimed.equals(account.get("head_generation"))
				|| !claimed.equals(account.get("factor_generation"))) {
			throw refused();
		}
	}

	private static UUID userId(Jwt jwt) {
		try {
			return UUID.fromString(jwt.getSubject());
		}
		catch (IllegalArgumentException | NullPointerException ex) {
			throw refused();
		}
	}

	/** The {@code ver} claim as a whole number of at least 0; anything else is refused. */
	private static long tokenVersion(Jwt jwt) {
		Object claim = jwt.getClaims().get(JwtConfig.VERSION_CLAIM);
		if ((claim instanceof Long || claim instanceof Integer) && ((Number) claim).longValue() >= 0) {
			return ((Number) claim).longValue();
		}
		throw refused();
	}

	/** The {@code sid} claim as a canonical UUID string; anything else is refused. */
	private static UUID sessionId(Jwt jwt) {
		return canonicalUuid(jwt.getClaims().get(JwtConfig.SESSION_CLAIM));
	}

	/** The {@code mfa_gen} claim as a canonical UUID string; anything else is refused. */
	private static UUID factorGeneration(Jwt jwt) {
		return canonicalUuid(jwt.getClaims().get(JwtConfig.MFA_GENERATION_CLAIM));
	}

	private static UUID canonicalUuid(Object claim) {
		if (claim instanceof String text) {
			try {
				UUID id = UUID.fromString(text);
				if (id.toString().equals(text)) {
					return id;
				}
			}
			catch (IllegalArgumentException ex) {
				// falls through to the refusal
			}
		}
		throw refused();
	}

	/** Generic on purpose: the response never says whether the account exists or is disabled. */
	private static InvalidBearerTokenException refused() {
		return new InvalidBearerTokenException("The access token is invalid or has expired.");
	}

}
