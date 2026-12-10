package com.bakedandbrowned.identity.service;

/**
 * An administrator's password was correct and an active factor exists: the one-time challenge to
 * answer at {@code /auth/mfa/verify}. There is no session yet.
 *
 * @param token returned once; only its hash is stored
 * @param expiresInSeconds how long it can still be answered
 */
public record MfaChallenge(String token, long expiresInSeconds) implements LoginResult {

	/** Never the token. */
	@Override
	public String toString() {
		return "MfaChallenge[expiresInSeconds=" + expiresInSeconds + "]";
	}

}
