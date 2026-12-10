package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiFunction;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Operator-assisted TOTP enrollment of an enabled ADMIN (ADR-0037, D3). It exists only under the
 * {@code provision-admin} profile, which serves no web traffic. Every step needs the account's own
 * password; none of them creates a session.
 * <ul>
 * <li><b>Begin</b> stores an encrypted PENDING factor for ten minutes, delivers its secret once and
 * then, in a second transaction, records the delivery as finalized. It replaces only an expired
 * pending factor, never an ACTIVE one.</li>
 * <li><b>Confirm</b> activates a factor whose delivery was finalized, for a current code, which is
 * thereby used up. A delivery that failed or was interrupted leaves nothing confirmable, whether or
 * not cleaning up worked.</li>
 * <li><b>Cancel</b> removes a pending factor.</li>
 * </ul>
 * Every outcome is audited. A refusal commits what it counted and is then thrown as
 * {@link MfaRefusedException}; an operational failure rolls everything back.
 * <p>
 * Each operation owns its transactions and refuses to run inside a caller's: a secret must be
 * delivered only after its factor has committed, and a counted refusal must not be rolled back by
 * someone else. These are offline operator operations: whoever can run them already controls the
 * host and the database, and password attempts made here are audited but not rate limited.
 */
@Service
@Profile("provision-admin")
public class AdminTotpEnrollment {

	private static final int MAX_PASSWORD_LENGTH = 128;

	private static final Logger log = LoggerFactory.getLogger(AdminTotpEnrollment.class);

	/** A begun enrollment: confirm it before {@code expiresAt}. */
	public record Started(UUID userId, UUID generation, Instant expiresAt) {
	}

	/** What a transaction decided; a refusal is reported only after it has committed. */
	private record Decision<T>(@Nullable T value, @Nullable MfaRefusedException refusal) {
	}

	/** What compensation after a failed delivery is known to have left behind. */
	private enum PendingFactor {

		REMOVED, ACTIVE, UNKNOWN

	}

	private final AdminTotpStore store;

	private final MfaKeyringSource keyrings;

	private final TotpSecretCipher cipher;

	private final MfaAudit audit;

	private final PasswordEncoder passwordEncoder;

	private final Clock clock;

	private final TransactionTemplate transaction;

	private final SecureRandom random = new SecureRandom();

	AdminTotpEnrollment(AdminTotpStore store, MfaKeyringSource keyrings, TotpSecretCipher cipher, MfaAudit audit,
			PasswordEncoder passwordEncoder, Clock clock, PlatformTransactionManager transactionManager) {
		this.store = store;
		this.keyrings = keyrings;
		this.cipher = cipher;
		this.audit = audit;
		this.passwordEncoder = passwordEncoder;
		this.clock = clock;
		this.transaction = new TransactionTemplate(transactionManager);
	}

	/**
	 * @param identifier the ADMIN's phone (+880 form) or email
	 * @param delivery where the new secret is written, once
	 */
	public Started begin(String identifier, String password, SecretDelivery delivery) {
		TransactionBoundary.requireNone("Beginning an enrollment");
		SecretDelivery.Reservation destination = reserve(delivery);
		byte[] secret = Totp.newSecret(random);
		try {
			Started started;
			try {
				started = inTransaction("begin",
						(keyring, subject) -> beginPending(keyring, subject, identifier, password, secret));
			}
			catch (RuntimeException ex) {
				if (!discard(destination)) {
					log.error("No secret was written, but the empty file {} could not be removed; delete it by hand",
							destination.location());
				}
				throw ex;
			}
			deliver(destination, started, secret);
			return started;
		}
		finally {
			Arrays.fill(secret, (byte) 0);
		}
	}

