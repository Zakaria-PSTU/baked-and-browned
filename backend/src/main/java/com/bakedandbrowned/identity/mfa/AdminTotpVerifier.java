package com.bakedandbrowned.identity.mfa;

import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Checks a one-time code against an account's ACTIVE factor, with the replay counter and the
 * durable attempt limit every path shares (ADR-0037). Sign-in ({@code AdminMfaChallenges}) and the operator
 * commands use it. The caller must already have verified the password.
 * <p>
 * A refusal is a returned {@link Verification}, not an exception, so the counted failure and its
 * audit record commit. An exception means nothing was accepted or counted.
 * <p>
 * <b>Transactions.</b> Without one, {@link #verify} runs in its own. Inside a caller's it takes
 * part (deliberately not {@code REQUIRES_NEW}: slice 8B must commit the proof together with the
 * session it opens), so the caller:
 * <ul>
 * <li>decides whether the used-up time step, the counted failure and their audit records persist: it
 * must commit for a refusal too, and rolling back an acceptance makes the code usable again, so no
 * session may outlive that rollback;</li>
 * <li>must let a thrown exception roll the transaction back; it is marked rollback-only, and only
 * the {@code admin.mfa_operation_failed} record survives;</li>
 * <li>holds the account's MFA lock until it ends, must use the default read-committed isolation and
 * must follow the lock order of ADR-0037, D6.</li>
 * </ul>
 */
@Service
public class AdminTotpVerifier {

	public enum Status {

		ACCEPTED,

		INVALID_CODE,

		REPLAYED,

		/** The account is paused; the code was not looked at. */
		THROTTLED,

		/** No active factor. */
		NOT_ENROLLED,

		/** Not an enabled ADMIN. */
		NOT_ELIGIBLE,

		/**
		 * Only when the caller named a deadline ({@link #verify(UUID, String, Instant)}): the proof was
		 * evaluated at or after it. The code was not looked at and nothing was counted, consumed or audited.
		 */
		EXPIRED

	}

	/**
	 * @param generation the factor that accepted the code, only when accepted
	 * @param retryAt when the pause ends, only when throttled
	 * @param evaluatedAt the one instant this verification judged the proof at: the pause, the deadline,
	 * the time step and the replay counter all used it. Set when the account was evaluated at all,
	 * that is for every status except {@code NOT_ELIGIBLE}.
	 */
	public record Verification(Status status, @Nullable UUID generation, @Nullable Instant retryAt,
			@Nullable Instant evaluatedAt) {

		private static Verification refused(Status status) {
			return new Verification(status, null, null, null);
		}

		private static Verification refused(Status status, Instant evaluatedAt) {
			return new Verification(status, null, null, evaluatedAt);
		}

	}

	private final AdminTotpStore store;

	private final MfaKeyringSource keyrings;

	private final TotpSecretCipher cipher;

	private final MfaAudit audit;

	private final Clock clock;

	private final TransactionTemplate transaction;

	AdminTotpVerifier(AdminTotpStore store, MfaKeyringSource keyrings, TotpSecretCipher cipher, MfaAudit audit,
			Clock clock, PlatformTransactionManager transactionManager) {
		this.store = store;
		this.keyrings = keyrings;
		this.cipher = cipher;
		this.audit = audit;
		this.clock = clock;
		this.transaction = new TransactionTemplate(transactionManager);
	}

	public Verification verify(UUID userId, String code) {
		return verify(userId, code, null);
	}

	/**
	 * As {@link #verify(UUID, String)}, for a proof that is only good before {@code validUntil} (a
	 * sign-in challenge's end). The deadline is judged at {@link Verification#evaluatedAt()}, which is
	 * read once the keyring is loaded and the account locked, and right before the code is evaluated:
	 * a keyring that took long to load cannot let an expired proof through. A proof evaluated at or
	 * after the deadline is {@link Status#EXPIRED}: its code is not looked at, so no time step is
	 * used up and no failure is counted. {@code null} means no deadline.
	 */
	public Verification verify(UUID userId, String code, @Nullable Instant validUntil) {
		try {
			return Objects.requireNonNull(transaction.execute(status -> check(userId, code, validUntil)));
		}
		catch (RuntimeException ex) {
			audit.recordFailure("verification", userId, ex);
			throw ex;
		}
	}

	private Verification check(UUID userId, String code, @Nullable Instant validUntil) {
		MfaKeyring keyring = keyrings.load();
		store.lockAccount(userId);
		boolean eligible = store.readAccountForShare(userId)
			.map(account -> account.admin() && account.enabled())
			.orElse(false);
		if (!eligible) {
			return refused(userId, Verification.refused(Status.NOT_ELIGIBLE));
		}
		// The authoritative instant: after the (possibly slow) keyring load and under the account's lock.
		Instant now = clock.instant();
		if (validUntil != null && !now.isBefore(validUntil)) {
			return Verification.refused(Status.EXPIRED, now); // the caller records why; nothing here was counted
		}
		var pausedUntil = store.pausedUntil(userId, now);
		if (pausedUntil.isPresent()) {
			return refused(userId, new Verification(Status.THROTTLED, null, pausedUntil.get(), now));
		}
		var factor = store.readFactorForUpdate(userId).filter(AdminTotpStore.Factor::active).orElse(null);
		if (factor == null) {
			return refused(userId, Verification.refused(Status.NOT_ENROLLED, now));
		}
		byte[] secret = cipher.open(keyring, userId, factor.generation(), factor.secret());
		Totp.Match match;
		try {
			match = Totp.match(secret, code, now, factor.lastAcceptedStep());
		}
		finally {
			Arrays.fill(secret, (byte) 0);
		}
		if (match.outcome() == Totp.Outcome.ACCEPTED
				&& store.advanceStep(userId, factor.generation(), match.step()) == 1) {
			store.clearFailures(userId);
			audit.record(MfaAudit.VERIFICATION_SUCCEEDED, userId, null,
					Map.of("generation", factor.generation().toString()));
			return new Verification(Status.ACCEPTED, factor.generation(), null, now);
		}
		store.countFailure(userId, now);
		return refused(userId, Verification.refused(
				match.outcome() == Totp.Outcome.INVALID ? Status.INVALID_CODE : Status.REPLAYED, now));
	}

	private Verification refused(UUID userId, Verification verification) {
		audit.record(MfaAudit.VERIFICATION_REFUSED, userId, verification.status().name(), Map.of());
		return verification;
	}

}
