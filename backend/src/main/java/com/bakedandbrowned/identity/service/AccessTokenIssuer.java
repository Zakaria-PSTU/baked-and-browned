package com.bakedandbrowned.identity.service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.common.security.JwtConfig;
import com.bakedandbrowned.common.security.JwtSigningKey;
import com.bakedandbrowned.common.security.SecurityProperties;
import com.bakedandbrowned.identity.entity.Role;
import com.bakedandbrowned.identity.entity.UserAccount;

/**
 * Issues short-lived RS256 access tokens: {@code sub} = user id, {@code roles} = [role],
 * {@code ver} = the account's token version (ADR-0031), {@code sid} = the session it belongs to
 * (ADR-0032), plus {@code iss}, {@code aud}, {@code iat}, {@code exp} and a unique {@code jti}. No
 * personal data (name, phone, email) goes into the token.
 * <p>
 * An administrator's token also carries {@code amr} = ["pwd","otp"] and {@code mfa_gen}, the factor
 * generation whose code opened the session (ADR-0037, D4), and its lifetime is the shorter of the
 * configured one, fifteen minutes and what is left of the session's absolute lifetime. An
 * administrator token is never issued without that assurance. A customer's lifetime is the
 * configured one.
 */
@Component
public class AccessTokenIssuer {

	/** No administrator token lives longer, whatever {@code access-token-ttl} says. */
	static final Duration ADMIN_MAX_TTL = Duration.ofMinutes(15);

	/** The token and the lifetime it really has, for the response's {@code expiresIn}. */
	public record Issued(String token, long expiresInSeconds) {

		/** Never the token. */
		@Override
		public String toString() {
			return "Issued[expiresInSeconds=" + expiresInSeconds + "]";
		}

	}

	private final JwtEncoder encoder;

	private final Clock clock;

	private final SecurityProperties.Jwt properties;

	private final String keyId;

	public AccessTokenIssuer(JwtEncoder encoder, Clock clock, SecurityProperties properties, JwtSigningKey key) {
		this.encoder = encoder;
		this.clock = clock;
		this.properties = properties.jwt();
		this.keyId = key.keyId();
	}

	/**
	 * @param tokenVersion the session's token version, which the caller checked equals the account's
	 * @param familyId the session (refresh family) the token belongs to; the token is honoured only
	 * while that session is live (ADR-0032)
	 * @param familyExpiresAt the session's absolute end, which an administrator token never outlives
	 * @param mfaFactorGeneration the assurance stored with the session: required for an administrator,
	 * and for nobody else
	 */
	public Issued issue(UserAccount user, int tokenVersion, UUID familyId, Instant familyExpiresAt,
			@Nullable UUID mfaFactorGeneration) {
		boolean admin = user.getRole() == Role.ADMIN;
		if (admin != (mfaFactorGeneration != null)) {
			throw new IllegalStateException(admin ? "An administrator token needs MFA assurance"
					: "Only an administrator token carries MFA assurance");
		}
		// The token's own clock has whole seconds, so state the lifetime it really has.
		Instant issuedAt = clock.instant().truncatedTo(ChronoUnit.SECONDS);
		Instant expiresAt = issuedAt.plus(admin ? shorter(properties.accessTokenTtl(), ADMIN_MAX_TTL)
				: properties.accessTokenTtl());
		if (admin && familyExpiresAt.isBefore(expiresAt)) {
			expiresAt = familyExpiresAt.truncatedTo(ChronoUnit.SECONDS);
		}
		JwtClaimsSet.Builder claims = JwtClaimsSet.builder()
			.issuer(properties.issuer())
			.audience(List.of(properties.audience()))
			.subject(user.getId().toString())
			.issuedAt(issuedAt)
			.expiresAt(expiresAt)
			.id(UUID.randomUUID().toString())
			.claim(JwtConfig.ROLES_CLAIM, List.of(user.getRole().name()))
			.claim(JwtConfig.VERSION_CLAIM, tokenVersion)
			.claim(JwtConfig.SESSION_CLAIM, familyId.toString());
		if (mfaFactorGeneration != null) {
			claims.claim(JwtConfig.AMR_CLAIM, JwtConfig.MFA_METHODS)
				.claim(JwtConfig.MFA_GENERATION_CLAIM, mfaFactorGeneration.toString());
		}
		JwsHeader header = JwsHeader.with(SignatureAlgorithm.RS256).keyId(keyId).build();
		String token = encoder.encode(JwtEncoderParameters.from(header, claims.build())).getTokenValue();
		return new Issued(token, Math.max(0, Duration.between(issuedAt, expiresAt).toSeconds()));
	}

	private static Duration shorter(Duration a, Duration b) {
		return a.compareTo(b) <= 0 ? a : b;
	}

}