	/** Activates the pending factor with a current code; returns the account id. */
	public UUID confirm(String identifier, String password, String code) {
		TransactionBoundary.requireNone("Confirming an enrollment");
		return inTransaction("confirm", (keyring, subject) -> {
			Decision<UUID> account = authenticate("confirm", subject, identifier, password);
			UUID userId = account.value();
			if (userId == null) {
				return account;
			}
			Instant now = clock.instant();
			if (store.pausedUntil(userId, now).isPresent()) {
				return refuse("confirm", userId, "THROTTLED",
						"Too many wrong codes for this account; wait 15 minutes and try again.");
			}
			AdminTotpStore.Factor factor = store.readFactorForUpdate(userId).orElse(null);
			if (factor == null) {
				return noPending(userId, "confirm");
			}
			if (factor.active()) {
				return alreadyEnrolled(userId, "confirm");
			}
			if (expired(factor, now)) {
				return refuse("confirm", userId, "ENROLLMENT_EXPIRED",
						"The pending enrollment has expired; begin again.");
			}
			if (!factor.deliveryFinalized()) {
				// The code is not looked at, so nothing is counted.
				return refuse("confirm", userId, "DELIVERY_NOT_FINALIZED",
						"The delivery of this enrollment's secret was not completed, so it cannot be confirmed. Cancel "
								+ "it, delete any secret file left behind and begin again.");
			}
			if (factor.failedConfirmations() >= MfaPolicy.PENDING_FAILURE_LIMIT) {
				return refuse("confirm", userId, "ATTEMPTS_EXHAUSTED",
						"This pending enrollment has had too many wrong codes; cancel it and begin again.");
			}
			byte[] secret = cipher.open(keyring, userId, factor.generation(), factor.secret());
			Totp.Match match;
			try {
				match = Totp.match(secret, code, now, factor.lastAcceptedStep());
			}
			finally {
				Arrays.fill(secret, (byte) 0);
			}
			if (match.outcome() != Totp.Outcome.ACCEPTED) {
				store.countFailedConfirmation(userId, factor.generation());
				store.countFailure(userId, now);
				return refuse("confirm", userId, "INVALID_CODE", "The code is not correct.");
			}
			requireOne(store.activate(userId, factor.generation(), now, match.step()));
			store.clearFailures(userId);
			audit.record(MfaAudit.ENROLLMENT_CONFIRMED, userId, null,
					Map.of("generation", factor.generation().toString()));
			return new Decision<>(userId, null);
		});
	}

	/** Removes the account's pending factor, expired or not; returns the account id. */
	public UUID cancel(String identifier, String password) {
		TransactionBoundary.requireNone("Cancelling an enrollment");
		return inTransaction("cancel", (keyring, subject) -> {
			Decision<UUID> account = authenticate("cancel", subject, identifier, password);
			UUID userId = account.value();
			if (userId == null) {
				return account;
			}
			AdminTotpStore.Factor factor = store.readFactorForUpdate(userId).orElse(null);
			if (factor == null) {
				return noPending(userId, "cancel");
			}
			if (factor.active()) {
				return alreadyEnrolled(userId, "cancel");
			}
			requireOne(store.deletePending(userId, factor.generation()));
			audit.record(MfaAudit.ENROLLMENT_CANCELLED, userId, null,
					Map.of("generation", factor.generation().toString()));
			return new Decision<>(userId, null);
		});
	}

	private Decision<Started> beginPending(MfaKeyring keyring, AtomicReference<UUID> subject, String identifier,
			String password, byte[] secret) {
		Decision<UUID> account = authenticate("begin", subject, identifier, password);
		UUID userId = account.value();
		if (userId == null) {
			return new Decision<>(null, account.refusal());
		}
		Instant now = clock.instant();
		AdminTotpStore.Factor existing = store.readFactorForUpdate(userId).orElse(null);
		if (existing != null) {
			if (existing.active()) {
				return alreadyEnrolled(userId, "begin");
			}
			if (!expired(existing, now)) {
				return refuse("begin", userId, "ENROLLMENT_PENDING",
						"An enrollment is already pending; confirm it, cancel it or let it expire.");
			}
			requireOne(store.deletePending(userId, existing.generation()));
		}
		UUID generation = UUID.randomUUID();
		Instant expiresAt = now.plus(MfaPolicy.PENDING_TTL);
		SealedSecret sealed = cipher.seal(keyring, userId, generation, secret);
		store.insertPending(userId, generation, sealed, expiresAt);
		audit.record(MfaAudit.ENROLLMENT_STARTED, userId, null,
				Map.of("generation", generation.toString(), "keyId", sealed.keyId()));
		return new Decision<>(new Started(userId, generation, expiresAt), null);
	}

	/**
	 * Takes the account lock, then verifies the password before saying anything about the account:
	 * an unknown account, a wrong password, a customer and a disabled ADMIN get the same message.
	 */
	private Decision<UUID> authenticate(String operation, AtomicReference<UUID> subject, String identifier,
			String password) {
		UUID userId = store.findUserId(identifier.strip()).orElse(null);
		subject.set(userId);
		AdminTotpStore.Account account = null;
		if (userId != null) {
			store.lockAccount(userId);
			account = store.readAccountForShare(userId).orElse(null);
		}
		boolean bounded = password.length() <= MAX_PASSWORD_LENGTH;
		if (account == null) {
			if (bounded) {
				// Spend the same time as a real check, so timing does not reveal the account.
				passwordEncoder.encode(password);
			}
			return rejected(operation, null, "ACCOUNT_NOT_FOUND");
		}
		if (!bounded || !passwordEncoder.matches(password, account.passwordHash())) {
			return rejected(operation, userId, "BAD_PASSWORD");
		}
		if (!account.admin()) {
			return rejected(operation, userId, "NOT_ADMIN");
		}
		if (!account.enabled()) {
			return rejected(operation, userId, "ACCOUNT_DISABLED");
		}
		return new Decision<>(userId, null);
	}

