package com.bakedandbrowned.identity.mfa;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.identity.service.OpaqueTokens;

/**
 * The login challenge of ADR-0037, D4: proof that an ADMIN's password was verified, to be answered
 * once with a one-time code. It creates no session itself: {@code AuthService} does, in the same transaction, for an accepted proof.
 * <ul>
 * <li>The token is returned once; only its SHA-256 hash is stored.</li>
 * <li>It lasts five minutes, survives at most five wrong codes, and an account has one live
 * challenge: issuing another ends the previous one.</li>
 * <li>It is bound to the factor generation and the account's token version, so a factor
 * replacement, a disable, or a role, password or security-generation change leaves it unusable,
 * however the change was made.</li>
 * <li>Codes are checked by {@link AdminTotpVerifier}, so the replay counter and the account-wide
 * pause are the same as everywhere else. A new challenge resets neither.</li>
 * </ul>
 * <b>Transactions</b> are as for {@link AdminTotpVerifier#verify}: without one, each operation runs
 * in its own; inside a caller's it takes part. A refusal is a returned value, which the caller must
 * commit so that what was counted or ended stays so. A session opened for an accepted proof must
 * commit with it. The caller holds the account's lock until it ends and must not already hold a
 * refresh-family lock.
 * <p>
 * Lock order: the account's lock, its {@code users} row (shared), its factor row, then the
 * challenge row.
 */
@Service
public class AdminMfaChallenges {

	/** Longer than any token issued; anything longer is not hashed. */
	private static final int MAX_TOKEN_LENGTH = 128;

	public enum IssueStatus {

		ISSUED,

		/** Not an enabled ADMIN. */
		NOT_ELIGIBLE,

		/** The account changed since its password was verified. */
		STALE,

		/** No active factor. */
		NOT_ENROLLED

	}

	/**
	 * @param token the challenge to hand out once, only when issued
	 * @param expiresAt only when issued
	 */
	public record Issuance(IssueStatus status, @Nullable String token, @Nullable Instant expiresAt) {

		/** Never the token. */
		@Override
		public String toString() {
			return "Issuance[status=" + status + ", expiresAt=" + expiresAt + "]";
		}

	}

	public enum RedemptionStatus {

		ACCEPTED,

		INVALID_CODE,

		REPLAYED,

		/** The account is paused; neither the code was looked at nor the challenge charged. */
		THROTTLED,

		/** No challenge has this token. Nothing is written. */
		UNKNOWN,

		/** Already answered, replaced, or out of attempts. */
		ENDED,

		EXPIRED,

		/** The account or its factor changed since the challenge was issued. */
		STALE

	}

	/**
	 * What an accepted challenge proved, for the session that is to be opened with it.
	 *
	 * @param verifiedAt the instant the code was evaluated at, after the keyring was loaded and under the
	 * account's lock: the challenge was unexpired then, and the time step, the replay counter, the
	 * challenge's consumption and the session's assurance all carry this same instant
	 */
	public record Proof(UUID userId, UUID factorGeneration, int tokenVersion, Instant verifiedAt) {
	}

	/**
	 * @param proof only when accepted
	 * @param retryAt when the pause ends, only when throttled
	 */
	public record Redemption(RedemptionStatus status, @Nullable Proof proof, @Nullable Instant retryAt) {

		private static Redemption refused(RedemptionStatus status) {
			return new Redemption(status, null, null);
		}

	}

	private final AdminTotpStore factors;

	private final AdminMfaChallengeStore challenges;

	private final AdminTotpVerifier verifier;

	private final MfaAudit audit;

	private final Clock clock;

	private final TransactionTemplate transaction;

	AdminMfaChallenges(AdminTotpStore factors, AdminMfaChallengeStore challenges, AdminTotpVerifier verifier,
			MfaAudit audit, Clock clock, PlatformTransactionManager transactionManager) {
		this.factors = factors;
		this.challenges = challenges;
		this.verifier = verifier;
		this.audit = audit;
		this.clock = clock;
		this.transaction = new TransactionTemplate(transactionManager);
	}

	/**
	 * A new challenge for an account whose password the caller has just verified, ending any live one.
	 *
	 * @param verifiedTokenVersion the account's token version as read with the verified password hash
	 */
	public Issuance issue(UUID userId, int verifiedTokenVersion) {
		try {
			return Objects.requireNonNull(transaction.execute(status -> create(userId, verifiedTokenVersion)));
		}
		catch (RuntimeException ex) {
			audit.recordFailure("challenge-issue", userId, ex);
			throw ex;
		}
	}

	/** Answers a challenge with a code. Accepted at most once per challenge. */
	public Redemption redeem(@Nullable String token, String code) {
		if (token == null || token.isEmpty() || token.length() > MAX_TOKEN_LENGTH) {
			return Redemption.refused(RedemptionStatus.UNKNOWN);
		}
		String hash = OpaqueTokens.sha256Hex(token);
		UUID[] subject = new UUID[1];
		try {
			return Objects.requireNonNull(transaction.execute(status -> {
				subject[0] = challenges.findUserId(hash).orElse(null);
				return subject[0] == null ? Redemption.refused(RedemptionStatus.UNKNOWN)
						: answer(subject[0], hash, code);
			}));
		}
		catch (RuntimeException ex) {
			audit.recordFailure("challenge-redemption", subject[0], ex);
			throw ex;
		}
	}

