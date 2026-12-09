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

	private MfaPolicy() {
	}

}