	private <T> Decision<T> rejected(String operation, @Nullable UUID userId, String code) {
		return refuse(operation, userId, code, "The account could not be authenticated as an enabled ADMIN.");
	}

	private <T> Decision<T> noPending(UUID userId, String operation) {
		return refuse(operation, userId, "NO_PENDING_ENROLLMENT", "No enrollment is pending for this account.");
	}

	private <T> Decision<T> alreadyEnrolled(UUID userId, String operation) {
		return refuse(operation, userId, "ALREADY_ENROLLED",
				"This account already has an active factor; enrollment never replaces it.");
	}

	private <T> Decision<T> refuse(String operation, @Nullable UUID userId, String code, String message) {
		audit.record(MfaAudit.ENROLLMENT_REFUSED, userId, code, Map.of("operation", operation));
		return new Decision<>(null, new MfaRefusedException(code, message));
	}

	/**
	 * Runs one operation in one transaction. The keyring is loaded first, so a missing or unusable
	 * one denies the operation before anything is read or written. {@code work} names the account it
	 * is about as soon as it knows it, so that a failure is recorded against it.
	 */
	private <T> T inTransaction(String operation,
			BiFunction<MfaKeyring, AtomicReference<UUID>, Decision<T>> work) {
		Decision<T> decision;
		AtomicReference<UUID> subject = new AtomicReference<>();
		try {
			decision = Objects.requireNonNull(transaction.execute(status -> work.apply(keyrings.load(), subject)));
		}
		catch (RuntimeException ex) {
			audit.recordFailure(operation, subject.get(), ex);
			throw ex;
		}
		MfaRefusedException refusal = decision.refusal();
		if (refusal != null) {
			throw refusal;
		}
		return Objects.requireNonNull(decision.value());
	}

	private SecretDelivery.Reservation reserve(SecretDelivery delivery) {
		try {
			return delivery.reserve();
		}
		catch (IOException ex) {
			transaction.executeWithoutResult(status -> audit.record(MfaAudit.ENROLLMENT_REFUSED, null,
					"DELIVERY_UNAVAILABLE", Map.of("operation", "begin")));
			throw new MfaRefusedException("DELIVERY_UNAVAILABLE", "The secret cannot be delivered privately ("
					+ ex.getClass().getSimpleName() + ": " + ex.getMessage() + "). Nothing was enrolled.");
		}
	}

	/**
	 * Writes the secret of a committed pending factor and records that it arrived, or compensates and
	 * says what is left.
	 */
	private void deliver(SecretDelivery.Reservation destination, Started started, byte[] secret) {
		byte[] content = null;
		try {
			content = enrollmentText(started, secret);
			destination.deliver(content);
			finalizeDelivery(started);
		}
		catch (IOException | RuntimeException ex) {
			throw compensate(destination, started, ex.getClass().getSimpleName());
		}
		finally {
			if (content != null) {
				Arrays.fill(content, (byte) 0);
			}
		}
	}

	/**
	 * Makes the pending factor confirmable, only after its secret has been written out. The marker and
	 * its audit record commit together or not at all.
	 */
	private void finalizeDelivery(Started started) {
		transaction.executeWithoutResult(status -> {
			UUID userId = started.userId();
			store.lockAccount(userId);
			if (store.markDelivered(userId, started.generation(), clock.instant()) != 1) {
				throw new IllegalStateException("The pending enrollment was replaced or removed during delivery");
			}
			audit.record(MfaAudit.ENROLLMENT_DELIVERED, userId, null,
					Map.of("generation", started.generation().toString()));
		});
	}

