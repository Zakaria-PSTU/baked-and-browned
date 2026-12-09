package com.bakedandbrowned.identity.mfa;

import java.time.Clock;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes login challenges a day after they expired, a bounded batch at a time. Idempotent and safe
 * to run concurrently.
 */
@Component
public class AdminMfaChallengeCleanup {

	private static final Logger log = LoggerFactory.getLogger(AdminMfaChallengeCleanup.class);

	private final AdminMfaChallengeStore challenges;

	private final Clock clock;

	AdminMfaChallengeCleanup(AdminMfaChallengeStore challenges, Clock clock) {
		this.challenges = challenges;
		this.clock = clock;
	}

	@Scheduled(cron = "0 */15 * * * *", zone = "Asia/Dhaka")
	void scheduledPurge() {
		int deleted = purge();
		if (deleted > 0) {
			log.info("Deleted {} expired MFA challenges", deleted);
		}
	}

	/** Returns the number of challenges deleted. */
	public int purge() {
		return challenges.purgeExpiredBefore(clock.instant().minus(MfaPolicy.CHALLENGE_RETENTION),
				MfaPolicy.CHALLENGE_PURGE_BATCH);
	}

}