	private Issuance create(UUID userId, int verifiedTokenVersion) {
		factors.lockAccount(userId);
		AdminTotpStore.Account account = factors.readAccountForShare(userId).orElse(null);
		if (account == null || !account.admin() || !account.enabled()) {
			return notIssued(userId, IssueStatus.NOT_ELIGIBLE);
		}
		if (account.tokenVersion() != verifiedTokenVersion) {
			return notIssued(userId, IssueStatus.STALE);
		}
		AdminTotpStore.Factor factor = factors.readFactorForUpdate(userId)
			.filter(AdminTotpStore.Factor::active)
			.orElse(null);
		if (factor == null) {
			return notIssued(userId, IssueStatus.NOT_ENROLLED);
		}
		Instant now = clock.instant();
		Instant expiresAt = now.plus(MfaPolicy.CHALLENGE_TTL);
		String token = OpaqueTokens.generate();
		challenges.invalidateLive(userId, now);
		challenges.insert(OpaqueTokens.sha256Hex(token), userId, factor.generation(), account.tokenVersion(), now,
				expiresAt);
		audit.record(MfaAudit.CHALLENGE_ISSUED, userId, null, Map.of("generation", factor.generation().toString()));
		return new Issuance(IssueStatus.ISSUED, token, expiresAt);
	}

	private Issuance notIssued(UUID userId, IssueStatus status) {
		audit.record(MfaAudit.CHALLENGE_REFUSED, userId, status.name(), Map.of("operation", "issue"));
		return new Issuance(status, null, null);
	}

	private Redemption answer(UUID userId, String hash, String code) {
		factors.lockAccount(userId);
		AdminTotpStore.Account account = factors.readAccountForShare(userId).orElse(null);
		AdminTotpStore.Factor factor = factors.readFactorForUpdate(userId).orElse(null);
		AdminMfaChallengeStore.Challenge challenge = challenges.readForUpdate(hash).orElse(null);
		if (challenge == null) {
			return Redemption.refused(RedemptionStatus.UNKNOWN);
		}
		if (challenge.ended()) {
			return refused(userId, RedemptionStatus.ENDED);
		}
		// An early refusal only: it spares the keyring load for a challenge that is already over. It is
		// not authoritative, because loading the keyring can take long; the verifier judges the end again.
		Instant now = clock.instant();
		if (!challenge.expiresAt().isAfter(now)) {
			return refused(userId, RedemptionStatus.EXPIRED);
		}
		if (account == null || !account.admin() || !account.enabled()
				|| account.tokenVersion() != challenge.tokenVersion() || factor == null || !factor.active()
				|| !factor.generation().equals(challenge.factorGeneration())) {
			requireOne(challenges.invalidate(challenge.id(), now));
			return refused(userId, RedemptionStatus.STALE);
		}
		// The verifier counts, audits and throttles; the account lock keeps what was just checked true.
		// It also judges the challenge's end, at the one instant at which it evaluates the code: that
		// instant is the proof's time, the time step's, the consumption's and the session's.
		AdminTotpVerifier.Verification verification = verifier.verify(userId, code, challenge.expiresAt());
		Instant evaluatedAt = verification.evaluatedAt();
		return switch (verification.status()) {
			case ACCEPTED -> {
				Instant provenAt = Objects.requireNonNull(evaluatedAt);
				requireOne(challenges.consume(challenge.id(), provenAt));
				yield new Redemption(RedemptionStatus.ACCEPTED,
						new Proof(userId, challenge.factorGeneration(), challenge.tokenVersion(), provenAt), null);
			}
			case EXPIRED -> refused(userId, RedemptionStatus.EXPIRED);
			case INVALID_CODE -> failed(challenge, Objects.requireNonNull(evaluatedAt), RedemptionStatus.INVALID_CODE);
			case REPLAYED -> failed(challenge, Objects.requireNonNull(evaluatedAt), RedemptionStatus.REPLAYED);
			case THROTTLED -> new Redemption(RedemptionStatus.THROTTLED, null, verification.retryAt());
			case NOT_ENROLLED, NOT_ELIGIBLE ->
				throw new IllegalStateException("The account changed while it was locked");
		};
	}

	private Redemption failed(AdminMfaChallengeStore.Challenge challenge, Instant at, RedemptionStatus status) {
		requireOne(challenges.countFailure(challenge.id(), at));
		return Redemption.refused(status);
	}

	private Redemption refused(UUID userId, RedemptionStatus status) {
		audit.record(MfaAudit.CHALLENGE_REFUSED, userId, status.name(), Map.of("operation", "redeem"));
		return Redemption.refused(status);
	}

	private static void requireOne(int rows) {
		if (rows != 1) {
			throw new IllegalStateException("The challenge changed while it was locked");
		}
	}

}
