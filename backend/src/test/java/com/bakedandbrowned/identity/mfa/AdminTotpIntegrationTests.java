package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.assertj.core.api.Assertions.fail;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.UnexpectedRollbackException;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.IntegrationTest;

/**
 * Enrollment, verification, throttling and rewrapping against PostgreSQL, with a controlled clock
 * and a synthetic keyring held in memory, so that none of it depends on the platform; reading keyring
 * files is covered elsewhere. The services are built here because enrollment exists only under the
 * operator profile; the command itself is covered by {@code AdminMfaCommandIntegrationTests}.
 */
@IntegrationTest
@ExtendWith(OutputCaptureExtension.class)
class AdminTotpIntegrationTests {

	private static final String PASSWORD = "correct horse battery";

	private static final String PHONE = "+8801711000301";

	private static final String EMAIL = "mfa.admin@example.test";

	@Autowired
	private JdbcTemplate jdbc;

	@Autowired
	private AdminTotpStore store;

	@Autowired
	private TotpSecretCipher cipher;

	@Autowired
	private MfaAudit audit;

	@Autowired
	private PasswordEncoder passwordEncoder;

	@Autowired
	private PlatformTransactionManager transactionManager;

	@Autowired
	private ApplicationContext context;

	@TempDir
	Path temp;

	private final TestClock clock = new TestClock(Instant.parse("2026-12-08T04:00:05Z"));

	private final String keyA = MfaTestFiles.newKey();

	private final String keyB = MfaTestFiles.newKey();

	private final Delivery delivery = new Delivery();

	private AdminTotpEnrollment enrollment;

	private AdminTotpVerifier verifier;

	private UUID admin;

	@BeforeEach
	void setUp() {
		reset();
		admin = user(PHONE, EMAIL, "ADMIN");
		useKeyring("active=a", "key.a=" + keyA);
	}

	@AfterEach
	void reset() {
		jdbc.execute("TRUNCATE users, audit_events CASCADE");
	}

	// ------------------------------------------------------------------ enrollment

	@Test
	void theWebApplicationHasNoEnrollmentOperation() {
		assertThat(context.getBeanNamesForType(AdminTotpEnrollment.class)).isEmpty();
	}

	@Test
	void beginsAndConfirmsLeavingOnlyCiphertextBehind(CapturedOutput output) {
		// While the secret is still being written, nothing says it has arrived.
		delivery.whileDelivering = () -> assertThat(factor()).containsEntry("delivery_finalized_at", null);
		AdminTotpEnrollment.Started started = enrollment.begin(PHONE, PASSWORD, delivery);

		assertThat(started.userId()).isEqualTo(admin);
		assertThat(started.expiresAt()).isEqualTo(clock.instant().plus(Duration.ofMinutes(10)));
		Map<String, Object> pending = factor();
		assertThat(pending).containsEntry("state", "PENDING")
			.containsEntry("key_id", "a")
			.containsEntry("generation", started.generation())
			.containsEntry("last_accepted_step", null)
			.containsEntry("confirmed_at", null);
		assertThat((byte[]) pending.get("nonce")).hasSize(12);
		byte[] secret = delivery.secret();
		assertThat(secret).hasSize(20);
		assertThat(pending.get("delivery_finalized_at")).isNotNull();

		// The email form of the identifier works too.
		assertThat(enrollment.confirm(EMAIL, PASSWORD, code(secret))).isEqualTo(admin);

		assertThat(factor()).containsEntry("state", "ACTIVE")
			.containsEntry("generation", started.generation())
			.containsEntry("pending_expires_at", null)
			.containsEntry("last_accepted_step", Totp.stepAt(clock.instant()));
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED, MfaAudit.ENROLLMENT_DELIVERED,
				MfaAudit.ENROLLMENT_CONFIRMED);

