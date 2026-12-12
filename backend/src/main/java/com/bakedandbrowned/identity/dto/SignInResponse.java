package com.bakedandbrowned.identity.dto;

import java.util.List;
import java.util.UUID;

/**
 * Contract {@code SignInResponse}: an {@link AuthResponse} plus what the sign-in sweep did
 * (ADR-0038, section 6).
 *
 * @param revokedSessionIds carried sessions confirmed revoked; a missing id means unknown, not active
 * @param sweepComplete false if a carried candidate was left unprocessed
 */
public record SignInResponse(String accessToken, String tokenType, long expiresIn, UserResponse user, UUID sessionId,
		List<UUID> revokedSessionIds, boolean sweepComplete) {

	public static SignInResponse of(AuthResponse session, List<UUID> revokedSessionIds, boolean sweepComplete) {
		return new SignInResponse(session.accessToken(), session.tokenType(), session.expiresIn(), session.user(),
				session.sessionId(), List.copyOf(revokedSessionIds), sweepComplete);
	}

	/** Never print the token. */
	@Override
	public String toString() {
		return "SignInResponse[user=" + user.id() + "]";
	}

}
