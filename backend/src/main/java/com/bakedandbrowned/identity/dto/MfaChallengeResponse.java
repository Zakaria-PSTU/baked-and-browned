package com.bakedandbrowned.identity.dto;

/**
 * Contract {@code MfaChallengeResponse}, HTTP 202 from {@code POST /auth/login}: the password was
 * right and a one-time code is still needed. {@code mfaRequired} is always true, so a client can tell
 * this from an {@code AuthResponse} without guessing. No access token, no cookies.
 */
public record MfaChallengeResponse(boolean mfaRequired, String challengeToken, long expiresIn) {

	public static MfaChallengeResponse of(String challengeToken, long expiresIn) {
		return new MfaChallengeResponse(true, challengeToken, expiresIn);
	}

	/** Never print the challenge. */
	@Override
	public String toString() {
		return "MfaChallengeResponse[expiresIn=" + expiresIn + "]";
	}

}