		String stored = jdbc.queryForObject("""
				SELECT (SELECT string_agg(to_jsonb(f)::text, '') FROM admin_totp_factors f)
				    || (SELECT string_agg(to_jsonb(e)::text, '') FROM audit_events e)""", String.class);
		String base32 = new String(Totp.base32(secret));
		assertThat(stored).doesNotContain(base32, HexFormat.of().formatHex(secret),
				Base64.getEncoder().encodeToString(secret), PASSWORD, keyA);
		assertThat(output.getAll()).doesNotContain(base32, PASSWORD, keyA);
	}

	@Test
	void theConfirmationCodeIsUsedUp() {
		byte[] secret = enroll();

		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.REPLAYED);
		clock.advance(Duration.ofSeconds(30));
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
	}

	@Test
	void anActiveFactorIsNeverReplacedOrRemoved() {
		byte[] secret = enroll();
		Map<String, Object> active = factor();

		refused("ALREADY_ENROLLED", () -> enrollment.begin(PHONE, PASSWORD, delivery));
		refused("ALREADY_ENROLLED", () -> enrollment.confirm(PHONE, PASSWORD, code(secret)));
		refused("ALREADY_ENROLLED", () -> enrollment.cancel(PHONE, PASSWORD));

		assertThat(factor()).usingRecursiveComparison().isEqualTo(active);
		assertThat(delivery.discarded).isTrue();
	}

	@Test
	void aPendingFactorIsReplacedOnlyAfterItExpiresOrIsCancelled() {
		UUID first = enrollment.begin(PHONE, PASSWORD, delivery).generation();
		byte[] firstSecret = delivery.secret();
		refused("ENROLLMENT_PENDING", () -> enrollment.begin(PHONE, PASSWORD, new Delivery()));
		assertThat(factor()).containsEntry("generation", first);

		clock.advance(Duration.ofMinutes(10));
		refused("ENROLLMENT_EXPIRED", () -> enrollment.confirm(PHONE, PASSWORD, code(firstSecret)));
		UUID second = enrollment.begin(PHONE, PASSWORD, delivery).generation();
		assertThat(second).isNotEqualTo(first);
		assertThat(delivery.secret()).isNotEqualTo(firstSecret);

		assertThat(enrollment.cancel(PHONE, PASSWORD)).isEqualTo(admin);
		assertThat(factorCount()).isZero();
		refused("NO_PENDING_ENROLLMENT", () -> enrollment.confirm(PHONE, PASSWORD, "000000"));
		refused("NO_PENDING_ENROLLMENT", () -> enrollment.cancel(PHONE, PASSWORD));
		enrollment.begin(PHONE, PASSWORD, delivery);
		assertThat(factorCount()).isEqualTo(1);
		assertThat(actions()).contains(MfaAudit.ENROLLMENT_CANCELLED);
	}

	@Test
	void aPendingFactorCanBeConfirmedUntilTheLastSecond() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		clock.advance(Duration.ofMinutes(10).minusSeconds(1));

		enrollment.confirm(PHONE, PASSWORD, code(delivery.secret()));

		assertThat(factor()).containsEntry("state", "ACTIVE");
	}

	@Test
	void onlyAnEnabledAdminWithTheirPasswordCanEnroll() {
		user("+8801711000302", null, "CUSTOMER");
		user("+8801711000303", null, "ADMIN");
		jdbc.update("UPDATE users SET enabled = FALSE WHERE phone = '+8801711000303'");

		List<String> messages = new ArrayList<>();
		messages.add(refused("ACCOUNT_NOT_FOUND", () -> enrollment.begin("+8801799999999", PASSWORD, delivery)));
		messages.add(refused("ACCOUNT_NOT_FOUND", () -> enrollment.begin("not-an-identifier", PASSWORD, delivery)));
		messages.add(refused("BAD_PASSWORD", () -> enrollment.begin(PHONE, "wrong-password-123", delivery)));
		messages.add(refused("BAD_PASSWORD", () -> enrollment.begin(PHONE, "x".repeat(129), delivery)));
		messages.add(refused("NOT_ADMIN", () -> enrollment.begin("+8801711000302", PASSWORD, delivery)));
		messages.add(refused("ACCOUNT_DISABLED", () -> enrollment.begin("+8801711000303", PASSWORD, delivery)));

		assertThat(messages).containsOnly("The account could not be authenticated as an enabled ADMIN.");
		assertThat(factorCount()).isZero();
		assertThat(delivery.content).isNull();
		assertThat(actions()).hasSize(6).containsOnly(MfaAudit.ENROLLMENT_REFUSED);
		// A password guess is not a code guess: the code budget is untouched.
		assertThat(failures()).isZero();
	}

	@Test
	void confirmationNeedsThePasswordAndAStillEnabledAdmin() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		String code = code(delivery.secret());

		refused("BAD_PASSWORD", () -> enrollment.confirm(PHONE, "wrong-password-123", code));
		jdbc.update("UPDATE users SET enabled = FALSE WHERE id = ?", admin);
		refused("ACCOUNT_DISABLED", () -> enrollment.confirm(PHONE, PASSWORD, code));

		assertThat(factor()).containsEntry("state", "PENDING");
	}

	@Test
	void aPendingFactorSurvivesFiveWrongCodes() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		byte[] secret = delivery.secret();
		for (int i = 0; i < 5; i++) {
			refused("INVALID_CODE", () -> enrollment.confirm(PHONE, PASSWORD, wrongCode(secret)));
		}
		assertThat(factor()).containsEntry("failed_confirmations", 5);
		assertThat(failures()).isEqualTo(5);

		refused("ATTEMPTS_EXHAUSTED", () -> enrollment.confirm(PHONE, PASSWORD, code(secret)));
		assertThat(failures()).isEqualTo(5);
		refused("ENROLLMENT_PENDING", () -> enrollment.begin(PHONE, PASSWORD, new Delivery()));
	}

	@Test
	void aNewEnrollmentDoesNotResetTheAccountBudget() {
		for (int generation = 0; generation < 2; generation++) {
			enrollment.begin(PHONE, PASSWORD, delivery);
			for (int i = 0; i < 5; i++) {
				refused("INVALID_CODE", () -> enrollment.confirm(PHONE, PASSWORD, wrongCode(delivery.secret())));
			}
			enrollment.cancel(PHONE, PASSWORD);
		}
		enrollment.begin(PHONE, PASSWORD, delivery);

		refused("THROTTLED", () -> enrollment.confirm(PHONE, PASSWORD, code(delivery.secret())));

		assertThat(factor()).containsEntry("state", "PENDING").containsEntry("failed_confirmations", 0);
		assertThat(failures()).isEqualTo(10);
	}

	@Test
	void aDeliveryThatCannotBePrivateEnrollsNothing() {
		SecretDelivery unavailable = () -> {
			throw new IOException("no private destination");
		};

		refused("DELIVERY_UNAVAILABLE", () -> enrollment.begin(PHONE, PASSWORD, unavailable));

		assertThat(factorCount()).isZero();
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_REFUSED);
	}

	@Test
	void anUnsupportedPlatformOrFileSystemGetsNoSecretFileAndNoFactor() {
		Path target = temp.resolve("enrollment");
		for (MfaHost host : List.of(new MfaHost("Windows 11", path -> "NTFS"), new MfaHost("Linux", path -> "nfs4"),
				new MfaHost(null, path -> "ext4"))) {
			refused("DELIVERY_UNAVAILABLE", () -> enrollment.begin(PHONE, PASSWORD, new PrivateSecretFile(target, host)));
		}

		assertThat(target).doesNotExist();
		assertThat(factorCount()).isZero();
		assertThat(actions()).containsOnly(MfaAudit.ENROLLMENT_REFUSED);
	}

	@Test
	void aKeyringOnAnUnsupportedPlatformEnrollsNothingAndDeliversNothing() {
		MfaHost windows = new MfaHost("Windows 11", path -> "NTFS");
		build(new MfaKeyringSource("") {
			@Override
			MfaKeyring load() {
				return MfaKeyring.load(temp.resolve("keyring"), windows);
			}
		});

		assertThatThrownBy(() -> enrollment.begin(PHONE, PASSWORD, delivery))
			.isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");

		assertThat(factorCount()).isZero();
		assertThat(delivery.content).isNull();
		assertThat(delivery.discarded).isTrue();
	}

	@Test
	void aFailedDeliveryAbandonsThePendingFactor() {
		delivery.failure = new IOException("disk full");

		refused("DELIVERY_FAILED", () -> enrollment.begin(PHONE, PASSWORD, delivery));

		assertThat(factorCount()).isZero();
		assertThat(delivery.discarded).isTrue();
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED, MfaAudit.ENROLLMENT_ABANDONED);
	}

	// ------------------------------------------------------------------ compensation

	@Test
	void aFileThatCannotBeRemovedIsNotReportedAsAbandoned() {
		delivery.failure = new IOException("disk full");
		delivery.removable = false;

		String message = refused("DELIVERY_FAILED", "DELIVERY_CLEANUP_FAILED",
				() -> enrollment.begin(PHONE, PASSWORD, delivery));

		assertThat(message).contains("NOT complete", Delivery.LOCATION, "delete it by hand", "cannot be confirmed")
			.doesNotContain("start again");
		assertThat(factorCount()).isZero();
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED, MfaAudit.ENROLLMENT_CLEANUP_FAILED);
		assertThat(cleanupDetails()).containsExactly("false REMOVED");
	}

	@Test
	void aDiscardThatThrowsCountsAsNotRemoved() {
		delivery.failure = new IOException("disk full");
		delivery.discardFailure = new SecurityException("denied");

		String message = refused("DELIVERY_FAILED", "DELIVERY_CLEANUP_FAILED",
				() -> enrollment.begin(PHONE, PASSWORD, delivery));

		assertThat(message).contains("delete it by hand");
		assertThat(cleanupDetails()).containsExactly("false REMOVED");
	}

	@Test
	void aPendingFactorThatCannotBeRemovedIsNotReportedAsAbandoned() {
		delivery.failure = new IOException("disk full");
		AtomicReference<MfaRefusedException> refusal = new AtomicReference<>();

		withFactorDeleteOutage(() -> refusal.set(catchThrowableOfType(MfaRefusedException.class,
				() -> enrollment.begin(PHONE, PASSWORD, delivery))));

		assertThat(refusal.get().code()).isEqualTo("DELIVERY_CLEANUP_FAILED");
		assertThat(refusal.get().getMessage())
			.contains("NOT complete", "may still exist", "do not confirm", "mfa-enroll-cancel",
					clock.instant().plus(Duration.ofMinutes(10)).toString())
			.doesNotContain("delete it by hand", "were removed");
		assertThat(factor()).containsEntry("state", "PENDING");
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED, MfaAudit.ENROLLMENT_CLEANUP_FAILED);
		assertThat(cleanupDetails()).containsExactly("true UNKNOWN");
		// The recovery the message gives works once the database does.
		assertThat(enrollment.cancel(PHONE, PASSWORD)).isEqualTo(admin);
		assertThat(factorCount()).isZero();
	}

	@Test
	void whenNothingCanBeCleanedUpOrAuditedBothAreReported(CapturedOutput output) {
		delivery.failure = new IOException("disk full");
		delivery.removable = false;
		AtomicReference<MfaRefusedException> refusal = new AtomicReference<>();

		withAuditOutage(List.of(MfaAudit.ENROLLMENT_ABANDONED, MfaAudit.ENROLLMENT_CLEANUP_FAILED),
				() -> refusal.set(catchThrowableOfType(MfaRefusedException.class,
						() -> enrollment.begin(PHONE, PASSWORD, delivery))));

		assertThat(refusal.get().code()).isEqualTo("DELIVERY_CLEANUP_FAILED");
		assertThat(refusal.get().getMessage()).contains("delete it by hand", "do not confirm");
		// The removal and its record are one transaction, so the factor is still there.
		assertThat(factor()).containsEntry("state", "PENDING");
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED);
		assertThat(output.getAll()).contains("could not be audited").doesNotContain(PASSWORD, keyA);
	}

	// ------------------------------------------------------------------ delivery finalization

	@Test
	void aPartlyWrittenSecretIsNeverConfirmableEvenIfNothingCanBeRemoved() throws IOException {
		Path target = temp.resolve("enrollment");
		// A real file, cut off after the secret line, which then cannot be removed.
		SecretDelivery truncating = () -> new SecretDelivery.Reservation() {
			@Override
			public String location() {
				return target.toString();
			}

			@Override
			public void deliver(byte[] bytes) throws IOException {
				String text = new String(bytes, StandardCharsets.US_ASCII);
				Files.write(target, Arrays.copyOf(bytes, text.indexOf("type=time-based")));
				throw new IOException("disk full");
			}

			@Override
			public boolean discard() {
				return false;
			}
		};
		AtomicReference<MfaRefusedException> refusal = new AtomicReference<>();

		withFactorDeleteOutage(() -> refusal.set(catchThrowableOfType(MfaRefusedException.class,
				() -> enrollment.begin(PHONE, PASSWORD, truncating))));

		assertThat(refusal.get().code()).isEqualTo("DELIVERY_CLEANUP_FAILED");
		assertThat(cleanupDetails()).containsExactly("false UNKNOWN");
		// The operator holds a complete secret and a right code, and the factor is still there.
		assertNeverConfirmable(secretIn(Files.readAllBytes(target)));
	}

	@Test
	void aDeliveryCutShortWithNoCleanupAtAllIsNeverConfirmable() {
		class ProcessStopped extends Error {
			private static final long serialVersionUID = 1L;
		}
		delivery.whileDelivering = () -> {
			throw new ProcessStopped();
		};

		assertThatThrownBy(() -> enrollment.begin(PHONE, PASSWORD, delivery)).isInstanceOf(ProcessStopped.class);

		assertThat(delivery.discarded).isFalse();
		assertNeverConfirmable(delivery.secret());
	}

	@Test
	void aDeliveryThatCannotBeAuditedIsNotFinalized() {
		withAuditOutage(List.of(MfaAudit.ENROLLMENT_DELIVERED),
				() -> refused("DELIVERY_FAILED", () -> enrollment.begin(PHONE, PASSWORD, delivery)));

		assertThat(factorCount()).isZero();
		assertThat(delivery.discarded).isTrue();
		assertThat(actions()).containsExactly(MfaAudit.ENROLLMENT_STARTED, MfaAudit.ENROLLMENT_ABANDONED);
	}

	@Test
	void anUnauditableDeliveryThatCannotBeCleanedUpIsNeverConfirmable() {
		AtomicReference<MfaRefusedException> refusal = new AtomicReference<>();

		withAuditOutage(
				List.of(MfaAudit.ENROLLMENT_DELIVERED, MfaAudit.ENROLLMENT_ABANDONED,
						MfaAudit.ENROLLMENT_CLEANUP_FAILED),
				() -> refusal.set(catchThrowableOfType(MfaRefusedException.class,
						() -> enrollment.begin(PHONE, PASSWORD, delivery))));

		assertThat(refusal.get().code()).isEqualTo("DELIVERY_CLEANUP_FAILED");
		assertThat(refusal.get().getMessage()).contains("do not confirm");
		assertNeverConfirmable(delivery.secret());
	}

	@Test
	void aConfirmationArrivingDuringDeliveryIsRefused() throws Exception {
		CountDownLatch written = new CountDownLatch(1);
		CountDownLatch finish = new CountDownLatch(1);
		delivery.whileDelivering = () -> {
			written.countDown();
			await(finish);
		};
		ExecutorService executor = Executors.newSingleThreadExecutor();
		try {
			Future<AdminTotpEnrollment.Started> begun = executor
				.submit(() -> enrollment.begin(PHONE, PASSWORD, delivery));
			await(written);
			String code = code(delivery.secret());

			refused("DELIVERY_NOT_FINALIZED", () -> enrollment.confirm(PHONE, PASSWORD, code));
			assertThat(factor()).containsEntry("state", "PENDING");

			finish.countDown();
			begun.get(30, TimeUnit.SECONDS);
			// The refused attempt used nothing up.
			assertThat(enrollment.confirm(PHONE, PASSWORD, code)).isEqualTo(admin);
		}
		finally {
			finish.countDown();
			executor.shutdownNow();
		}
	}

	@Test
	void aDeliveryOvertakenByANewEnrollmentFinalizesNothing() {
		Delivery newer = new Delivery();
		delivery.whileDelivering = () -> {
			enrollment.cancel(PHONE, PASSWORD);
			enrollment.begin(PHONE, PASSWORD, newer);
		};

		refused("DELIVERY_FAILED", () -> enrollment.begin(PHONE, PASSWORD, delivery));

		assertThat(delivery.discarded).isTrue();
		assertThat(newer.discarded).isFalse();
		refused("INVALID_CODE", () -> enrollment.confirm(PHONE, PASSWORD, wrongCode(newer.secret())));
		assertThat(enrollment.confirm(PHONE, PASSWORD, code(newer.secret()))).isEqualTo(admin);
	}

	@Test
	void aFinalizationWhoseCommitReplyIsLostIsCleanedUp() {
		AdminTotpEnrollment losing = losingTheReplyToFinalization(() -> {
		});

		refused("DELIVERY_FAILED", () -> losing.begin(PHONE, PASSWORD, delivery));

		assertThat(factorCount()).isZero();
		assertThat(delivery.discarded).isTrue();
	}

	/**
	 * The one case where a command that reported failure leaves a confirmable factor: the marker did
	 * commit, which happens only after the whole secret was written, and the removal then failed.
	 */
	@Test
	void aLostCommitReplyFollowedByAFailedRemovalLeavesTheFinalizedFactor() {
		AdminTotpEnrollment losing = losingTheReplyToFinalization(() -> {
		});
		AtomicReference<MfaRefusedException> refusal = new AtomicReference<>();

		withFactorDeleteOutage(() -> refusal.set(catchThrowableOfType(MfaRefusedException.class,
				() -> losing.begin(PHONE, PASSWORD, delivery))));

		assertThat(refusal.get().getMessage()).contains("NOT complete", "do not confirm", "mfa-enroll-cancel");
		assertThat(factor()).containsEntry("state", "PENDING").doesNotContainEntry("delivery_finalized_at", null);
	}

	@Test
	void aFactorActivatedBeforeCleanupIsReportedAsActive() {
		AdminTotpEnrollment losing = losingTheReplyToFinalization(
				() -> enrollment.confirm(PHONE, PASSWORD, code(delivery.secret())));

		String message = refused("DELIVERY_FAILED", "DELIVERY_CLEANUP_FAILED",
				() -> losing.begin(PHONE, PASSWORD, delivery));

		assertThat(message).contains("already ACTIVE", "exposed");
		assertThat(factor()).containsEntry("state", "ACTIVE");
		assertThat(actions()).doesNotContain(MfaAudit.ENROLLMENT_ABANDONED);
		assertThat(cleanupDetails()).containsExactly("true ACTIVE");
	}

	@Test
	void theDeliveredBufferIsOverwrittenOnSuccessAndFailure() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		assertThat(delivery.passed).isNotNull().containsOnly(0);

		enrollment.cancel(PHONE, PASSWORD);
		delivery.failure = new IOException("disk full");
		refused("DELIVERY_FAILED", () -> enrollment.begin(PHONE, PASSWORD, delivery));
		assertThat(delivery.passed).isNotNull().containsOnly(0);
	}

	// ------------------------------------------------------------------ transaction boundaries

	@Test
	void enrollmentAndRewrapRefuseToJoinACallersTransaction() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		String code = code(delivery.secret());
		Delivery other = new Delivery();
		List<String> before = actions();

		for (Runnable operation : List.<Runnable>of(() -> enrollment.begin(PHONE, PASSWORD, other),
				() -> enrollment.confirm(PHONE, PASSWORD, code), () -> enrollment.cancel(PHONE, PASSWORD),
				() -> rewrap().rewrapAll())) {
			assertThatThrownBy(() -> outer().executeWithoutResult(status -> operation.run()))
				.isInstanceOf(IllegalStateException.class)
				.hasMessageContaining("must not run inside a transaction");
		}

		assertThat(other.reserved).isFalse();
		assertThat(factor()).containsEntry("state", "PENDING");
		assertThat(actions()).isEqualTo(before);
	}

	@Test
	void verificationCommitsOrRollsBackWithItsCaller() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);
		Object step = factor().get("last_accepted_step");

		// The caller fails after the proof, as session creation might: nothing is used up.
		assertThatThrownBy(() -> outer().executeWithoutResult(status -> {
			assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
			throw new IllegalStateException("session creation failed");
		})).hasMessage("session creation failed");
		assertThat(factor().get("last_accepted_step")).isEqualTo(step);
		assertThat(actions()).doesNotContain(MfaAudit.VERIFICATION_SUCCEEDED);

		outer().executeWithoutResult(status -> assertThat(verifier.verify(admin, code).status())
			.isEqualTo(AdminTotpVerifier.Status.ACCEPTED));
		assertThat(factor().get("last_accepted_step")).isEqualTo(Totp.stepAt(clock.instant()));
		assertThat(actions()).containsOnlyOnce(MfaAudit.VERIFICATION_SUCCEEDED);
	}

	@Test
	void aRefusalIsCountedOnlyIfTheCallerCommits() {
		byte[] secret = enroll();
		String wrong = wrongCode(secret);

		outer().executeWithoutResult(status -> {
			verifier.verify(admin, wrong);
			status.setRollbackOnly();
		});
		assertThat(failures()).isZero();

		outer().executeWithoutResult(status -> verifier.verify(admin, wrong));
		assertThat(failures()).isEqualTo(1);
		assertThat(actions()).containsOnlyOnce(MfaAudit.VERIFICATION_REFUSED);
	}

	@Test
	void aFailedVerificationDoomsTheCallersTransaction() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);

		// The caller swallows the failure and tries to commit anyway.
		withAuditOutage(List.of(MfaAudit.VERIFICATION_SUCCEEDED),
				() -> assertThatThrownBy(() -> outer()
					.executeWithoutResult(status -> assertThatThrownBy(() -> verifier.verify(admin, code))
						.hasMessageContaining("simulated audit outage")))
					.isInstanceOf(UnexpectedRollbackException.class));

		assertThat(actions()).contains(MfaAudit.OPERATION_FAILED);
		assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
	}

	@Test
	void theAccountStaysLockedUntilTheCallerEnds() throws Exception {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);
		ExecutorService executor = Executors.newSingleThreadExecutor();
		try {
			AtomicReference<Future<AdminTotpVerifier.Status>> second = new AtomicReference<>();

			outer().executeWithoutResult(status -> {
				assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
				second.set(executor.submit(() -> verifier.verify(admin, code).status()));
				awaitLockWaiters(1);
			});

			assertThat(second.get().get(30, TimeUnit.SECONDS)).isEqualTo(AdminTotpVerifier.Status.REPLAYED);
		}
		finally {
			executor.shutdownNow();
		}
	}

	// ------------------------------------------------------------------ non-disclosure

	@Test
	void oneTimeCodesNeverReachTheLogOrTheAudit(CapturedOutput output) {
		enrollment.begin(PHONE, PASSWORD, delivery);
		byte[] secret = delivery.secret();
		long step = Totp.stepAt(clock.instant());
		List<String> wrong = List.of("739158", "402867", "915384", "268491", "583026")
			.stream()
			.filter(candidate -> !List
				.of(Totp.code(secret, step - 1), Totp.code(secret, step), Totp.code(secret, step + 1),
						Totp.code(secret, step + 2), Totp.code(secret, step + 3))
				.contains(candidate))
			.toList();
		List<String> submitted = new ArrayList<>(wrong.subList(0, 2));
		List<String> messages = new ArrayList<>();

		messages.add(refused("INVALID_CODE", () -> enrollment.confirm(PHONE, PASSWORD, wrong.get(0))));
		String confirmed = code(secret);
		submitted.add(confirmed);
		enrollment.confirm(PHONE, PASSWORD, confirmed);
		messages.add(verifier.verify(admin, confirmed).toString());
		messages.add(verifier.verify(admin, wrong.get(1)).toString());
		clock.advance(Duration.ofSeconds(30));
		String accepted = code(secret);
		submitted.add(accepted);
		messages.add(verifier.verify(admin, accepted).toString());
		// The failure path, with a code that would have been right.
		jdbc.update("UPDATE admin_totp_factors SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1)");
		clock.advance(Duration.ofSeconds(30));
		String undecryptable = code(secret);
		submitted.add(undecryptable);
		messages.add(catchThrowableOfType(MfaUnavailableException.class, () -> verifier.verify(admin, undecryptable))
			.getMessage());

		String audited = String.join("\n", jdbc
			.queryForList("SELECT coalesce(reason, '') || ' ' || details::text FROM audit_events", String.class));
		for (String code : submitted) {
			// A whole word: six digits inside an id or a timestamp fraction are not a disclosure.
			Pattern word = Pattern.compile("(?<![0-9A-Za-z])" + code + "(?![0-9A-Za-z])");
			assertThat(output.getAll()).doesNotContainPattern(word);
			assertThat(audited).doesNotContainPattern(word);
			assertThat(String.join("\n", messages)).doesNotContainPattern(word);
		}
		assertThat(jdbc.queryForList("SELECT DISTINCT jsonb_object_keys(details) FROM audit_events", String.class))
			.isSubsetOf("generation", "keyId", "operation", "processAccount");
	}

	@Test
	void parallelBeginsStoreOnePendingFactor() throws Exception {
		Delivery other = new Delivery();

		List<Object> outcomes = whileAccountLocked(admin, List.of(() -> outcome(() -> enrollment.begin(PHONE, PASSWORD, delivery)),
				() -> outcome(() -> enrollment.begin(PHONE, PASSWORD, other))));

		assertThat(outcomes).filteredOn(AdminTotpEnrollment.Started.class::isInstance).hasSize(1);
		assertThat(outcomes).filteredOn("ENROLLMENT_PENDING"::equals).hasSize(1);
		assertThat(factorCount()).isEqualTo(1);
		assertThat(delivery.content == null).isNotEqualTo(other.content == null);
	}

	@Test
	void parallelConfirmationsActivateOnce() throws Exception {
		enrollment.begin(PHONE, PASSWORD, delivery);
		String code = code(delivery.secret());
		Callable<Object> confirm = () -> outcome(() -> enrollment.confirm(PHONE, PASSWORD, code));

		List<Object> outcomes = whileAccountLocked(admin, List.of(confirm, confirm));

		assertThat(outcomes).containsExactlyInAnyOrder(admin, "ALREADY_ENROLLED");
	}

	// ------------------------------------------------------------------ audit and rollback

	@Test
	void anEnrollmentThatCannotBeAuditedDoesNotHappen() {
		withAuditOutage(List.of(MfaAudit.ENROLLMENT_STARTED),
				() -> assertThatThrownBy(() -> enrollment.begin(PHONE, PASSWORD, delivery))
					.hasMessageContaining("simulated audit outage"));
		assertThat(factorCount()).isZero();
		assertThat(delivery.content).isNull();
		assertThat(delivery.discarded).isTrue();

		enrollment.begin(PHONE, PASSWORD, delivery);
		String code = code(delivery.secret());
		withAuditOutage(List.of(MfaAudit.ENROLLMENT_CONFIRMED),
				() -> assertThatThrownBy(() -> enrollment.confirm(PHONE, PASSWORD, code))
					.hasMessageContaining("simulated audit outage"));
		assertThat(factor()).containsEntry("state", "PENDING").containsEntry("last_accepted_step", null);
		assertThat(actions()).contains(MfaAudit.OPERATION_FAILED);

		// The code was not used up by the rolled-back attempt.
		enrollment.confirm(PHONE, PASSWORD, code);
		assertThat(factor()).containsEntry("state", "ACTIVE");
	}

	@Test
	void aCodeWhoseAcceptanceCannotBeAuditedIsNotAccepted() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);
		Object before = factor().get("last_accepted_step");

		withAuditOutage(List.of(MfaAudit.VERIFICATION_SUCCEEDED),
				() -> assertThatThrownBy(() -> verifier.verify(admin, code))
					.hasMessageContaining("simulated audit outage"));

		assertThat(factor().get("last_accepted_step")).isEqualTo(before);
		assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
	}

	// ------------------------------------------------------------------ verification

	@Test
	void verifiesOnlyAnEnabledAdminsActiveFactor() {
		assertThat(verifier.verify(admin, "123456").status()).isEqualTo(AdminTotpVerifier.Status.NOT_ENROLLED);
		enrollment.begin(PHONE, PASSWORD, delivery);
		assertThat(verifier.verify(admin, code(delivery.secret())).status())
			.isEqualTo(AdminTotpVerifier.Status.NOT_ENROLLED);
		UUID generation = factorGeneration();
		enrollment.confirm(PHONE, PASSWORD, code(delivery.secret()));
		clock.advance(Duration.ofSeconds(30));
		String code = code(delivery.secret());

		assertThat(verifier.verify(UUID.randomUUID(), code).status())
			.isEqualTo(AdminTotpVerifier.Status.NOT_ELIGIBLE);
		jdbc.update("UPDATE users SET enabled = FALSE WHERE id = ?", admin);
		assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.NOT_ELIGIBLE);
		jdbc.update("UPDATE users SET enabled = TRUE, role = 'CUSTOMER' WHERE id = ?", admin);
		assertThat(verifier.verify(admin, code).status()).isEqualTo(AdminTotpVerifier.Status.NOT_ELIGIBLE);
		jdbc.update("UPDATE users SET role = 'ADMIN' WHERE id = ?", admin);

		AdminTotpVerifier.Verification accepted = verifier.verify(admin, code);
		assertThat(accepted.status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
		assertThat(accepted.generation()).isEqualTo(generation);
	}

	@Test
	void countsWrongAndReplayedCodesUntilOneIsAccepted() {
		byte[] secret = enroll();
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.REPLAYED);
		assertThat(verifier.verify(admin, wrongCode(secret)).status())
			.isEqualTo(AdminTotpVerifier.Status.INVALID_CODE);
		assertThat(failures()).isEqualTo(2);

		clock.advance(Duration.ofSeconds(30));
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);

		assertThat(failures()).isZero();
		assertThat(actions()).contains(MfaAudit.VERIFICATION_REFUSED, MfaAudit.VERIFICATION_SUCCEEDED);
	}

	@Test
	void pausesAfterTenFailuresWithoutExtendingThePause() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		for (int i = 0; i < 10; i++) {
			assertThat(verifier.verify(admin, wrongCode(secret)).status())
				.isEqualTo(AdminTotpVerifier.Status.INVALID_CODE);
		}
		Instant pausedUntil = clock.instant().plus(Duration.ofMinutes(15));

		clock.advance(Duration.ofMinutes(14));
		// A new instance, as after a restart: the pause is in the database.
		useKeyring("active=a", "key.a=" + keyA);
		AdminTotpVerifier.Verification right = verifier.verify(admin, code(secret));
		assertThat(right.status()).isEqualTo(AdminTotpVerifier.Status.THROTTLED);
		assertThat(right.retryAt()).isEqualTo(pausedUntil);
		assertThat(verifier.verify(admin, wrongCode(secret)).retryAt()).isEqualTo(pausedUntil);
		assertThat(failures()).isEqualTo(10);

		// After the pause, one more failure pauses again: only an accepted code ends the run.
		clock.advance(Duration.ofMinutes(1));
		assertThat(verifier.verify(admin, wrongCode(secret)).status())
			.isEqualTo(AdminTotpVerifier.Status.INVALID_CODE);
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.THROTTLED);

		clock.advance(Duration.ofMinutes(15));
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
		assertThat(failures()).isZero();
	}

	@Test
	void oneCodeSubmittedInParallelIsAcceptedExactlyOnce() throws Exception {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);
		Callable<Object> verify = () -> verifier.verify(admin, code).status();

		List<Object> outcomes = whileAccountLocked(admin, List.of(verify, verify, verify, verify));

		assertThat(outcomes).containsExactlyInAnyOrder(AdminTotpVerifier.Status.ACCEPTED,
				AdminTotpVerifier.Status.REPLAYED, AdminTotpVerifier.Status.REPLAYED,
				AdminTotpVerifier.Status.REPLAYED);
	}

	@Test
	void parallelFailuresAreAllCounted() throws Exception {
		byte[] secret = enroll();
		String wrong = wrongCode(secret);
		Callable<Object> verify = () -> verifier.verify(admin, wrong).status();

		whileAccountLocked(admin, List.of(verify, verify, verify, verify));

		assertThat(failures()).isEqualTo(4);
	}

	// ------------------------------------------------------------------ keys

	@Test
	void aMissingKeyDeniesEveryOperation() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		String code = code(secret);

		useKeyring("active=b", "key.b=" + keyB);
		assertThatThrownBy(() -> verifier.verify(admin, code)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("no key 'a'");
		build(new MfaKeyringSource(""));
		assertThatThrownBy(() -> verifier.verify(admin, code)).isInstanceOf(MfaUnavailableException.class);
		assertThatThrownBy(() -> enrollment.cancel(PHONE, PASSWORD)).isInstanceOf(MfaUnavailableException.class);

		assertThat(failures()).isZero();
		assertThat(actions()).contains(MfaAudit.OPERATION_FAILED);
	}

	@Test
	void aTamperedRowDeniesVerificationAndIsRecordedAgainstTheAccount() {
		byte[] secret = enroll();
		clock.advance(Duration.ofSeconds(30));
		jdbc.update("UPDATE admin_totp_factors SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1)");

		assertThatThrownBy(() -> verifier.verify(admin, code(secret))).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("failed authentication");

		assertThat(jdbc.queryForList("SELECT entity_id FROM audit_events WHERE action = ?", UUID.class,
				MfaAudit.OPERATION_FAILED))
			.containsExactly(admin);
	}

	@Test
	void aFactorCopiedToAnotherAdminDoesNotDecrypt() {
		byte[] secret = enroll();
		UUID other = user("+8801711000304", null, "ADMIN");
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                delivery_finalized_at, confirmed_at, last_accepted_step)
				SELECT ?, generation, state, envelope_version, key_id, nonce, ciphertext, delivery_finalized_at,
				       confirmed_at, last_accepted_step
				FROM admin_totp_factors WHERE user_id = ?""", other, admin);
		clock.advance(Duration.ofSeconds(30));

		assertThatThrownBy(() -> verifier.verify(other, code(secret))).isInstanceOf(MfaUnavailableException.class);
	}

	@Test
	void rewrapsEveryFactorWithoutChangingItsState() {
		byte[] secret = enroll();
		UUID pendingAdmin = user("+8801711000305", null, "ADMIN");
		Delivery pendingDelivery = new Delivery();
		enrollment.begin("+8801711000305", PASSWORD, pendingDelivery);
		List<Map<String, Object>> before = factorStates();
		List<byte[]> nonces = jdbc.queryForList("SELECT nonce FROM admin_totp_factors ORDER BY user_id", byte[].class);

		useKeyring("active=b", "key.a=" + keyA, "key.b=" + keyB);
		assertThat(rewrap().rewrapAll()).isEqualTo(new AdminTotpKeyRewrap.Summary(2, 0));
		assertThat(rewrap().rewrapAll()).isEqualTo(new AdminTotpKeyRewrap.Summary(0, 2));

		assertThat(factorStates()).usingRecursiveComparison().isEqualTo(before);
		assertThat(jdbc.queryForList("SELECT DISTINCT key_id FROM admin_totp_factors", String.class))
			.containsExactly("b");
		assertThat(jdbc.queryForList("SELECT nonce FROM admin_totp_factors ORDER BY user_id", byte[].class))
			.usingElementComparator(Arrays::compare)
			.doesNotContainAnyElementsOf(nonces);
		assertThat(actions().stream().filter(MfaAudit.FACTOR_REWRAPPED::equals)).hasSize(2);

		// The old key can now be retired: both factors still work, and used codes stay used.
		useKeyring("active=b", "key.b=" + keyB);
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.REPLAYED);
		clock.advance(Duration.ofSeconds(30));
		assertThat(verifier.verify(admin, code(secret)).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
		assertThat(enrollment.confirm("+8801711000305", PASSWORD, code(pendingDelivery.secret())))
			.isEqualTo(pendingAdmin);
	}

	@Test
	void rewrappingStopsAtAFactorItCannotDecrypt() {
		enroll();

		useKeyring("active=b", "key.b=" + keyB);
		assertThatThrownBy(() -> rewrap().rewrapAll()).isInstanceOf(MfaUnavailableException.class);

		assertThat(factor()).containsEntry("key_id", "a");
		assertThat(actions()).contains(MfaAudit.OPERATION_FAILED);
	}

	// ------------------------------------------------------------------ helpers

	private MfaKeyringSource keyrings;

	private void useKeyring(String... lines) {
		byte[] content = String.join("\n", lines).getBytes(StandardCharsets.UTF_8);
		build(new MfaKeyringSource("") {
			@Override
			MfaKeyring load() {
				return MfaKeyring.parse(content.clone());
			}
		});
	}

	private void build(MfaKeyringSource source) {
		keyrings = source;
		enrollment = new AdminTotpEnrollment(store, source, cipher, audit, passwordEncoder, clock, transactionManager);
		verifier = new AdminTotpVerifier(store, source, cipher, audit, clock, transactionManager);
	}

	private AdminTotpKeyRewrap rewrap() {
		return new AdminTotpKeyRewrap(store, keyrings, cipher, audit, transactionManager);
	}

	private byte[] enroll() {
		enrollment.begin(PHONE, PASSWORD, delivery);
		byte[] secret = delivery.secret();
		enrollment.confirm(PHONE, PASSWORD, code(secret));
		return secret;
	}

	private String code(byte[] secret) {
		return Totp.code(secret, Totp.stepAt(clock.instant()));
	}

	/** A pending factor without the marker: a right code is refused unseen, and cancel removes it. */
	private void assertNeverConfirmable(byte[] secret) {
		assertThat(factor()).containsEntry("state", "PENDING").containsEntry("delivery_finalized_at", null);

		refused("DELIVERY_NOT_FINALIZED", () -> enrollment.confirm(PHONE, PASSWORD, code(secret)));

		assertThat(factor()).containsEntry("state", "PENDING")
			.containsEntry("last_accepted_step", null)
			.containsEntry("failed_confirmations", 0);
		assertThat(failures()).isZero();
		assertThat(enrollment.cancel(PHONE, PASSWORD)).isEqualTo(admin);
		assertThat(factorCount()).isZero();
	}

	/**
	 * An enrollment whose second commit, the delivery marker, happens but is reported as failed, as
	 * when the connection drops; {@code meanwhile} runs before the failure is seen.
	 */
	private AdminTotpEnrollment losingTheReplyToFinalization(Runnable meanwhile) {
		PlatformTransactionManager losing = new PlatformTransactionManager() {
			private int commits;

			@Override
			public TransactionStatus getTransaction(TransactionDefinition definition) {
				return transactionManager.getTransaction(definition);
			}

			@Override
			public void commit(TransactionStatus status) {
				transactionManager.commit(status);
				if (++commits == 2) {
					meanwhile.run();
					throw new TransactionSystemException("simulated: the reply to the commit was lost");
				}
			}

			@Override
			public void rollback(TransactionStatus status) {
				transactionManager.rollback(status);
			}
		};
		return new AdminTotpEnrollment(store, keyrings, cipher, audit, passwordEncoder, clock, losing);
	}

	private static void await(CountDownLatch latch) {
		try {
			assertThat(latch.await(30, TimeUnit.SECONDS)).isTrue();
		}
		catch (InterruptedException ex) {
			Thread.currentThread().interrupt();
			fail("interrupted");
		}
	}

	/** Six digits that match none of the steps accepted now. */
	private String wrongCode(byte[] secret) {
		long step = Totp.stepAt(clock.instant());
		List<String> right = List.of(Totp.code(secret, step - 1), Totp.code(secret, step), Totp.code(secret, step + 1));
		return List.of("000000", "111111", "222222", "333333")
			.stream()
			.filter(candidate -> !right.contains(candidate))
			.findFirst()
			.orElseThrow();
	}

	private UUID user(String phone, String email, String role) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, email, password_hash, role)
				VALUES ('MFA Test', ?, ?, ?, ?::user_role) RETURNING id""", UUID.class, phone, email,
				passwordEncoder.encode(PASSWORD), role);
	}

	private Map<String, Object> factor() {
		Map<String, Object> row = jdbc.queryForMap("SELECT * FROM admin_totp_factors WHERE user_id = ?", admin);
		if (row.get("failed_confirmations") instanceof Number number) {
			row.put("failed_confirmations", number.intValue());
		}
		return row;
	}

	private List<Map<String, Object>> factorStates() {
		return jdbc.queryForList("""
				SELECT user_id, generation, state, pending_expires_at, delivery_finalized_at, failed_confirmations,
				       confirmed_at, last_accepted_step, created_at
				FROM admin_totp_factors ORDER BY user_id""");
	}

	private UUID factorGeneration() {
		return (UUID) factor().get("generation");
	}

	private int factorCount() {
		return jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class);
	}

	private int failures() {
		return jdbc.queryForObject(
				"SELECT coalesce(sum(consecutive_failures), 0)::int FROM admin_mfa_attempt_state WHERE user_id = ?",
				Integer.class, admin);
	}

	private List<String> actions() {
		return jdbc.queryForList("SELECT action FROM audit_events ORDER BY created_at", String.class);
	}

	/** Asserts a refusal with this audit code, also recorded, and returns its message. */
	private String refused(String code, Runnable operation) {
		return refused(code, code, operation);
	}

	/** The same where the audit reason differs from the code of the refusal. */
	private String refused(String audited, String code, Runnable operation) {
		MfaRefusedException refusal = catchThrowableOfType(MfaRefusedException.class, operation::run);
		assertThat(refusal).as(code).isNotNull();
		assertThat(refusal.code()).isEqualTo(code);
		assertThat(jdbc.queryForList("SELECT reason FROM audit_events", String.class)).contains(audited);
		return refusal.getMessage();
	}

	/** "fileRemoved pendingFactor" of each recorded incomplete cleanup. */
	private List<String> cleanupDetails() {
		return jdbc.queryForList("""
				SELECT (details->>'fileRemoved') || ' ' || (details->>'pendingFactor')
				FROM audit_events WHERE action = ?""", String.class, MfaAudit.ENROLLMENT_CLEANUP_FAILED);
	}

	private TransactionTemplate outer() {
		return new TransactionTemplate(transactionManager);
	}

	private static Object outcome(Callable<Object> operation) throws Exception {
		try {
			return operation.call();
		}
		catch (MfaRefusedException ex) {
			return ex.code();
		}
	}

	/**
	 * Holds the account's MFA lock until PostgreSQL reports every task queued behind it, then
	 * releases them together, so the overlap is certain rather than a matter of timing.
	 */
	private List<Object> whileAccountLocked(UUID userId, List<Callable<Object>> tasks) throws Exception {
		ExecutorService executor = Executors.newFixedThreadPool(tasks.size());
		try {
			List<Future<Object>> futures = new ArrayList<>();
			new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
				store.lockAccount(userId);
				tasks.forEach(task -> futures.add(executor.submit(task)));
				awaitLockWaiters(tasks.size());
			});
			List<Object> results = new ArrayList<>();
			for (Future<Object> future : futures) {
				results.add(future.get(30, TimeUnit.SECONDS));
			}
			return results;
		}
		finally {
			executor.shutdownNow();
		}
	}

	private void awaitLockWaiters(int expected) {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			// Counted from pg_locks, which is current even inside the transaction holding the lock.
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks
					WHERE locktype = 'advisory' AND classid = ? AND NOT granted""", Integer.class,
					AdminTotpStore.ACCOUNT_LOCK_CLASS);
			if (waiting != null && waiting == expected) {
				return;
			}
			try {
				Thread.sleep(20);
			}
			catch (InterruptedException ex) {
				Thread.currentThread().interrupt();
				fail("interrupted");
			}
		}
		fail("Expected " + expected + " transactions waiting for the account lock, saw " + waiting);
	}

	/** Makes the database reject audit inserts for {@code actions} while {@code body} runs. */
	private void withAuditOutage(List<String> actions, Runnable body) {
		withOutage("INSERT ON audit_events FOR EACH ROW WHEN (NEW.action IN ('" + String.join("','", actions) + "'))",
				"audit_events", "simulated audit outage", body);
	}

	private void withFactorDeleteOutage(Runnable body) {
		withOutage("DELETE ON admin_totp_factors FOR EACH ROW", "admin_totp_factors", "simulated delete outage", body);
	}

	private void withOutage(String event, String table, String message, Runnable body) {
		jdbc.execute("CREATE FUNCTION qa_simulated_outage() RETURNS trigger LANGUAGE plpgsql AS $$ "
				+ "BEGIN RAISE EXCEPTION '" + message + "'; END $$");
		jdbc.execute("CREATE TRIGGER qa_simulated_outage BEFORE " + event + " EXECUTE FUNCTION qa_simulated_outage()");
		try {
			body.run();
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_simulated_outage ON " + table);
			jdbc.execute("DROP FUNCTION qa_simulated_outage()");
		}
	}

	/** Keeps the delivered file content in memory, or fails on demand. */
	private static final class Delivery implements SecretDelivery {

		private static final String LOCATION = "/private/enrollment";

		private byte[] content;

		/** The very array handed over, to see what happens to it afterwards. */
		private byte[] passed;

		private IOException failure;

		/** Runs once the content is "written", before the delivery returns or fails. */
		private Runnable whileDelivering;

		private RuntimeException discardFailure;

		private boolean removable = true;

		private boolean reserved;

		private boolean discarded;

		@Override
		public Reservation reserve() {
			reserved = true;
			return new Reservation() {
				@Override
				public String location() {
					return LOCATION;
				}

				@Override
				public void deliver(byte[] bytes) throws IOException {
					passed = bytes;
					content = bytes.clone();
					if (whileDelivering != null) {
						Runnable once = whileDelivering;
						whileDelivering = null;
						once.run();
					}
					if (failure != null) {
						throw failure;
					}
				}

				@Override
				public boolean discard() {
					discarded = true;
					if (discardFailure != null) {
						throw discardFailure;
					}
					return removable;
				}
			};
		}

		byte[] secret() {
			return secretIn(content);
		}

	}

	private static byte[] secretIn(byte[] content) {
		String line = new String(content, StandardCharsets.US_ASCII).lines()
			.filter(l -> l.startsWith("secret="))
			.findFirst()
			.orElseThrow();
		return decodeBase32(line.substring("secret=".length()));
	}

	private static byte[] decodeBase32(String text) {
		ByteBuffer out = ByteBuffer.allocate(text.length() * 5 / 8);
		int buffer = 0;
		int bits = 0;
		for (char c : text.toCharArray()) {
			buffer = (buffer << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);
			bits += 5;
			if (bits >= 8) {
				bits -= 8;
				out.put((byte) (buffer >> bits));
			}
		}
		return out.array();
	}

	private static final class TestClock extends Clock {

		private volatile Instant now;

		private TestClock(Instant now) {
			this.now = now;
		}

		void advance(Duration duration) {
			now = now.plus(duration);
		}

		@Override
		public Instant instant() {
			return now;
		}

		@Override
		public ZoneId getZone() {
			return ZoneOffset.UTC;
		}

		@Override
		public Clock withZone(ZoneId zone) {
			throw new UnsupportedOperationException();
		}

	}

}