	/**
	 * A committed pending factor whose secret may not have reached the operator must not stay
	 * usable. Abandonment is claimed, in the audit and to the operator, only when both the file and
	 * the factor are known to be gone.
	 */
	private MfaRefusedException compensate(SecretDelivery.Reservation destination, Started started, String failure) {
		boolean fileRemoved = discard(destination);
		PendingFactor pending = removePending(started, fileRemoved);
		if (fileRemoved && pending == PendingFactor.REMOVED) {
			return new MfaRefusedException("DELIVERY_FAILED", "Delivery of the secret could not be completed (" + failure
					+ "). Its file and the pending enrollment were removed; start again.");
		}
		StringBuilder message = new StringBuilder("Delivery of the secret could not be completed (").append(failure)
			.append("), and cleaning up is NOT complete.");
		if (!fileRemoved) {
			message.append(" The file ")
				.append(destination.location())
				.append(" may still exist and hold the secret: delete it by hand and check that it is gone.");
		}
		switch (pending) {
			case REMOVED -> message.append(" The pending enrollment was removed, so that secret cannot be confirmed.");
			case UNKNOWN -> message
				.append(" The pending enrollment may still exist: do not confirm it; run mfa-enroll-cancel for this "
						+ "account until it reports success or that nothing is pending. It expires at ")
				.append(started.expiresAt())
				.append('.');
			case ACTIVE -> message.append(" The factor is already ACTIVE: treat its secret as exposed. Have "
					+ "another administrator reset it as a suspected compromise (mfa-reset); see the README.");
		}
		return new MfaRefusedException("DELIVERY_CLEANUP_FAILED", message.toString());
	}

	private PendingFactor removePending(Started started, boolean fileRemoved) {
		UUID userId = started.userId();
		UUID generation = started.generation();
		try {
			return Objects.requireNonNull(transaction.execute(status -> {
				store.lockAccount(userId);
				boolean active = store.deletePending(userId, generation) != 1 && store.readFactorForUpdate(userId)
					.filter(factor -> factor.active() && factor.generation().equals(generation))
					.isPresent();
				PendingFactor pending = active ? PendingFactor.ACTIVE : PendingFactor.REMOVED;
				boolean clean = fileRemoved && pending == PendingFactor.REMOVED;
				audit.record(clean ? MfaAudit.ENROLLMENT_ABANDONED : MfaAudit.ENROLLMENT_CLEANUP_FAILED, userId,
						"DELIVERY_FAILED", cleanupDetails(generation, fileRemoved, pending));
				return pending;
			}));
		}
		catch (RuntimeException ex) {
			log.error("Removing the pending enrollment of account {} failed ({})", userId, ex.getClass().getName());
			audit.recordSeparately(MfaAudit.ENROLLMENT_CLEANUP_FAILED, userId, "DELIVERY_FAILED",
					cleanupDetails(generation, fileRemoved, PendingFactor.UNKNOWN));
			return PendingFactor.UNKNOWN;
		}
	}

	private static Map<String, Object> cleanupDetails(UUID generation, boolean fileRemoved, PendingFactor pending) {
		return Map.of("generation", generation.toString(), "fileRemoved", fileRemoved, "pendingFactor",
				pending.name());
	}

	/** True only if the destination reports that nothing is left. */
	private static boolean discard(SecretDelivery.Reservation destination) {
		try {
			return destination.discard();
		}
		catch (RuntimeException ex) {
			log.error("Discarding the secret file failed ({})", ex.getClass().getName());
			return false;
		}
	}

	private static boolean expired(AdminTotpStore.Factor factor, Instant now) {
		Instant expiresAt = factor.pendingExpiresAt();
		return expiresAt == null || !expiresAt.isAfter(now);
	}

	private static void requireOne(int rows) {
		if (rows != 1) {
			throw new IllegalStateException("The factor changed while it was locked");
		}
	}

	/**
	 * The one-time file: the secret in Base32 and what an authenticator needs for manual entry.
	 * Assembled as bytes, so the secret never becomes a string; the caller overwrites the result.
	 */
	private static byte[] enrollmentText(Started started, byte[] secret) {
		byte[] before = """
				# Baked & Browned administrator TOTP enrollment. This file holds a secret: enter it in the
				# authenticator by hand (never paste it into a web page), confirm, then delete this file.
				secret=""".getBytes(StandardCharsets.US_ASCII);
		byte[] after = """

				type=time-based
				algorithm=SHA1
				digits=%d
				period=%d
				account-id=%s
				confirm-before=%s
				""".formatted(Totp.DIGITS, Totp.PERIOD_SECONDS, started.userId(), started.expiresAt())
			.getBytes(StandardCharsets.US_ASCII);
		char[] encoded = Totp.base32(secret);
		byte[] content = Arrays.copyOf(before, before.length + encoded.length + after.length);
		for (int i = 0; i < encoded.length; i++) {
			content[before.length + i] = (byte) encoded[i];
		}
		System.arraycopy(after, 0, content, before.length + encoded.length, after.length);
		Arrays.fill(encoded, '\0');
		return content;
	}

}
