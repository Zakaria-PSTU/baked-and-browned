package com.bakedandbrowned.identity.mfa;

import java.time.Duration;

/** The limits approved in ADR-0037. Deliberately not configurable. */
final class MfaPolicy {

	/** Consecutive failed codes after which the account is paused. */
	static final int ACCOUNT_FAILURE_LIMIT = 10;

	static final Duration COOLDOWN = Duration.ofMinutes(15);

	/** How long a begun enrollment can be confirmed. */
	static final Duration PENDING_TTL = Duration.ofMinutes(10);

	/** Wrong codes one pending enrollment survives. */
	static final int PENDING_FAILURE_LIMIT = 5;

	/** How long a login challenge can be answered. V22 refuses a longer one. */
	static final Duration CHALLENGE_TTL = Duration.ofMinutes(5);

	/** Wrong codes one login challenge survives. V22 refuses a live challenge with more. */
	static final int CHALLENGE_FAILURE_LIMIT = 5;

	/** How long a challenge is kept after it has expired. */
	static final Duration CHALLENGE_RETENTION = Duration.ofHours(24);

	/** The most challenges one cleanup run removes. */
	static final int CHALLENGE_PURGE_BATCH = 1000;

	private MfaPolicy() {
	}

}
