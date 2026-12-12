package com.bakedandbrowned.identity.dto;

import java.util.UUID;

/**
 * Contract {@code AuthResponse}; {@code expiresIn} is the access token's lifetime in seconds and
 * {@code sessionId} the refresh family's id (ADR-0038): an identifier, never a credential.
 */
public record AuthResponse(String accessToken, String tokenType, long expiresIn, UserResponse user, UUID sessionId) {

	public static AuthResponse bearer(String accessToken, long expiresIn, UserResponse user, UUID sessionId) {
		return new AuthResponse(accessToken, "Bearer", expiresIn, user, sessionId);
	}

	/** Never print the token. */
	@Override
	public String toString() {
		return "AuthResponse[user=" + user.id() + "]";
	}

}
